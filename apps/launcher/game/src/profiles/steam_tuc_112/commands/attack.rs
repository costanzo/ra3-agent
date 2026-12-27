use super::super::{capabilities, layout::*, object_details, players, units};
use super::encoding::Actor;
use crate::{
    attack_range, attack_target_limit,
    catalogs::{allied_abilities::target_unit_kind, buildings, units as catalog},
    memory::{read_value, word},
    model::{InputError, Visibility},
};
use std::io;

// Resolve the current opponent from the roster independently of the cached
// HTTP snapshot. An observation from an earlier frame is not a target handle.
pub(super) fn arguments(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    base: usize,
    actor: &Actor<'_>,
    player_id: u32,
    target_id: u32,
    building: bool,
) -> Result<[u32; 6], InputError> {
    use InputError::{CommandRejected, TargetUnavailable, UnitUnavailable};
    let local = actor.expected;
    if matches!(target_id, 0 | u32::MAX)
        || target_id == word(actor.thing, OBJECT_ID)
        || local.player_id as usize >= players::MAX_PLAYERS
        || local.player_id == player_id
    {
        return Err(TargetUnavailable);
    }
    let address = actor.target.ok_or(TargetUnavailable)?;
    let roster = players::read_roster(
        read,
        base,
        local.context,
        players::PlayerEntry {
            id: local.player_id,
            address: local.player,
        },
    )
    .map_err(|_| TargetUnavailable)?;
    let owner = roster
        .enemies
        .iter()
        .flatten()
        .find(|p| p.id == player_id)
        .ok_or(TargetUnavailable)?
        .address;
    let hash = read_value(
        read,
        word(actor.thing, TEMPLATE) as usize,
        TEMPLATE_HASH as usize,
    )
    .map_err(|_| UnitUnavailable)?;
    attack_range(hash).ok_or(CommandRejected)?;
    if !capabilities::can_attack(read, base, actor.address, actor.thing, hash)
        || !alive(read, actor.thing)
    {
        return Err(UnitUnavailable);
    }
    let mut target = [0; THING_BYTES];
    read(address as usize, &mut target).map_err(|_| TargetUnavailable)?;
    if word(&target, 0) != word(actor.thing, 0)
        || word(&target, OBJECT_ID) != target_id
        || word(&target, OWNER) as usize != owner
        || units::containment(&target).is_some()
        || !alive(read, &target)
        || object_details::read_local_visibility(read, address, &target, local.player_id)
            != Some(Visibility::Visible)
    {
        return Err(TargetUnavailable);
    }
    let template = word(&target, TEMPLATE);
    let mut get =
        |offset| read_value(read, template as usize, offset).map_err(|_| TargetUnavailable);
    let target_hash = get(TEMPLATE_HASH as usize)?;
    let kind = if building {
        buildings::name(target_hash).ok_or(TargetUnavailable)?;
        None
    } else {
        catalog::name(target_hash).ok_or(TargetUnavailable)?;
        Some(target_unit_kind(target_hash, get(0xc0)?, get(0xd8)?).ok_or(TargetUnavailable)?)
    };
    let airborne = !building
        && (target_hash == 0x12E7_D7A4
            || super::super::unit_modes::airborne_form(target_hash, &target));
    let range = attack_target_limit(hash, kind, airborne).ok_or(TargetUnavailable)?;
    let [x, y, _] = units::position(actor.thing);
    let [tx, ty, _] = units::position(&target);
    let distance = (tx - x).hypot(ty - y);
    if !distance.is_finite() || f64::from(distance) > range {
        return Err(TargetUnavailable);
    }
    Ok([
        address,
        owner as u32,
        target_id,
        template,
        local.player_id,
        ((range * range) as f32).to_bits(),
    ])
}

