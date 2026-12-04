//! Read units by player from the verified Steam TUC 1.12 image.

use std::io;

use super::{
    allied_abilities::{TargetUnitKind, target_unit_kind},
    building_catalog,
    object_details::{self, Health, ProductionItem},
    production_catalog,
    steam::read_value,
    unit_catalog, unit_modes,
    unit_orders::{self, NativeCapabilities},
};

pub(super) const THING_VTABLE_RVA: usize = 0x854bb0;
// GameLogic stores the head and tail of the active doubly linked Thing list.
pub(super) const THING_LIST: usize = 0xb4;
pub(super) const TEMPLATE: usize = 0x04;
pub(super) const TEMPLATE_HASH: u32 = 0x08;
const POSITION: usize = 0x38;
pub(super) const NEXT: usize = 0x7c;
pub(super) const OBJECT_ID: usize = 0xdc;
const PREVIOUS: usize = 0xe0;
pub(super) const MODULES: usize = 0x310;
const BODY: usize = 0x33c;
pub(super) const OWNER: usize = 0x418;
pub(super) const CONTAINER_ID: usize = 0x3ec;
pub(super) const GARRISON_WORD: usize = 0x84;
pub(super) const GARRISON_MASK: u32 = 1 << 29;
pub(super) const THING_BYTES: usize = OWNER + 4;
pub(super) const MAX_THINGS: usize = 40_000;
const MAX_ROWS: usize = 100;

#[derive(Debug, Default)]
pub struct UnitSnapshot {
    pub unit_count: u32,
    pub units: Vec<Unit>,
    pub structures: StructuresSnapshot,
}

#[derive(Debug)]
pub struct WorldObject {
    pub template_hash: u32,
    pub name: &'static str,
    pub position: [f32; 3],
    pub health: Option<Health>,
}

#[derive(Debug)]
pub struct Unit {
    pub object_id: u32,
    pub object: WorldObject,
    pub weapon_mode: Option<&'static str>,
    pub native_control: Option<NativeCapabilities>,
    pub target_kind: Option<TargetUnitKind>,
    pub containment: Option<Containment>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Containment {
    Transported,
    Garrisoned,
}

pub(super) fn containment(thing: &[u8]) -> Option<Containment> {
    if word(thing, GARRISON_WORD) & GARRISON_MASK != 0 {
        return Some(Containment::Garrisoned);
    }
    let container = word(thing, CONTAINER_ID);
    (container != 0 && container != u32::MAX).then_some(Containment::Transported)
}

#[derive(Debug)]
pub struct Building {
    pub object_id: u32,
    pub object: WorldObject,
    pub production: Option<Vec<ProductionItem>>,
    pub options: &'static [production_catalog::ProductionOption],
    pub control: Option<BuildingControl>,
}

#[derive(Debug)]
pub struct BuildingControl {
    pub can_sell: bool,
    pub repairing: Option<bool>,
}

#[derive(Debug, Default)]
pub struct StructuresSnapshot {
    pub count: u32,
    pub buildings: Vec<Building>,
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
    let skirmish =
        read_value(read, game_logic, unit_orders::GAME_MODE).ok() == Some(unit_orders::SKIRMISH);

