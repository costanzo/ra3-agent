use super::super::{capabilities, layout::*, object_details, players, unit_modes, units};
use super::encoding::Actor;
use crate::{
    attack_range, attack_target_range,
    catalogs::{abilities::target_unit_kind, buildings, units as catalog},
    memory::{read_value, word},
    model::{InputError, Visibility},
};
use std::io;

// Resolve the current opponent from the roster independently of the cached
// HTTP snapshot. An observation from an earlier frame is not a target handle.
fn visible_enemy(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    base: usize,
    actor: &Actor<'_>,
    player_id: Option<u32>,
    target_id: u32,
) -> Result<[u8; THING_BYTES], InputError> {
    use InputError::TargetUnavailable;
    let local = actor.expected;
    if matches!(target_id, 0 | u32::MAX)
        || target_id == word(actor.thing, OBJECT_ID)
        || local.player_id as usize >= players::MAX_PLAYERS
        || Some(local.player_id) == player_id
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
    let mut target = [0; THING_BYTES];
    read(address as usize, &mut target).map_err(|_| TargetUnavailable)?;
    if word(&target, 0) != word(actor.thing, 0)
        || word(&target, OBJECT_ID) != target_id
        || !roster.enemies.iter().flatten().any(|p| {
            player_id.is_none_or(|id| id == p.id) && p.address == word(&target, OWNER) as usize
        })
        || units::containment(&target).is_some()
        || !alive(read, &target)
        || object_details::read_local_visibility(read, address, &target, local.player_id)
            != Some(Visibility::Visible)
    {
        return Err(TargetUnavailable);
    }
    Ok(target)
}

pub(super) fn check_kamikaze(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    base: usize,
    actor: &Actor<'_>,
    target_id: u32,
) -> Result<(), InputError> {
    use InputError::TargetUnavailable;
    if !alive(read, actor.thing) {
        return Err(InputError::UnitUnavailable);
    }
    let target = visible_enemy(read, base, actor, None, target_id)?;
    let template = word(&target, TEMPLATE) as usize;
    let mut get = |offset| read_value(read, template, offset).map_err(|_| TargetUnavailable);
    let hash = get(TEMPLATE_HASH as usize)?;
    let low = get(0xc0)?;
    let pose = unit_modes::pose(hash, &target, Some(low));
    if target_unit_kind(hash, low, get(0xd8)?) != Some(crate::TargetUnitKind::Vehicle)
        || !crate::can_target_kamikaze(hash, pose.over_water, pose.airborne, pose.submerged)
    {
        return Err(TargetUnavailable);
    }
    Ok(())
}

pub(super) fn arguments(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    base: usize,
    actor: &Actor<'_>,
    player_id: u32,
    target_id: u32,
    building: bool,
) -> Result<[u32; 6], InputError> {
    use InputError::{CommandRejected, TargetUnavailable, UnitUnavailable};
    let target = visible_enemy(read, base, actor, Some(player_id), target_id)?;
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
    let template = word(&target, TEMPLATE);
    let mut get =
        |offset| read_value(read, template as usize, offset).map_err(|_| TargetUnavailable);
    let target_hash = get(TEMPLATE_HASH as usize)?;
    let (kind, airborne) = if building {
        buildings::name(target_hash).ok_or(TargetUnavailable)?;
        (None, false)
    } else {
        catalog::name(target_hash).ok_or(TargetUnavailable)?;
        let low = get(0xc0)?;
        let kind = target_unit_kind(target_hash, low, get(0xd8)?).ok_or(TargetUnavailable)?;
        let pose = unit_modes::pose(target_hash, &target, Some(low));
        (Some(kind), pose.airborne.ok_or(TargetUnavailable)?)
    };
    let weapon = crate::WeaponState {
        alternate: unit_modes::toggle_active(actor.thing),
        veterancy: unit_modes::veterancy(read, base, actor.address, actor.thing),
        shrunk: unit_modes::shrunk(actor.thing),
    };
    let range = attack_target_range(hash, kind, airborne, weapon).ok_or(TargetUnavailable)?;
    let [x, y, _] = units::position(actor.thing);
    let [tx, ty, _] = units::position(&target);
    let distance = (tx - x).hypot(ty - y);
    if !range.contains(&f64::from(distance)) {
        return Err(TargetUnavailable);
    }
    // One validation word shared with .Lattack_visible. The player message
    // itself still receives only the target ID. Promotions never reduce reach.
    let player = u8::try_from(actor.expected.player_id).map_err(|_| CommandRejected)?;
    let flags = u8::from(weapon.alternate) | (u8::from(weapon.shrunk) << 1);
    let [low, high] = (*range.start() as u16).to_le_bytes();
    Ok([
        actor.target.ok_or(TargetUnavailable)?,
        word(&target, OWNER),
        target_id,
        template,
        u32::from_le_bytes([player, flags, low, high]),
        ((range.end() * range.end()) as f32).to_bits(),
    ])
}

