//! Read units by player from the verified Steam TUC 1.12 image.

use crate::{
    catalogs::{
        abilities::target_unit_kind, buildings as building_catalog,
        production as production_catalog, units as unit_catalog,
    },
    memory::{read_value, word},
    model::{
        Building, Containment, StructuresSnapshot, Unit, UnitIdentity, UnitSnapshot, Visibility,
        WorldObject,
    },
};
use std::{collections::HashMap, io};

use super::{capabilities as unit_orders, object_details, unit_modes};

use super::layout::*;

mod sample;

pub(super) fn containment(thing: &[u8]) -> Option<Containment> {
    if word(thing, GARRISON_WORD) & GARRISON_MASK != 0 {
        return Some(Containment::Garrisoned);
    }
    let container = word(thing, CONTAINER_ID);
    (container != 0 && container != u32::MAX).then_some(Containment::Transported)
}

#[derive(Debug)]
pub(super) struct MatchObjects {
    pub players: Vec<UnitSnapshot>,
    pub enemies: Option<Vec<UnitSnapshot>>,
    pub map_structures: StructuresSnapshot,
}

pub(super) fn read_snapshots(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    image_base: usize,
    game_logic: usize,
    local_player_id: u32,
    owners: &[usize],
    enemy_owners: &[usize],
    map_owners: &[usize],
) -> io::Result<MatchObjects> {
    let mut players: Vec<_> = owners.iter().map(|_| UnitSnapshot::default()).collect();
    let mut enemies: Vec<_> = enemy_owners
        .iter()
        .map(|_| UnitSnapshot::default())
        .collect();
    let mut enemies_readable = true;
    let mut map_structures = StructuresSnapshot::default();
    let mut completed_structures = production_catalog::CompletedStructures::default();
    // Templates are shared by many objects, but their addresses are only trusted
    // within this traversal. Never reuse per-object state or a failed read.
    let mut templates = HashMap::<u32, sample::Template>::new();
    let skirmish =
        read_value(read, game_logic, unit_orders::GAME_MODE).ok() == Some(unit_orders::SKIRMISH);
    let orders_available = skirmish && unit_orders::stream_available(read, image_base);

    visit_things(read, image_base, game_logic, |read, address, thing| {
        let owner = word(thing, OWNER) as usize;
        let player = owners.iter().position(|&address| address == owner);
        let enemy = enemy_owners.iter().position(|&address| address == owner);
        if player.is_none() && enemy.is_none() && owner != 0 && !map_owners.contains(&owner) {
            return Ok(());
        }

        let template = word(thing, TEMPLATE);
        let Some(hash_address) = template
            .checked_add(TEMPLATE_HASH)
            .filter(|address| *address >= 0x10000)
        else {
            return Ok(());
        };
        let fields = templates.entry(template).or_default();
        let template_hash = match fields.hash(read, hash_address) {
            Ok(hash) => hash,
            Err(error) => {
                if player.is_some() {
                    return Err(error);
                }
                if enemy.is_some() {
                    enemies_readable = false;
                }
                return Ok(());
            }
        };
        if let Some(sample) = player
            .map(|index| &mut players[index])
            .or_else(|| enemy.map(|index| &mut enemies[index]))
        {
            if let Some((name, faction)) = unit_catalog::template(template_hash) {
                sample.unit_count += 1;
                let object_id = word(thing, OBJECT_ID);
                if player.is_some() && object_id != 0 && object_id != u32::MAX {
                    sample.unit_roster.push(UnitIdentity {
                        object_id,
                        template_hash,
                        name,
                        faction,
                    });
                }
                if (enemy.is_some() || sample.units.len() < MAX_ROWS)
                    && let Some(mut object) = read_object(read, thing, template_hash, name)
                {
                    let local_visibility = enemy.and_then(|_| {
                        object_details::read_local_visibility(read, address, thing, local_player_id)
                    });
                    let containment = containment(thing);
                    // Only a current sighting may reveal new weapon state. The Bridge
                    // can retain a previous visibility verdict while shroud updates.
                    let observed = player.is_some()
                        || (local_visibility == Some(Visibility::Visible) && containment.is_none());
                    let weapon_mode = if observed {
                        read_modifiers(read, image_base, address, thing, &mut object);
                        unit_modes::read_mode(read, image_base, template_hash, address, thing)
                    } else {
                        None
                    };
                    let (kind_low, kind_vehicle) = if skirmish && containment.is_none() {
                        fields.kinds(read, template)
                    } else {
                        (None, None)
                    };
                    sample.units.push(Unit {
                        object_id,
                        faction,
                        object,
                        pose: (observed && containment.is_none())
                            .then(|| unit_modes::pose(template_hash, thing, kind_low)),
                        local_visibility,
                        weapon_mode,
                        containment,
                        container_id: {
                            let container = word(thing, CONTAINER_ID);
                            (containment.is_some() && container != 0 && container != u32::MAX)
                                .then_some(container)
                        },
                        can_unload: orders_available
                            && player == Some(0)
                            && object_details::can_unload(read, image_base, address, thing),
                        target_kind: kind_low.zip(kind_vehicle).and_then(|(low, vehicle)| {
                            target_unit_kind(template_hash, low, vehicle)
                        }),
                        native_control: (orders_available && player == Some(0))
                            .then(|| {
                                unit_orders::read_capabilities(
                                    &mut sample::unit_reader(read, thing),
                                    image_base,
                                    address,
                                    thing,
                                    template_hash,
                                )
                            })
                            .flatten(),
                    });
                }
            } else if let Some(name) = building_catalog::name(template_hash) {
                sample.structures.count += 1;
                let structure_ready =
                    (player == Some(0)).then(|| object_details::structure_ready(thing));
                if structure_ready == Some(true) {
                    completed_structures.insert(template_hash);
                }
                if sample.structures.buildings.len() < MAX_ROWS
                    && let Some(mut object) = read_object(read, thing, template_hash, name)
                {
                    let local_visibility = enemy.and_then(|_| {
                        object_details::read_local_visibility(read, address, thing, local_player_id)
                    });
                    let weapon_mode =
                        if player.is_some() || local_visibility == Some(Visibility::Visible) {
                            read_modifiers(read, image_base, address, thing, &mut object);
                            unit_modes::building_mode(template_hash, thing)
                        } else {
                            None
                        };
                    let read = &mut sample::building_reader(read, address, thing);
                    let production = player.and_then(|_| {
                        object_details::read_production(read, image_base, word(thing, MODULES))
                    });
                    let options = if orders_available && player == Some(0) && production.is_some() {
                        production_catalog::options(template_hash)
                    } else {
                        &[]
                    };
                    let mut control = (orders_available && player == Some(0))
                        .then(|| object_details::building_control(read, image_base, address, thing))
                        .flatten();
                    if let (Some(control), Some(queue)) = (&mut control, &production) {
                        control.clearance =
                            object_details::clearance(read, template_hash, address, thing, queue);
                    }
                    sample.structures.buildings.push(Building {
                        object_id: word(thing, OBJECT_ID),
                        object,
                        local_visibility,
                        weapon_mode,
                        structure_ready,
                        production: production.map(|queue| queue.items),
                        options: if options.is_empty() {
                            Vec::new()
                        } else {
                            let ready = object_details::producer_ready(read, address, thing);
                            production_catalog::offers(options, ready, |id| {
                                object_details::has_upgrade(read, thing, id)
                            })
                        },
                        control,
                    });
                }
            }
        } else if let Some(name) = building_catalog::map_name(template_hash) {
            map_structures.count += 1;
            if map_structures.buildings.len() < MAX_ROWS
                && let Some(object) = read_object(read, thing, template_hash, name)
            {
                map_structures.buildings.push(Building {
                    object_id: word(thing, OBJECT_ID),
                    object,
                    local_visibility: None,
                    weapon_mode: None,
                    structure_ready: None,
                    production: None,
                    options: Vec::new(),
                    control: None,
                });
            }
        }
        Ok(())
    })?;
    if let Some(local) = players.first_mut() {
        for building in &mut local.structures.buildings {
            for offer in &mut building.options {
                offer.missing_structures =
                    completed_structures.missing_for(offer.option.template_hash);
            }
        }
    }
    Ok(MatchObjects {
        players,
        enemies: enemies_readable.then_some(enemies),
        map_structures,
    })
}