    visit_things(read, image_base, game_logic, |read, address, thing| {
        let owner = word(thing, OWNER) as usize;
        let player = owners.iter().position(|&address| address == owner);
        let enemy = enemy_owners.iter().position(|&address| address == owner);
        if player.is_none() && enemy.is_none() && owner != 0 && !map_owners.contains(&owner) {
            return Ok(());
        }

        let Some(hash_address) = word(thing, TEMPLATE)
            .checked_add(TEMPLATE_HASH)
            .filter(|address| *address >= 0x10000)
        else {
            return Ok(());
        };
        let mut hash = [0; 4];
        if let Err(error) = read(hash_address as usize, &mut hash) {
            if player.is_some() {
                return Err(error);
            }
            if enemy.is_some() {
                enemies_readable = false;
            }
            return Ok(());
        }
        let template_hash = u32::from_le_bytes(hash);
        if let Some(sample) = player
            .map(|index| &mut players[index])
            .or_else(|| enemy.map(|index| &mut enemies[index]))
        {
            if let Some(name) = unit_catalog::name(template_hash) {
                sample.unit_count += 1;
                if (enemy.is_some() || sample.units.len() < MAX_ROWS)
                    && let Some(object) = read_object(read, thing, template_hash, name)
                {
                    let weapon_mode =
                        unit_modes::read_mode(read, image_base, template_hash, address, thing);
                    let containment = containment(thing);
                    sample.units.push(Unit {
                        object_id: word(thing, OBJECT_ID),
                        object,
                        weapon_mode,
                        containment,
                        target_kind: (skirmish && containment.is_none())
                            .then(|| {
                                let template = word(thing, TEMPLATE) as usize;
                                let kind_low = read_value(read, template, 0xc0).ok()?;
                                let kind_vehicle = read_value(read, template, 0xd8).ok()?;
                                target_unit_kind(kind_low, kind_vehicle)
                            })
                            .flatten(),
                        native_control: (skirmish && player == Some(0))
                            .then(|| {
                                unit_orders::read_capabilities(
                                    read,
                                    image_base,
                                    address,
                                    thing,
                                    template_hash,
                                )
                            })
                            .flatten(),
                    });
                }
            } else if player.is_some()
                && let Some(name) = building_catalog::name(template_hash)
            {
                sample.structures.count += 1;
                if sample.structures.buildings.len() < MAX_ROWS
                    && let Some(object) = read_object(read, thing, template_hash, name)
                {
                    let production =
                        object_details::read_production(read, image_base, word(thing, MODULES));
                    let options = if skirmish && player == Some(0) && production.is_some() {
                        production_catalog::options(template_hash)
                    } else {
                        &[]
                    };
                    sample.structures.buildings.push(Building {
                        object_id: word(thing, OBJECT_ID),
                        object,
                        production,
                        options,
                        control: (skirmish && player == Some(0))
                            .then(|| {
                                object_details::building_control(read, image_base, address, thing)
                            })
                            .flatten(),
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
                    production: None,
                    options: &[],
                    control: None,
                });
            }
        }
        Ok(())
    })?;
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
    })
}

pub(super) fn position(thing: &[u8]) -> [f32; 3] {
    [POSITION, POSITION + 4, POSITION + 8].map(|offset| f32::from_bits(word(thing, offset)))
}

fn invalid_list() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "inconsistent game Thing list")
}

pub(super) fn word(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap())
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
            &[LOCAL as usize],
            enemies,
            &[],
        )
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
        assert_eq!(sample.units[0].object.template_hash, PEACEKEEPER);
        assert_eq!(sample.units[0].object.name, "维和步兵");
        assert_eq!(sample.units[0].object.position, [15.0, 25.0, 5.0]);
        assert_eq!(sample.structures.buildings[0].object.name, "新兵训练营");
    }

    #[test]
    fn returns_all_recognized_enemy_units_without_counting_buildings() {
        let mut things = vec![
            (LOCAL, UNIT_TEMPLATE, 15.0),
            (OTHER, BUILDING_TEMPLATE, 20.0),
        ];
        things.extend([(OTHER, UNIT_TEMPLATE, 25.0); MAX_ROWS + 2]);
        let mut memory = fixture(&things);
        let sample = match_objects(&memory, &[OTHER as usize]).unwrap();
        assert_eq!(sample.players[0].unit_count, 1);
        let enemies = sample.enemies.unwrap();
        assert_eq!(enemies[0].unit_count as usize, MAX_ROWS + 2);
        assert_eq!(enemies[0].units.len(), MAX_ROWS + 2);
        assert_eq!(enemies[0].structures.count, 0);

        memory.remove(&((BUILDING_TEMPLATE + TEMPLATE_HASH) as usize));
        let sample = match_objects(&memory, &[OTHER as usize]).unwrap();
        assert_eq!(sample.players[0].unit_count, 1);
        assert!(sample.enemies.is_none());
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

        memory.insert(SENTINEL, words(&[NODE as u32, SENTINEL as u32]));
        assert_eq!(snapshot(&memory).unwrap().units[0].weapon_mode, None);
    }
}