pub(super) fn alive(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    thing: &[u8],
) -> bool {
    object_details::read_health(read, word(thing, BODY)).is_some_and(|health| health.current > 0.0)
}

#[cfg(test)]
mod tests {
    use super::super::{Order, encoding, profile::Profile, protocol::*};
    use super::*;
    use crate::{ATTACK_DOG, AbilityTarget, UnitOrder, model::LocalMatch};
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
        let (kind, args) = prepare_order(
            UnitOrder::Attack {
                player_id: 4,
                target_id: 261,
                building,
            },
            changes,
        )?;
        assert_eq!(kind, ATTACK);
        Ok(args)
    }

    fn prepare_order(
        order: UnitOrder,
        changes: &[(usize, u32)],
    ) -> Result<(u32, [u32; 6]), InputError> {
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
            batched: false,
            target: Some(TARGET as u32),
        };
        encoding::encode(
            &mut read,
            BASE,
            &actor,
            &Profile::default(),
            Order::Unit(order),
        )
    }

    #[test]
    fn naval_powers_use_verified_target_kinds_and_recheck_water() {
        let invoke = |id: &str, target, template, water| {
            prepare_order(
                UnitOrder::UseAbility {
                    id: id.into(),
                    target,
                },
                &[
                    (TEMPLATE_A + 8, template),
                    (OBJECT + 0x94, if water { 1 << 3 } else { 0 }),
                ],
            )
        };
        for (template, name, power) in [
            (0x8D0A_384A, "super_torpedoes", 0x6A97_9C94),
            (0xB142_DEC6, "transform", 0x147D_5DD5),
            (0x1A2C_A9AB, "torpedo_spread", 0xD326_6E24),
            (0xAFF6_2E78, "tesla_nova", 0xCE1F_3606),
        ] {
            assert_eq!(
                invoke(name, AbilityTarget::None, template, true).unwrap(),
                (POWER_ON_SELF, [power, 4, 0, 0, 0, 0])
            );
            assert!(invoke(name, AbilityTarget::Unit(261), template, true).is_err());
            assert!(crate::attack_range(template).is_none());
        }
        assert!(invoke("tesla_nova", AbilityTarget::None, 0xAFF6_2E78, false).is_err());
        let point = AbilityTarget::Position([100., 50., 25.]);
        assert_eq!(
            invoke("ramming_speed", point, 0xFC5E_3314, true).unwrap(),
            (
                POWER_ON_LOCATION,
                [
                    0x8AB1_35F4,
                    3,
                    100f32.to_bits(),
                    50f32.to_bits(),
                    25f32.to_bits(),
                    0
                ]
            )
        );
        assert!(invoke("ramming_speed", AbilityTarget::Unit(261), 0xFC5E_3314, true).is_err());
        assert!(invoke("kamikaze", point, 0xCEDA_61FD, true).is_err());
        let rapid = unit_modes::toggle_mode(0xBCEF_51B9).unwrap();
        assert_eq!(
            (rapid.power_hash, rapid.alternate),
            (0xEC5B_EF3E, "快速发射")
        );
    }

    #[test]
    fn naval_kamikaze_resolves_a_live_surface_enemy_before_dispatch() {
        let invoke = |changes: &[(usize, u32)]| {
            let mut data = vec![
                (TEMPLATE_A + 8, 0xCEDA_61FD),
                (TEMPLATE_B + 8, 0x8D0A_384A),
                (TARGET + 0x94, 1 << 3),
            ];
            data.extend_from_slice(changes);
            prepare_order(
                UnitOrder::UseAbility {
                    id: "kamikaze".into(),
                    target: AbilityTarget::Unit(261),
                },
                &data,
            )
        };
        assert_eq!(
            invoke(&[]).unwrap(),
            (POWER_ON_OBJECT, [0x8FC6_3407, 2, 261, 0, 0, 0])
        );
        for invalid in [
            (TARGET + 0x94, 0),
            (TARGET + 0x98, 1),
            (TARGET + OWNER, LOCAL as u32),
            (SIGHT + object_details::SHROUD_STATES + 8, 0),
            (TARGET + OBJECT_ID, 262),
            (TARGET + GARRISON_WORD, GARRISON_MASK),
            (BODY_B + 4, 0),
            (TEMPLATE_B + 8, 0x07B9_1527),
            (TEMPLATE_B + 0xc0, 1 << 10),
        ] {
            assert!(invoke(&[invalid]).is_err(), "{invalid:?}");
        }
        assert!(invoke(&[(TEMPLATE_B + 8, 0xB142_DEC6), (TARGET + 0x98, 1 << 3)]).is_err());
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
    fn dispatch_reads_the_actual_toggle_and_experience_before_computing_the_order_band() {
        const TRACKER: usize = 0x8b0000;
        let shot = |id, rank, alternate, distance: f32| {
            prepare(
                false,
                &[
                    (TEMPLATE_A + 8, id),
                    (OBJECT + 0x3cc, TRACKER as u32),
                    (TRACKER, (BASE + 0x835354) as u32),
                    (TRACKER + 4, TEMPLATE_A as u32),
                    (TRACKER + 0x24, rank),
                    (TRACKER + 0x38, OBJECT as u32),
                    (OBJECT + 0x88, if alternate { 1 << 23 } else { 0 }),
                    (TARGET + POSITION, distance.to_bits()),
                ],
            )
        };
        for (id, rank, alternate, limit) in [
            (0x07B9_1527, 1, false, 150.),
            (0x07B9_1527, 2, true, 300.),
            (0x07B9_1527, 3, false, 150.),
            (0x07B9_1527, 4, false, 187.5),
            (0x07B9_1527, 4, true, 375.),
            (0x07B9_1527, 5, true, 300.),
            (0x9C5D_3BB8, 4, false, 218.75),
            (0x9C5D_3BB8, 1, true, 250.),
            (0x9C5D_3BB8, 4, true, 312.5),
            (0xB74F_8348, 4, false, 16384.),
        ] {
            let args = shot(id, rank, alternate, limit).unwrap();
            assert_eq!(args[5], (limit * limit).to_bits());
            assert!(shot(id, rank, alternate, limit + 0.25).is_err());
        }
        let lock = shot(0x9C5D_3BB8, 4, true, 50.).unwrap();
        assert_eq!(lock[4].to_le_bytes(), [2, 1, 50, 0]);
        assert!(shot(0x9C5D_3BB8, 4, true, 49.9).is_err());
        assert!(shot(0x139C_BC97, 4, true, 50.).is_err());
        let mut shrunk = vec![
            (TEMPLATE_A + 8, 0x07B9_1527),
            (OBJECT + 0x8c, 1 << 5),
            (TARGET + POSITION, 75f32.to_bits()),
        ];
        let args = prepare(false, &shrunk).unwrap();
        assert_eq!(args[4].to_le_bytes(), [2, 2, 0, 0]);
        assert_eq!(args[5], (75f32 * 75.).to_bits());
        shrunk.push((TARGET + POSITION, 76f32.to_bits()));
        assert!(prepare(false, &shrunk).is_err());
        shrunk.push((OBJECT + 0x88, 1 << 23));
        assert_eq!(
            prepare(false, &shrunk).unwrap()[4].to_le_bytes(),
            [2, 3, 0, 0]
        );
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
    fn rocket_angels_use_anti_air_reach_while_keeping_the_infantry_class() {
        let shot = |actor, distance: f32| {
            prepare(
                false,
                &[
                    (TEMPLATE_A + 8, actor),
                    (TEMPLATE_B + 8, 0xD81C_1012),
                    (TEMPLATE_B + 0xc0, (1 << 10) | (1 << 14)),
                    (TARGET + POSITION, distance.to_bits()),
                ],
            )
        };
        assert!(shot(ATTACK_DOG, 40.).is_err());
        assert!(shot(0xB74F_8348, 40.).is_err());
        assert!(shot(0x3C82_B910, 1000.).is_ok());
        assert!(shot(0x9C5D_3BB8, 300.).is_ok());
        assert!(shot(0x9C5D_3BB8, 301.).is_err());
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
            (OBJECT + 0x80, 1 << 5),
            (ORDERS, 0),
            (AI + 8, TARGET as u32),
            (TEMPLATE_A + 8, ATTACK_DOG),
            (0x720010, 2),
        ] {
            assert!(prepare(false, &[change]).is_err(), "{change:?}");
        }
    }
}
