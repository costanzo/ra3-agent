//! Read Steam TUC 1.12 player resources, the roster and relationship maps.

use std::io;

use crate::{
    catalogs::protocols,
    memory::{checked_address, read_value, valid_pointer, word},
    model::{Faction, Power, Protocol, ProtocolState},
};

pub(super) const MAX_PLAYERS: usize = 20;
pub(super) const PLAYER_INDEX: usize = 0x20;
pub(super) const PLAYER_TEAM: usize = 0x10;
const ROSTER: usize = 0x30;
const PLAYER_VTABLE_RVA: usize = 0x862c40;
// Steam's player setup copies the primary packed ARGB color into this field.
const PLAYER_COLOR: usize = 0x80;
const RELATION_MAP: usize = 0xfc;
// The Steam HUD checks this flag when choosing the player it is observing.
const PLAYER_OBSERVER: usize = 0x106;
const MAP_BUCKETS: usize = 0x08;
const MAX_BUCKETS: usize = 128;
const ENEMY: u32 = 0;
const ALLIED: u32 = 2;
pub(super) const PLAYER_PROTOCOL_STORE: usize = 0x1320;
pub(super) const PROTOCOL_POINTS: usize = 0x34;
const DISABLED_PROTOCOLS: usize = 0x44;
const OWNED_PROTOCOLS: usize = 0x18;
const MAX_PROTOCOLS: usize = 256;

pub(super) fn read_faction(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    player: usize,
) -> Option<Faction> {
    // The Steam player-tech setup (RVA 0x491310) uses this PlayerTemplate handle.
    let template = read_pointer(read, player, PLAYER_TEAM)?;
    match asset_hash(read, template)? {
        0x86051F0D => Some(Faction::Allies),
        0xB610276B => Some(Faction::Soviet),
        0x3D6743E8 => Some(Faction::Japan),
        _ => None,
    }
}

fn read_pointer(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    base: usize,
    offset: usize,
) -> Option<usize> {
    let pointer = read_value(read, base, offset).ok()?;
    valid_pointer(pointer).then_some(pointer as usize)
}

fn asset_hash(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    handle: usize,
) -> Option<u32> {
    let entry = read_pointer(read, handle, 0)?;
    let identity = read_pointer(read, entry, 0)?;
    read_value(read, identity, 4).ok()
}

pub(super) fn read_color(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    player: usize,
) -> Option<u32> {
    let argb = read_value(read, player, PLAYER_COLOR).ok()?;
    (argb >> 24 != 0).then_some(argb & 0x00ff_ffff)
}

pub(super) fn read_power(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    player: usize,
) -> Option<Power> {
    // The Steam HUD at RVA 0x664d9b reads the player's power record.
    // It uses zero supply while the power shutdown list is nonempty.
    let power = read_value(read, player, 0x74).ok()?;
    if !valid_pointer(power) {
        return None;
    }
    let shutdown_list = power.checked_add(0x20)?;
    let mut record = [0; 0x24];
    read(power as usize, &mut record).ok()?;
    let head = word(&record, 0x20);
    if !valid_pointer(head) {
        return None;
    }
    let generated = if head == shutdown_list {
        word(&record, 0x04)
    } else {
        0
    };
    let consumed = word(&record, 0x08);
    (i32::try_from(generated).is_ok() && i32::try_from(consumed).is_ok()).then_some(Power {
        generated,
        consumed,
    })
}

pub(super) fn read_protocol_points(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    player: usize,
) -> Option<u32> {
    // The Steam HUD loads this counter through the player's SCPoint object.
    let object = read_value(read, player, PLAYER_PROTOCOL_STORE).ok()?;
    if !valid_pointer(object) {
        return None;
    }
    let points = read_value(read, object as usize, PROTOCOL_POINTS).ok()?;
    i32::try_from(points).ok().map(|points| points as u32)
}

