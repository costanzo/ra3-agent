//! Read units by player from the verified Steam TUC 1.12 image.

use std::io;

use super::unit_catalog;

const THING_VTABLE_RVA: usize = 0x854bb0;
// GameLogic stores the head and tail of the active doubly linked Thing list.
const THING_LIST: usize = 0xb4;
const TEMPLATE: usize = 0x04;
const TEMPLATE_HASH: u32 = 0x08;
const POSITION: usize = 0x38;
const NEXT: usize = 0x7c;
const PREVIOUS: usize = 0xe0;
const OWNER: usize = 0x418;
const THING_BYTES: usize = OWNER + 4;
const MAX_THINGS: usize = 40_000;
const MAX_ROWS: usize = 100;

#[derive(Debug, Default)]
pub struct UnitSnapshot {
    pub unit_count: u32,
    pub units: Vec<Unit>,
}

#[derive(Debug)]
pub struct Unit {
    pub template_hash: u32,
    pub name: &'static str,
    pub position: [f32; 3],
}

pub(super) fn read_snapshots(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    image_base: usize,
    game_logic: usize,
    owners: &[usize],
) -> io::Result<Vec<UnitSnapshot>> {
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
    let mut samples: Vec<_> = owners.iter().map(|_| UnitSnapshot::default()).collect();
    let mut thing = [0; THING_BYTES];
    for _ in 0..MAX_THINGS {
        if current == 0 {
            break;
        }
        if current < 0x10000 || !current.is_multiple_of(4) {
            return Err(invalid_list());
        }
        read(current as usize, &mut thing)?;
        if word(&thing, 0) != vtable || word(&thing, PREVIOUS) != previous {
            return Err(invalid_list());
        }
        previous = current;
        current = word(&thing, NEXT);
        let owner = word(&thing, OWNER) as usize;
        let Some(index) = owners.iter().position(|&address| address == owner) else {
            continue;
        };

        let Some(hash_address) = word(&thing, TEMPLATE)
            .checked_add(TEMPLATE_HASH)
            .filter(|address| *address >= 0x10000)
        else {
            continue;
        };
        let mut hash = [0; 4];
        read(hash_address as usize, &mut hash)?;
        let template_hash = u32::from_le_bytes(hash);
        let Some(name) = unit_catalog::name(template_hash) else {
            continue;
        };
        let sample = &mut samples[index];
        sample.unit_count += 1;
        if sample.units.len() < MAX_ROWS {
            let position = [POSITION, POSITION + 4, POSITION + 8]
                .map(|offset| f32::from_bits(word(&thing, offset)));
            if position.iter().all(|value| value.is_finite()) {
                sample.units.push(Unit {
                    template_hash,
                    name,
                    position,
                });
            }
        }
    }
    if current != 0 || previous != tail {
        return Err(invalid_list());
    }
    Ok(samples)
}

fn invalid_list() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "inconsistent game Thing list")
}

fn word(bytes: &[u8], offset: usize) -> u32 {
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
        read_snapshots(
            &mut |address, bytes| {
                let data = memory.get(&address).ok_or(io::ErrorKind::NotFound)?;
                bytes.copy_from_slice(data);
                Ok(())
            },
            IMAGE,
            WORLD,
            &[LOCAL as usize],
        )
        .map(|mut samples| samples.remove(0))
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
        assert_eq!(sample.units[0].template_hash, PEACEKEEPER);
        assert_eq!(sample.units[0].name, "维和步兵");
        assert_eq!(sample.units[0].position, [15.0, 25.0, 5.0]);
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
}