pub(super) fn visit_things<R>(
    read: &mut R,
    image_base: usize,
    game_logic: usize,
    mut visit: impl FnMut(&mut R, u32, &[u8]) -> io::Result<()>,
) -> io::Result<()>
where
    R: FnMut(usize, &mut [u8]) -> io::Result<()>,
{
    let vtable = image_base
        .checked_add(THING_VTABLE_RVA)
        .and_then(|address| u32::try_from(address).ok())
        .ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidData, "invalid Thing vtable address")
        })?;
    let mut list = [0; 8];
    let list_address = game_logic
        .checked_add(THING_LIST)
        .ok_or_else(invalid_list)?;
    read(list_address, &mut list)?;
    let mut current = word(&list, 0);
    let tail = word(&list, 4);
    let mut previous = 0;
    let mut thing = [0; THING_BYTES];
    for _ in 0..MAX_THINGS {
        if current == 0 {
            break;
        }
        if current < 0x10000 || !current.is_multiple_of(4) {
            return Err(invalid_list());
        }
        let address = current;
        read(address as usize, &mut thing)?;
        if word(&thing, 0) != vtable || word(&thing, PREVIOUS) != previous {
            return Err(invalid_list());
        }
        previous = current;
        current = word(&thing, NEXT);
        visit(read, address, &thing)?;
    }
    if current != 0 || previous != tail {
        return Err(invalid_list());
    }
    Ok(())
}