pub(super) fn read_protocols(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    player: usize,
) -> Option<Vec<Protocol>> {
    let store = read_pointer(read, player, PLAYER_PROTOCOL_STORE)?;
    let offset = checked_address(store, OWNED_PROTOCOLS).ok()?;
    let mut header = [0; 12];
    read(offset, &mut header).ok()?;
    let (begin, end, capacity) = (word(&header, 0), word(&header, 4), word(&header, 8));
    if begin == 0 && end == 0 && capacity == 0 {
        return Some(Vec::new());
    }
    if !valid_pointer(begin)
        || end < begin
        || capacity < end
        || !end.is_multiple_of(4)
        || !capacity.is_multiple_of(4)
        || (capacity - begin) as usize > MAX_PROTOCOLS * 4
    {
        return None;
    }
    let mut entries = [0; MAX_PROTOCOLS * 4];
    let entries = &mut entries[..(end - begin) as usize];
    if !entries.is_empty() {
        read(begin as usize, entries).ok()?;
    }
    let mut choices = Vec::new();
    for entry in entries.chunks_exact(4) {
        let handle = word(entry, 0);
        if !valid_pointer(handle) {
            return None;
        }
        // Steam's owned-tech query at RVA 0x1CBE20 compares the name hash on this asset.
        let hash = asset_hash(read, handle as usize)?;
        if let Some(tech) = protocols::definition(hash) {
            choices.push((hash, tech));
        }
    }
    let mut latest = [0; 12];
    read(offset, &mut latest).ok()?;
    if latest != header || read_pointer(read, player, PLAYER_PROTOCOL_STORE)? != store {
        return None;
    }
    Some(
        choices
            .iter()
            .map(|(id, tech)| Protocol {
                id: *id,
                name: tech.name,
                state: if !tech.active {
                    ProtocolState::Passive
                } else if tech.family != 0
                    && choices
                        .iter()
                        .any(|(_, other)| other.family == tech.family && other.rank > tech.rank)
                {
                    ProtocolState::Superseded
                } else {
                    ProtocolState::Active
                },
            })
            .collect(),
    )
}