fn alive(read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>, thing: &[u8]) -> bool {
    object_details::read_health(read, word(thing, BODY)).is_some_and(|health| health.current > 0.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{ATTACK_DOG, model::LocalMatch};
    use std::collections::BTreeMap;

    const BASE: usize = 0x400000;
    const LOCAL: usize = 0x600000;
    const ENEMY: usize = 0x620000;
    const OBJECT: usize = 0x810000;
    const TARGET: usize = 0x820000;
    const TEMPLATE_A: usize = 0x830000;
    const TEMPLATE_B: usize = 0x840000;
    const SIGHT: usize = 0x850000;
    const AI: usize = 0x860000;
    const TABLE: usize = 0x870000;
    const ORDERS: usize = 0x880000;
    const BODY_B: usize = 0x890000;

    fn prepare(building: bool, changes: &[(usize, u32)]) -> Result<[u32; 6], InputError> {
        let local = LocalMatch {
            player_id: 2,
            player: LOCAL,
            context: 0x500000,
            game_logic: 0,
            script_engine: 0,
            team: 0,
            map_path: vec![],
        };
        let mut data = BTreeMap::new();
        let mut put = |addr: usize, values: &[u32]| {
            data.extend((addr..).zip(values.iter().flat_map(|n| n.to_le_bytes())));
        };
        // Player 2 is local, player 4 is the sole opponent.
        let vtable = (BASE + 0x862c40) as u32;
        put(LOCAL, &[vtable]);
        put(LOCAL + 0xfc, &[0x700000]);
        put(0x700008, &[0x710000, 1, 2]);
        put(0x710000, &[0x720000, 0]);
        put(0x720000, &[2, 2, 0x72000c, 4, 0, 0]);
        put(local.context + 0x30, &[ENEMY as u32]);
        put(ENEMY, &[vtable]);
        put(ENEMY + players::PLAYER_TEAM, &[0x800000]);
        put(ENEMY + players::PLAYER_INDEX, &[4]);
        put(OBJECT + OBJECT_ID, &[260]);
        put(OBJECT + TEMPLATE, &[TEMPLATE_A as u32]);
        put(TEMPLATE_A + 8, &[0x9C5D_3BB8]);
        put(OBJECT + capabilities::AI, &[AI as u32]);
        put(AI, &[TABLE as u32, 0, OBJECT as u32]);
        put(AI + capabilities::AI_STATE_MACHINE, &[0x900000]);
        put(AI + capabilities::ORDER_INTERFACE, &[ORDERS as u32]);
        put(
            TABLE + capabilities::ATTACK_SLOT,
            &[(BASE + capabilities::ATTACK_FUNCTION) as u32],
        );
        put(ORDERS, &[(BASE + capabilities::ORDER_DISPATCH) as u32]);
        put(OBJECT + BODY, &[0x8a0000]);
        put(0x8a0000, &[0, 125f32.to_bits(), 0, 125f32.to_bits()]);
        put(TARGET + OBJECT_ID, &[261]);
        put(TARGET + OWNER, &[ENEMY as u32]);
        put(TARGET + TEMPLATE, &[TEMPLATE_B as u32]);
        put(TEMPLATE_B + 8, &[0x92CD_E50F]);
        put(TEMPLATE_B + 0xc0, &[1 << 15]);
        put(TARGET + BODY, &[BODY_B as u32]);
        put(BODY_B, &[0, 400f32.to_bits(), 0, 625f32.to_bits()]);
        put(TARGET + POSITION, &[195f32.to_bits()]);
        put(TARGET + object_details::SHROUD_RECORD, &[SIGHT as u32]);
        put(
            SIGHT + 4,
            &[TARGET as u32 + object_details::SHROUD_OWNER_INTERFACE],
        );
        put(SIGHT + object_details::SHROUD_STATES + 8, &[2]);
        for &(addr, value) in changes {
            put(addr, &[value]);
        }
        data.extend(((BASE + capabilities::ORDER_ATTACK)..).zip(capabilities::ATTACK_ENTRY));
        let mut read = |addr: usize, buf: &mut [u8]| {
            for (i, byte) in buf.iter_mut().enumerate() {
                *byte = data.get(&(addr + i)).copied().unwrap_or_default();
            }
            Ok(())
        };
        let mut thing = [0; THING_BYTES];
        read(OBJECT, &mut thing).unwrap();
        let actor = Actor {
            address: OBJECT as u32,
            expected: &local,
            thing: &thing,
            target: Some(TARGET as u32),
        };
        arguments(&mut read, BASE, &actor, 4, 261, building)
    }

    #[test]
    fn resolves_visible_harvester_or_building_and_pins_the_identity() {
        let args = prepare(false, &[]).unwrap();
        assert_eq!(
            args,
            [
                TARGET as u32,
                ENEMY as u32,
                261,
                TEMPLATE_B as u32,
                2,
                (195f32 * 195.).to_bits()
            ]
        );
        assert!(prepare(true, &[]).is_err());
        assert!(prepare(true, &[(TEMPLATE_B + 8, 0x356F_A3A9)]).is_ok());
    }

    #[test]
    fn vehicle_orders_recheck_airborne_form_range_and_ifv_passengers() {
        use super::super::super::unit_modes::{OCCUPIED_STATUS_MASK, OCCUPIED_STATUS_WORD};
        let jet = [(TEMPLATE_B + 8, 0xC398_6ED4), (TARGET + 0x98, 1 << 3)];
        let mut data = vec![
            (TEMPLATE_A + 8, 0xBB06_395A),
            (TARGET + POSITION, 290f32.to_bits()),
        ];
        assert!(prepare(false, &data).is_err());
        data.extend(jet);
        assert_eq!(prepare(false, &data).unwrap()[5], (290f32 * 290.).to_bits());
        data.push((OBJECT + OCCUPIED_STATUS_WORD, OCCUPIED_STATUS_MASK));
        assert!(prepare(false, &data).is_err());
        data.pop();
        data.push((TARGET + POSITION, 291f32.to_bits()));
        assert!(prepare(false, &data).is_err());
        for hash in [0x07B9_1527, 0x4068_B3D7, 0x1C33_1EB6] {
            let mut data = vec![
                (TEMPLATE_A + 8, hash),
                (TARGET + POSITION, 150f32.to_bits()),
            ];
            assert!(prepare(false, &data).is_ok());
            data.extend(jet);
            assert!(prepare(false, &data).is_err());
        }
    }

    #[test]
    fn vindicator_launches_across_the_map_only_against_visible_ground_targets() {
        let mut data = vec![
            (TEMPLATE_A + 8, 0xB74F_8348),
            (TARGET + POSITION, 4000f32.to_bits()),
        ];
        assert!(prepare(false, &data).is_ok());
        let mut jet = data.clone();
        jet.extend([(TEMPLATE_B + 8, 0xC398_6ED4), (TARGET + 0x98, 1 << 3)]);
        assert!(prepare(false, &jet).is_err());
        for rejected in [
            (TARGET + POSITION, 16385f32.to_bits()),
            (TEMPLATE_B + 8, 0x12E7_D7A4),
            (TEMPLATE_B + 0xc0, 1 << 14),
            (SIGHT + object_details::SHROUD_STATES + 8, 3),
        ] {
            data.push(rejected);
            assert!(prepare(false, &data).is_err());
            data.pop();
        }
    }

    #[test]
    fn apollo_requires_a_visible_air_target_within_the_sortie_limit() {
        let apollo = (TEMPLATE_A + 8, 0x3C82_B910);
        let aircraft = [(TEMPLATE_B + 8, 0xB74F_8348), (TEMPLATE_B + 0xc0, 1 << 14)];
        assert!(prepare(false, &[apollo]).is_err());
        assert!(prepare(false, &[apollo, (TEMPLATE_B + 0xc0, 1 << 10)]).is_err());
        assert!(prepare(true, &[apollo, (TEMPLATE_B + 8, 0x356F_A3A9)]).is_err());
        let mut data = vec![apollo, (TARGET + POSITION, 16384f32.to_bits())];
        data.extend(aircraft);
        assert_eq!(
            prepare(false, &data).unwrap()[5],
            (16384f32 * 16384.).to_bits()
        );
        for rejected in [
            (TARGET + POSITION, 16385f32.to_bits()),
            (SIGHT + object_details::SHROUD_STATES + 8, 3),
            (TEMPLATE_B + 8, 0),
            (TEMPLATE_B + 0xc0, 0),
        ] {
            data.push(rejected);
            assert!(prepare(false, &data).is_err());
            data.pop();
        }
        // Existing anti-air units retain their previous set of target classes.
        assert!(prepare(false, &aircraft).is_err());
        let mut ifv = aircraft.to_vec();
        ifv.push((TEMPLATE_A + 8, 0xBB06_395A));
        assert!(prepare(false, &ifv).is_err());
    }

    #[test]
    fn apollo_rechecks_transformations_and_burst_drone_classification() {
        let apollo = (TEMPLATE_A + 8, 0x3C82_B910);
        for hash in [0xC398_6ED4, 0x6E8C_5FFF, 0xB142_DEC6] {
            let mut data = vec![apollo, (TEMPLATE_B + 8, hash)];
            assert!(prepare(false, &data).is_err());
            data.push((TEMPLATE_B + 0xc0, (1 << 14) | (1 << 15)));
            assert!(prepare(false, &data).is_err());
            data.push((TARGET + 0x98, 1 << 3));
            assert!(prepare(false, &data).is_ok());
        }
        assert!(
            prepare(
                false,
                &[
                    apollo,
                    (TEMPLATE_B + 8, 0x12E7_D7A4),
                    (TEMPLATE_B + 0xc0, 1 << 10)
                ]
            )
            .is_ok()
        );
    }

    #[test]
    fn rejects_changed_target_or_actor_between_snapshot_and_dispatch() {
        for change in [
            (TARGET + OWNER, LOCAL as u32),
            (TARGET + OBJECT_ID, 262),
            (TARGET + CONTAINER_ID, 8),
            (BODY_B + 4, 0),
            (SIGHT + object_details::SHROUD_STATES + 8, 3),
            (SIGHT + object_details::SHROUD_STATES + 8, 0),
            (TARGET + POSITION, 196f32.to_bits()),
            (TARGET + POSITION, f32::NAN.to_bits()),
            (TABLE + capabilities::ATTACK_SLOT, 0),
            (ORDERS, 0),
            (AI + 8, TARGET as u32),
            (TEMPLATE_A + 8, ATTACK_DOG),
            (0x720010, 2),
        ] {
            assert!(prepare(false, &[change]).is_err(), "{change:?}");
        }
    }
}