fn read_object(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    thing: &[u8],
    template_hash: u32,
    name: &'static str,
) -> Option<WorldObject> {
    let position = position(thing);
    if !position.iter().all(|value| value.is_finite()) {
        return None;
    }
    Some(WorldObject {
        template_hash,
        name,
        position,
        health: object_details::read_health(read, word(thing, BODY)),
        veterancy: None,
        shrunk: None,
        no_attack: None,
    })
}

fn read_modifiers(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    image_base: usize,
    address: u32,
    thing: &[u8],
    object: &mut WorldObject,
) {
    object.veterancy = unit_modes::veterancy(read, image_base, address, thing);
    object.shrunk = Some(unit_modes::shrunk(thing));
    object.no_attack = Some(unit_modes::no_attack(thing));
}

pub(super) fn position(thing: &[u8]) -> [f32; 3] {
    [POSITION, POSITION + 4, POSITION + 8].map(|offset| f32::from_bits(word(thing, offset)))
}

fn invalid_list() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "inconsistent game Thing list")
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;

    const IMAGE: usize = 0x400000;
    const WORLD: usize = 0x100000;
    const FIRST: usize = 0x200000;
    const LOCAL: u32 = 0x300000;
    const OTHER: u32 = 0x310000;
    const UNIT_TEMPLATE: u32 = 0x400000;
    const BUILDING_TEMPLATE: u32 = 0x500000;
    const PEACEKEEPER: u32 = 0x139c_bc97;

    fn address(index: usize) -> usize {
        FIRST + index * THING_BYTES
    }

    fn fixture(things: &[(u32, u32, f32)]) -> BTreeMap<usize, Vec<u8>> {
        let mut memory = BTreeMap::new();
        let tail = things.len().checked_sub(1).map(address).unwrap_or(0);
        let head = if things.is_empty() { 0 } else { FIRST };
        memory.insert(WORLD + THING_LIST, words(&[head as u32, tail as u32]));
        memory.insert(
            (UNIT_TEMPLATE + TEMPLATE_HASH) as usize,
            words(&[PEACEKEEPER]),
        );
        memory.insert(
            (BUILDING_TEMPLATE + TEMPLATE_HASH) as usize,
            words(&[0x509b_d329]),
        );
        for (index, &(owner, template, x)) in things.iter().enumerate() {
            let next = if index + 1 < things.len() {
                address(index + 1)
            } else {
                0
            };
            let previous = index.checked_sub(1).map(address).unwrap_or(0);
            let mut bytes = vec![0; THING_BYTES];
            for (offset, value) in [
                (0, (IMAGE + THING_VTABLE_RVA) as u32),
                (TEMPLATE, template),
                (NEXT, next as u32),
                (PREVIOUS, previous as u32),
                (OWNER, owner),
                (OBJECT_ID, index as u32 + 1),
                (POSITION, x.to_bits()),
                (POSITION + 4, 25.0f32.to_bits()),
                (POSITION + 8, 5.0f32.to_bits()),
            ] {
                bytes[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
            }
            memory.insert(address(index), bytes);
        }
        memory
    }

    fn words(values: &[u32]) -> Vec<u8> {
        values
            .iter()
            .flat_map(|value| value.to_le_bytes())
            .collect()
    }

    fn snapshot(memory: &BTreeMap<usize, Vec<u8>>) -> io::Result<UnitSnapshot> {
        match_objects(memory, &[]).map(|mut sample| sample.players.remove(0))
    }

    fn match_objects(
        memory: &BTreeMap<usize, Vec<u8>>,
        enemies: &[usize],
    ) -> io::Result<MatchObjects> {
        read_snapshots(
            &mut |address, bytes| {
                let data = memory.get(&address).ok_or(io::ErrorKind::NotFound)?;
                bytes.copy_from_slice(data);
                Ok(())
            },
            IMAGE,
            WORLD,
            2,
            &[LOCAL as usize],
            enemies,
            &[],
        )
    }

    #[test]
    fn reads_shared_template_fields_once_per_snapshot_but_each_object_separately() {
        let mut memory = fixture(&[(LOCAL, UNIT_TEMPLATE, 5.0); MAX_ROWS]);
        memory.insert(
            WORLD + unit_orders::GAME_MODE,
            words(&[unit_orders::SKIRMISH]),
        );
        let base = UNIT_TEMPLATE as usize;
        for (kind, expected) in [
            (1 << 10, crate::TargetUnitKind::Infantry),
            (1 << 14, crate::TargetUnitKind::Aircraft),
        ] {
            memory.insert(base + 0xc0, words(&[kind, 0, 0, 0, 0, 0, 0]));
            let mut template_reads = 0;
            let mut object_reads = 0;
            let result = read_snapshots(
                &mut |address, bytes| {
                    if (base..base + 0x100).contains(&address) {
                        template_reads += 1;
                    }
                    if bytes.len() == THING_BYTES {
                        object_reads += 1;
                    }
                    let data = memory.get(&address).ok_or(io::ErrorKind::NotFound)?;
                    bytes.copy_from_slice(data);
                    Ok(())
                },
                IMAGE,
                WORLD,
                2,
                &[LOCAL as usize],
                &[],
                &[],
            )
            .unwrap();
            assert_eq!(template_reads, 2);
            assert_eq!(object_reads, MAX_ROWS);
            let units = &result.players[0].units;
            assert_eq!(units.len(), MAX_ROWS);
            assert!(units.iter().all(|unit| unit.target_kind == Some(expected)));
        }
    }

    #[test]
    fn counts_local_units_and_caps_rows_without_counting_buildings_or_other_players() {
        let mut things = vec![
            (OTHER, 0x600000, 30.0), // The foreign unit's template is deliberately unreadable.
            (LOCAL, BUILDING_TEMPLATE, 25.0),
            (LOCAL, UNIT_TEMPLATE, f32::NAN),
        ];
        things.extend([(LOCAL, UNIT_TEMPLATE, 15.0); MAX_ROWS + 2]);
        let sample = snapshot(&fixture(&things)).unwrap();
        assert_eq!(sample.unit_count, MAX_ROWS as u32 + 3);
        assert_eq!(sample.units.len(), MAX_ROWS);
        assert_eq!(sample.unit_roster.len(), MAX_ROWS + 3);
        assert_eq!(sample.unit_roster[0].object_id, 3);
        assert_eq!(sample.unit_roster[0].faction, crate::model::Faction::Allies);
        assert_eq!(sample.unit_roster.last().unwrap().name, "维和步兵");
        assert_eq!(sample.units[0].object.template_hash, PEACEKEEPER);
        assert_eq!(sample.units[0].object.name, "维和步兵");
        assert_eq!(sample.units[0].object.position, [15.0, 25.0, 5.0]);
        assert_eq!(sample.structures.buildings[0].object.name, "新兵训练营");
    }

    #[test]
    fn local_outpost_reports_deployment_even_without_production_controls() {
        let mut memory = fixture(&[(LOCAL, BUILDING_TEMPLATE, 20.0)]);
        memory.insert(
            (BUILDING_TEMPLATE + TEMPLATE_HASH) as usize,
            words(&[0x0C30_40FF]),
        );
        for (unpacking, ready) in [(1 << 2, false), (0, true)] {
            memory.get_mut(&FIRST).unwrap()[0x94..0x98].copy_from_slice(&words(&[unpacking]));
            let sample = snapshot(&memory).unwrap();
            let post = &sample.structures.buildings[0];
            assert_eq!(post.structure_ready, Some(ready));
            assert!(post.control.is_none());
            assert!(post.options.is_empty());
        }
    }

    #[test]
    fn returns_enemy_buildings_separately_from_units_and_neutral_structures() {
        const MAP_TEMPLATE: u32 = 0x700000;
        let mut things = vec![
            (LOCAL, UNIT_TEMPLATE, 15.0),
            (OTHER, BUILDING_TEMPLATE, 20.0),
            (OTHER, BUILDING_TEMPLATE, f32::NAN),
            (0, MAP_TEMPLATE, 30.0),
        ];
        things.extend([(OTHER, UNIT_TEMPLATE, 25.0); MAX_ROWS + 2]);
        let mut memory = fixture(&things);
        memory.insert(
            (MAP_TEMPLATE + TEMPLATE_HASH) as usize,
            words(&[0xA3E28BBE]),
        );
        let sample = match_objects(&memory, &[OTHER as usize]).unwrap();
        assert_eq!(sample.players[0].unit_count, 1);
        assert_eq!(sample.players[0].structures.count, 0);
        assert_eq!(sample.map_structures.count, 1);
        assert_eq!(sample.map_structures.buildings[0].structure_ready, None);
        let enemies = sample.enemies.unwrap();
        assert_eq!(enemies[0].unit_count as usize, MAX_ROWS + 2);
        assert_eq!(enemies[0].units.len(), MAX_ROWS + 2);
        let structures = &enemies[0].structures;
        assert_eq!(structures.count, 2);
        assert_eq!(structures.buildings.len(), 1);
        let building = &structures.buildings[0];
        assert_eq!(building.structure_ready, None);
        assert_eq!(building.object.name, "新兵训练营");
        assert_eq!(building.object.position, [20.0, 25.0, 5.0]);
        assert!(building.production.is_none());
        assert!(building.control.is_none());
        assert!(building.options.is_empty());

        memory.remove(&((BUILDING_TEMPLATE + TEMPLATE_HASH) as usize));
        let sample = match_objects(&memory, &[OTHER as usize]).unwrap();
        assert_eq!(sample.players[0].unit_count, 1);
        assert!(sample.enemies.is_none());
    }

    fn set_tracker(memory: &mut BTreeMap<usize, Vec<u8>>, index: usize, template: u32) {
        let tracker = 0x700000 + index as u32 * 0x100;
        let thing = memory.get_mut(&address(index)).unwrap();
        thing[0x3cc..0x3d0].copy_from_slice(&tracker.to_le_bytes());
        let mut state = [0; 0x3c / 4];
        state[0] = (IMAGE + 0x835354) as u32;
        state[1] = template;
        state[0x24 / 4] = 4;
        state[0x38 / 4] = address(index) as u32;
        memory.insert(tracker as usize, words(&state));
    }

    #[test]
    fn samples_local_player_shroud_for_enemy_units() {
        let mut memory = fixture(&[
            (LOCAL, UNIT_TEMPLATE, 15.0),
            (OTHER, UNIT_TEMPLATE, 25.0),
            (OTHER, UNIT_TEMPLATE, 35.0),
            (OTHER, UNIT_TEMPLATE, 45.0),
        ]);
        memory.insert(
            (UNIT_TEMPLATE + TEMPLATE_HASH) as usize,
            words(&[0x94B3_590B]),
        );
        for (index, state) in [1u32, 2, 3, 0].into_iter().enumerate() {
            set_tracker(&mut memory, index, UNIT_TEMPLATE);
            let thing = address(index);
            let unit = memory.get_mut(&thing).unwrap();
            unit[FACING..FACING + 4].copy_from_slice(&(-0.75f32).to_le_bytes());
            unit[0x80..0x84].copy_from_slice(&words(&[1 << 5]));
            unit[0x88..0x8c].copy_from_slice(&words(&[1 << 20]));
            unit[0x8c..0x90].copy_from_slice(&words(&[1 << 5]));
            let record = 0x800000 + index as u32 * 0x100;
            memory.get_mut(&thing).unwrap()[0x9c..0xa0].copy_from_slice(&record.to_le_bytes());
            let mut states = [0; 0x24 / 4 + super::super::players::MAX_PLAYERS];
            states[1] = thing as u32 + 0x64;
            states[0x24 / 4 + 2] = state;
            states[0x24 / 4 + 4] = 1;
            memory.insert(record as usize, words(&states));
        }

        let sample = match_objects(&memory, &[OTHER as usize]).unwrap();
        assert_eq!(sample.players[0].units[0].local_visibility, None);
        let [visible, hidden, unknown] = &sample.enemies.unwrap()[0].units[..] else {
            panic!("expected three enemy units");
        };
        assert_eq!(visible.local_visibility, Some(Visibility::Visible));
        assert_eq!(hidden.local_visibility, Some(Visibility::Hidden));
        assert_eq!(unknown.local_visibility, None);
        let local = &sample.players[0].units[0];
        assert!(local.native_control.is_none());
        for unit in [local, visible] {
            assert_eq!(unit.pose.unwrap().facing, Some(-0.75));
            assert_eq!(unit.object.veterancy, Some(3));
            assert_eq!(unit.object.shrunk, Some(true));
            assert_eq!(unit.object.no_attack, Some(true));
            assert_eq!(unit.weapon_mode, Some("吸血光束"));
        }
        for unit in [hidden, unknown] {
            assert!(unit.pose.is_none());
            assert_eq!(unit.object.veterancy, None);
            assert_eq!(unit.object.shrunk, None);
            assert_eq!(unit.object.no_attack, None);
            assert_eq!(unit.weapon_mode, None);
        }
    }

    #[test]
    fn contained_objects_do_not_publish_an_independent_pose() {
        let mut memory = fixture(&[(LOCAL, UNIT_TEMPLATE, 15.0)]);
        memory.get_mut(&address(0)).unwrap()[CONTAINER_ID..CONTAINER_ID + 4]
            .copy_from_slice(&2u32.to_le_bytes());
        let sample = snapshot(&memory).unwrap();
        assert_eq!(sample.units[0].containment, Some(Containment::Transported));
        assert!(sample.units[0].pose.is_none());
    }

    #[test]
    fn defensive_weapons_are_observed_without_attack_controls() {
        for (template, offset, mask, normal, alternate) in [
            (0x89AE_48EA, 0x88, 1 << 23, "对地", "防空"),
            (0xFA1F_6466, 0x88, 1 << 23, "磁暴武器", "协助攻击"),
            (0xEE3E_07BD, 0x94, 1 << 4, "导弹", "载员模式"),
        ] {
            let mut memory = fixture(&[
                (LOCAL, BUILDING_TEMPLATE, 20.0),
                (OTHER, BUILDING_TEMPLATE, 35.0),
            ]);
            memory.insert(
                (BUILDING_TEMPLATE + TEMPLATE_HASH) as usize,
                words(&[template]),
            );
            for index in 0..2 {
                set_tracker(&mut memory, index, BUILDING_TEMPLATE);
            }
            assert_eq!(
                snapshot(&memory).unwrap().structures.buildings[0].weapon_mode,
                Some(normal)
            );
            memory.get_mut(&FIRST).unwrap()[offset..offset + 4].copy_from_slice(&words(&[mask]));
            let sample = match_objects(&memory, &[OTHER as usize]).unwrap();
            let local = &sample.players[0].structures.buildings[0];
            assert_eq!(local.weapon_mode, Some(alternate));
            assert_eq!(local.object.shrunk, Some(false));
            assert_eq!(local.object.no_attack, Some(false));
            assert_eq!(local.object.veterancy, Some(3));
            assert!(local.control.is_none());
            let enemy = &sample.enemies.as_ref().unwrap()[0].structures.buildings[0];
            assert_eq!(enemy.weapon_mode, None);
            assert_eq!(enemy.object.shrunk, None);
            assert_eq!(enemy.object.no_attack, None);
            assert_eq!(enemy.object.veterancy, None);
        }
    }

    #[test]
    fn rejects_a_list_that_changes_during_reading() {
        let mut memory = fixture(&[(LOCAL, UNIT_TEMPLATE, 15.0), (LOCAL, UNIT_TEMPLATE, 25.0)]);
        let last = memory.get_mut(&address(1)).unwrap();
        last[PREVIOUS..PREVIOUS + 4].fill(0);
        assert_eq!(
            snapshot(&memory).unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
    }

    #[test]
    fn accepts_zero_local_units_in_a_consistent_list() {
        assert_eq!(snapshot(&fixture(&[])).unwrap().unit_count, 0);
        let buildings = fixture(&[(LOCAL, BUILDING_TEMPLATE, 25.0)]);
        assert_eq!(snapshot(&buildings).unwrap().unit_count, 0);
    }

    #[test]
    fn reads_mode_switches_from_the_object_status_words() {
        const JAVELIN: u32 = 0x9C5D_3BB8;
        const TENGU: u32 = 0xC398_6ED4;
        for (hash, offset, mask, normal, alternate) in [
            (PEACEKEEPER, 0x88, 1 << 23, "霰弹枪", "盾牌"),
            (JAVELIN, 0x88, 1 << 23, "常规导弹", "激光锁定"),
            (TENGU, 0x98, 1 << 3, "机甲形态", "战机形态"),
        ] {
            let mut memory = fixture(&[(LOCAL, UNIT_TEMPLATE, 15.0)]);
            memory.insert((UNIT_TEMPLATE + TEMPLATE_HASH) as usize, words(&[hash]));
            assert_eq!(
                snapshot(&memory).unwrap().units[0].weapon_mode,
                Some(normal)
            );
            memory.get_mut(&FIRST).unwrap()[offset..offset + 4].copy_from_slice(&words(&[mask]));
            assert_eq!(
                snapshot(&memory).unwrap().units[0].weapon_mode,
                Some(alternate)
            );
        }
    }

    #[test]
    fn reads_the_ifv_weapon_from_a_consistent_single_passenger_list() {
        const IFV: u32 = 0xBB06_395A;
        const MODULE_LIST: usize = 0x600000;
        const CONTAIN: usize = 0x610000;
        const SENTINEL: usize = CONTAIN + 0x78;
        const NODE: usize = 0x620000;
        const PASSENGER: usize = 0x630000;
        const PERSON_TEMPLATE: usize = 0x640000;
        let mut memory = fixture(&[(LOCAL, UNIT_TEMPLATE, 15.0)]);
        memory.insert((UNIT_TEMPLATE + TEMPLATE_HASH) as usize, words(&[IFV]));
        assert_eq!(
            snapshot(&memory).unwrap().units[0].weapon_mode,
            Some("导弹")
        );

        let vehicle = memory.get_mut(&FIRST).unwrap();
        vehicle[0x94..0x98].copy_from_slice(&words(&[1 << 4]));
        vehicle[MODULES..MODULES + 4].copy_from_slice(&words(&[MODULE_LIST as u32]));
        memory.insert(MODULE_LIST, words(&[CONTAIN as u32]));
        memory.insert(CONTAIN, words(&[(IMAGE + 0x84d7d0) as u32]));
        memory.insert(SENTINEL, words(&[NODE as u32, NODE as u32]));
        memory.insert(
            NODE,
            words(&[SENTINEL as u32, SENTINEL as u32, PASSENGER as u32]),
        );
        memory.insert(
            PASSENGER,
            words(&[(IMAGE + THING_VTABLE_RVA) as u32, PERSON_TEMPLATE as u32]),
        );
        memory.insert(
            PERSON_TEMPLATE + TEMPLATE_HASH as usize,
            words(&[0xE1E9_179B]),
        );
        assert_eq!(
            snapshot(&memory).unwrap().units[0].weapon_mode,
            Some("维修")
        );
        for (hash, label) in [(0x19AB_11AF, "动员兵机枪"), (0x0FB0_2C55, "帝国武士机枪")]
        {
            memory.insert(PERSON_TEMPLATE + TEMPLATE_HASH as usize, words(&[hash]));
            assert_eq!(snapshot(&memory).unwrap().units[0].weapon_mode, Some(label));
        }

        memory.insert(SENTINEL, words(&[NODE as u32, SENTINEL as u32]));
        assert_eq!(
            snapshot(&memory).unwrap().units[0].weapon_mode,
            Some("载员模式")
        );
    }
}