// Steam 1.12 checks the SCPoint disabled-ID list at RVA 0x47a450 after
// checking price, ownership and prerequisites (RVA 0x4c3b50).
pub(super) fn selectable_protocols(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    player: usize,
    faction: Option<Faction>,
    points: Option<u32>,
    owned: Option<&[Protocol]>,
) -> Option<Vec<u32>> {
    let owned = owned?;
    if faction? != Faction::Allies || points? == 0 {
        return Some(Vec::new());
    }
    let store = read_pointer(read, player, PLAYER_PROTOCOL_STORE)?;
    let address = checked_address(store, DISABLED_PROTOCOLS).ok()?;
    let mut bounds = [0; 8];
    read(address, &mut bounds).ok()?;
    let start = word(&bounds, 0);
    let size = word(&bounds, 4).checked_sub(start)? as usize;
    if size > MAX_PROTOCOLS * 4 || !size.is_multiple_of(4) || (size > 0 && !valid_pointer(start)) {
        return None;
    }
    let mut disabled = [0; MAX_PROTOCOLS * 4];
    if size > 0 {
        read(start as usize, &mut disabled[..size]).ok()?;
    }
    let mut latest = [0; 8];
    read(address, &mut latest).ok()?;
    if latest != bounds || read_pointer(read, player, PLAYER_PROTOCOL_STORE)? != store {
        return None;
    }
    Some(
        protocols::allied_opening()
            .iter()
            .copied()
            .filter(|id| {
                !owned.iter().any(|tech| tech.id == *id)
                    && !disabled[..size]
                        .chunks_exact(4)
                        .any(|raw| word(raw, 0) == *id)
            })
            .collect(),
    )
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

#[derive(Default)]
pub(super) struct PlayerRoster {
    pub allies: Option<Vec<PlayerEntry>>,
    pub enemies: Option<Vec<PlayerEntry>>,
}

pub(super) fn read_roster(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    image_base: usize,
    context: usize,
    local: PlayerEntry,
) -> io::Result<PlayerRoster> {
    let player_vtable = checked_address(image_base, PLAYER_VTABLE_RVA)? as u32;
    if read_value(read, local.address, 0)? != player_vtable {
        return Err(invalid_roster());
    }
    let (allies, enemies) = read_relation_masks(read, local.address)?;
    let local_bit = 1 << local.id;
    if allies & local_bit == 0 {
        return Err(invalid_roster());
    }
    let allies = allies & !(local_bit | 1);
    // The map's neutral and civilian owners are not enemy players.
    let enemies = enemies & !(local_bit | 0b11);
    let mut roster = [0; MAX_PLAYERS * 4];
    let roster: &[u8] = if (allies | enemies) == 0
        || read(checked_address(context, ROSTER)?, &mut roster).is_ok()
    {
        &roster
    } else {
        &[]
    };
    Ok(PlayerRoster {
        allies: resolve_players(read, roster, player_vtable, allies).ok(),
        enemies: resolve_players(read, roster, player_vtable, enemies).ok(),
    })
}

fn resolve_players(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    roster: &[u8],
    player_vtable: u32,
    mut remaining: u32,
) -> io::Result<Vec<PlayerEntry>> {
    let mut players = Vec::new();
    for slot in roster.chunks_exact(4) {
        if remaining == 0 {
            break;
        }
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
        if read_value(read, address, 0)? != player_vtable {
            return Err(invalid_roster());
        }
        remaining &= !(1 << id);
        let mut observer = [0];
        read(checked_address(address, PLAYER_OBSERVER)?, &mut observer)?;
        if observer[0] != 0 {
            continue;
        }
        if !valid_pointer(read_value(read, address, PLAYER_TEAM)?) {
            return Err(invalid_roster());
        }
        players.push(PlayerEntry { id, address });
    }
    if remaining != 0 {
        return Err(invalid_roster());
    }
    players.sort_unstable_by_key(|player| player.id);
    Ok(players)
}

fn read_relation_masks(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    local_player: usize,
) -> io::Result<(u32, u32)> {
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
    let mut enemies = 0;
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
            match relation {
                ALLIED => allies |= 1 << id,
                ENEMY => enemies |= 1 << id,
                _ => {}
            }
            node = word(&entry, 8);
        }
    }
    if seen.count_ones() != entry_count {
        return Err(invalid_roster());
    }
    Ok((allies, enemies))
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
    fn protocol_choices_require_points_ownership_and_a_readable_exclusion_list() {
        let player = 0x300000usize;
        let store = 0x400000u32;
        let list = 0x500000u32;
        let [air, high_tech, scan]: [u32; 3] = protocols::allied_opening().try_into().unwrap();
        let owned = [Protocol {
            id: scan,
            name: "侦察扫描",
            state: ProtocolState::Active,
        }];
        let choices = |side, points, known, size: u32| {
            selectable_protocols(
                &mut |address, bytes| {
                    if address == player + PLAYER_PROTOCOL_STORE {
                        bytes.copy_from_slice(&store.to_le_bytes());
                    } else if address == store as usize + DISABLED_PROTOCOLS {
                        bytes[..4].copy_from_slice(&list.to_le_bytes());
                        bytes[4..].copy_from_slice(&(list + size).to_le_bytes());
                    } else if address == list as usize {
                        bytes.copy_from_slice(&high_tech.to_le_bytes());
                    } else {
                        return Err(io::ErrorKind::NotFound.into());
                    }
                    Ok(())
                },
                player,
                Some(side),
                points,
                known,
            )
        };
        let allies = Faction::Allies;
        assert_eq!(
            choices(allies, Some(1), Some(&[]), 0),
            Some(protocols::allied_opening().to_vec())
        );
        assert_eq!(choices(allies, Some(1), Some(&owned), 4), Some(vec![air]));
        assert_eq!(choices(allies, Some(0), Some(&owned), 0), Some(vec![]));
        assert_eq!(choices(Faction::Japan, Some(1), Some(&[]), 0), Some(vec![]));
        assert_eq!(choices(allies, None, Some(&[]), 0), None);
        assert_eq!(choices(allies, Some(1), None, 0), None);
        assert_eq!(choices(allies, Some(1), Some(&[]), 5), None);
    }

    #[test]
    fn reads_effective_power_and_distinguishes_zero_from_unavailable() {
        const PLAYER: usize = 0x300000;
        const POWER: u32 = 0x400000;
        let sample = |generated: u32, consumed: u32, head: u32| {
            let mut record = [0; 0x24];
            for (offset, value) in [(4, generated), (8, consumed), (0x20, head)] {
                record[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
            }
            read_power(
                &mut |address, bytes| {
                    match address {
                        address if address == PLAYER + 0x74 => {
                            bytes.copy_from_slice(&POWER.to_le_bytes());
                        }
                        address if address == POWER as usize => bytes.copy_from_slice(&record),
                        _ => return Err(io::ErrorKind::NotFound.into()),
                    }
                    Ok(())
                },
                PLAYER,
            )
        };
        assert_eq!(
            sample(100, 80, POWER + 0x20),
            Some(Power {
                generated: 100,
                consumed: 80
            })
        );
        assert_eq!(
            sample(100, 80, 0x500000),
            Some(Power {
                generated: 0,
                consumed: 80
            })
        );
        assert_eq!(
            sample(0, 0, POWER + 0x20),
            Some(Power {
                generated: 0,
                consumed: 0
            })
        );
        assert_eq!(sample(100, 80, 0), None);
        assert_eq!(sample(100, u32::MAX, POWER + 0x20), None);
    }

    #[test]
    fn resolves_allies_and_enemies_without_neutral_players_or_observers() {
        const IMAGE: usize = 0x400000;
        const CONTEXT: usize = 0x500000;
        const LOCAL: usize = 0x600000;
        const ALLY: usize = 0x610000;
        const ENEMY: usize = 0x620000;
        const OBSERVER: usize = 0x630000;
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
        for (id, address) in [(2, LOCAL), (3, ALLY), (4, ENEMY), (6, OBSERVER)] {
            write(address, &[IMAGE + PLAYER_VTABLE_RVA]);
            write(address + PLAYER_INDEX, &[id]);
            write(address + PLAYER_TEAM, &[0x800000 + id * 4]);
            write(address + PLAYER_OBSERVER, &[usize::from(id == 6)]);
        }
        let mut roster = [0; MAX_PLAYERS];
        roster[..4].copy_from_slice(&[ENEMY, LOCAL, ALLY, OBSERVER]);
        write(CONTEXT + ROSTER, &roster);
        write(LOCAL + RELATION_MAP, &[MAP]);
        write(MAP + MAP_BUCKETS, &[BUCKETS, 2, 6]);
        write(BUCKETS, &[NODES, NODES + 24, 0]);
        write(
            NODES,
            &[
                2,
                2,
                NODES + 12,
                4,
                0,
                NODES + 36,
                3,
                2,
                0,
                5,
                1,
                NODES + 48,
                1,
                0,
                NODES + 60,
                6,
                0,
                0,
            ],
        );

        let read = |memory: &BTreeMap<usize, u8>| {
            read_roster(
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
        let roster = read(&memory).unwrap();
        assert_eq!(
            roster.allies.unwrap(),
            [PlayerEntry {
                id: 3,
                address: ALLY
            }]
        );
        assert_eq!(
            roster.enemies.unwrap(),
            [PlayerEntry {
                id: 4,
                address: ENEMY
            }]
        );

        memory.remove(&ENEMY);
        let roster = read(&memory).unwrap();
        assert_eq!(roster.allies.unwrap().len(), 1);
        assert!(roster.enemies.is_none());

        memory.insert(NODES + 28, 1);
        assert!(read(&memory).unwrap().allies.unwrap().is_empty());
        memory.remove(&(NODES + 28));
        assert!(read(&memory).is_err());
    }
}
