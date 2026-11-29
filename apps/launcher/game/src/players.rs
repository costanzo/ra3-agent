//! Read the Steam TUC 1.12 player roster and the local player's relationship map.

use std::io;

use super::steam::{checked_address, read_value};

pub(super) const MAX_PLAYERS: usize = 20;
pub(super) const PLAYER_INDEX: usize = 0x20;
pub(super) const PLAYER_TEAM: usize = 0x10;
const ROSTER: usize = 0x30;
const PLAYER_VTABLE_RVA: usize = 0x862c40;
const RELATION_MAP: usize = 0xfc;
const MAP_BUCKETS: usize = 0x08;
const MAX_BUCKETS: usize = 128;
const ALLIED: u32 = 2;

pub(super) fn read_protocol_points(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    player: usize,
) -> Option<u32> {
    // The Steam HUD loads this counter through the player's SCPoint object.
    let object = read_value(read, player, 0x1320).ok()?;
    if !valid_pointer(object) {
        return None;
    }
    let points = read_value(read, object as usize, 0x34).ok()?;
    i32::try_from(points).ok().map(|points| points as u32)
}

pub(super) fn map_owners(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    context: usize,
) -> [usize; 2] {
    // The first two player slots contain the map's neutral and civilian owners.
    [0, 1].map(|index| {
        read_value(read, context, ROSTER + index * 4)
            .ok()
            .filter(|pointer| {
                valid_pointer(*pointer)
                    && read_value(read, *pointer as usize, PLAYER_INDEX).ok() == Some(index as u32)
            })
            .unwrap_or(0) as usize
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct PlayerEntry {
    pub id: u32,
    pub address: usize,
}

pub(super) fn read_allies(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    image_base: usize,
    context: usize,
    local: PlayerEntry,
) -> io::Result<Vec<PlayerEntry>> {
    let player_vtable = checked_address(image_base, PLAYER_VTABLE_RVA)? as u32;
    if read_value(read, local.address, 0)? != player_vtable {
        return Err(invalid_roster());
    }
    let mask = read_ally_mask(read, local.address)?;
    let local_bit = 1 << local.id;
    if mask & local_bit == 0 {
        return Err(invalid_roster());
    }
    // Player zero is the neutral owner. Keep the local player out of the ally roster.
    let mut remaining = mask & !(local_bit | 1);
    let mut allies = Vec::new();
    if remaining == 0 {
        return Ok(allies);
    }

    let mut roster = [0; MAX_PLAYERS * 4];
    read(checked_address(context, ROSTER)?, &mut roster)?;
    for slot in roster.chunks_exact(4) {
        let pointer = word(slot, 0);
        if !valid_pointer(pointer) {
            continue;
        }
        let address = pointer as usize;
        let Ok(id) = read_value(read, address, PLAYER_INDEX) else {
            continue;
        };
        if id as usize >= MAX_PLAYERS || remaining & (1 << id) == 0 {
            continue;
        }
        if read_value(read, address, 0)? != player_vtable
            || !valid_pointer(read_value(read, address, PLAYER_TEAM)?)
        {
            return Err(invalid_roster());
        }
        allies.push(PlayerEntry { id, address });
        remaining &= !(1 << id);
    }
    if remaining != 0 {
        return Err(invalid_roster());
    }
    allies.sort_unstable_by_key(|player| player.id);
    Ok(allies)
}

fn read_ally_mask(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    local_player: usize,
) -> io::Result<u32> {
    let map = read_value(read, local_player, RELATION_MAP)?;
    if !valid_pointer(map) {
        return Err(invalid_roster());
    }
    let mut header = [0; 12];
    read(checked_address(map as usize, MAP_BUCKETS)?, &mut header)?;
    let table = word(&header, 0);
    let bucket_count = word(&header, 4) as usize;
    let entry_count = word(&header, 8);
    if !valid_pointer(table)
        || !(1..=MAX_BUCKETS).contains(&bucket_count)
        || entry_count as usize > MAX_PLAYERS
    {
        return Err(invalid_roster());
    }

    let mut buckets = [0; (MAX_BUCKETS + 1) * 4];
    read(table as usize, &mut buckets[..(bucket_count + 1) * 4])?;
    let sentinel = word(&buckets, bucket_count * 4);
    let mut seen = 0u32;
    let mut allies = 0;
    // Each chain node stores a player index, its relation, and the next node.
    for bucket in buckets[..bucket_count * 4].chunks_exact(4) {
        let mut node = word(bucket, 0);
        while node != 0 && node != sentinel {
            if !valid_pointer(node) || seen.count_ones() >= entry_count {
                return Err(invalid_roster());
            }
            let mut entry = [0; 12];
            read(node as usize, &mut entry)?;
            let id = word(&entry, 0);
            let relation = word(&entry, 4);
            if id as usize >= MAX_PLAYERS || relation > ALLIED || seen & (1 << id) != 0 {
                return Err(invalid_roster());
            }
            seen |= 1 << id;
            if relation == ALLIED {
                allies |= 1 << id;
            }
            node = word(&entry, 8);
        }
    }
    if seen.count_ones() != entry_count {
        return Err(invalid_roster());
    }
    Ok(allies)
}

fn valid_pointer(pointer: u32) -> bool {
    pointer >= 0x10000 && pointer.is_multiple_of(4)
}

fn word(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap())
}

fn invalid_roster() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "inconsistent game player relations",
    )
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;

    #[test]
    fn resolves_allies_from_the_roster_independently_of_their_units() {
        const IMAGE: usize = 0x400000;
        const CONTEXT: usize = 0x500000;
        const LOCAL: usize = 0x600000;
        const ALLY: usize = 0x610000;
        const ENEMY: usize = 0x620000;
        const MAP: usize = 0x700000;
        const BUCKETS: usize = 0x710000;
        const NODES: usize = 0x720000;
        let mut memory = BTreeMap::new();
        let mut write = |address, values: &[usize]| {
            let bytes = values
                .iter()
                .flat_map(|&value| (value as u32).to_le_bytes());
            memory.extend((address..).zip(bytes));
        };
        for (id, address) in [(2, LOCAL), (3, ALLY), (4, ENEMY)] {
            write(address, &[IMAGE + PLAYER_VTABLE_RVA]);
            write(address + PLAYER_INDEX, &[id]);
            write(address + PLAYER_TEAM, &[0x800000 + id * 4]);
        }
        let mut roster = [0; MAX_PLAYERS];
        roster[..3].copy_from_slice(&[ENEMY, LOCAL, ALLY]);
        write(CONTEXT + ROSTER, &roster);
        write(LOCAL + RELATION_MAP, &[MAP]);
        write(MAP + MAP_BUCKETS, &[BUCKETS, 2, 3]);
        write(BUCKETS, &[NODES, NODES + 24, 0]);
        write(NODES, &[2, 2, NODES + 12, 4, 0, 0, 3, 2, 0]);

        let read = |memory: &BTreeMap<usize, u8>| {
            read_allies(
                &mut |address, output| {
                    for (offset, byte) in output.iter_mut().enumerate() {
                        *byte = *memory
                            .get(&(address + offset))
                            .ok_or(io::ErrorKind::NotFound)?;
                    }
                    Ok(())
                },
                IMAGE,
                CONTEXT,
                PlayerEntry {
                    id: 2,
                    address: LOCAL,
                },
            )
        };
        assert_eq!(
            read(&memory).unwrap(),
            [PlayerEntry {
                id: 3,
                address: ALLY
            }]
        );
        memory.insert(NODES + 28, 0);
        assert!(read(&memory).unwrap().is_empty());
        memory.remove(&(NODES + 28));
        assert!(read(&memory).is_err());
    }
}
