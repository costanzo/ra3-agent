//! Optional Thing data from the verified Steam TUC 1.12 image.

use std::io;

use super::{layout::TEMPLATE, players::MAX_PLAYERS};
use crate::{
    catalogs::{buildings as building_catalog, units as unit_catalog},
    memory::{checked_address, read_value, valid_pointer, word},
    model::{BuildingControl, Clearance, Health, ProductionItem, Visibility},
};

const PRODUCTION_VTABLE: usize = 0x846c38;
pub(super) const MODULE_LIMIT: usize = 96;
const QUEUE_LIMIT: usize = 50;
const PLACED_STRUCTURE: usize = 0x110;
pub(super) const SHROUD_RECORD: usize = 0x9c;
pub(super) const SHROUD_OWNER_INTERFACE: u32 = 0x64;
pub(super) const SHROUD_STATES: usize = 0x24;

pub(super) fn read_local_visibility(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    address: u32,
    thing: &[u8],
    player_id: u32,
) -> Option<Visibility> {
    // Steam's Thing shroud query (RVA 0x339ea0) reads the per-player state
    // from this record. Its owner is the Thing interface at +0x64.
    let record = word(thing, SHROUD_RECORD);
    let player = player_id as usize;
    if !valid_pointer(record) || player >= MAX_PLAYERS {
        return None;
    }
    let mut bytes = [0; SHROUD_STATES + MAX_PLAYERS * 4];
    checked_address(record as usize, bytes.len() - 1).ok()?;
    read(record as usize, &mut bytes).ok()?;
    if word(&bytes, 4) != address.checked_add(SHROUD_OWNER_INTERFACE)? {
        return None;
    }
    // The shroud update (RVA 0x721650) marks full or partial sight as 1/2.
    // Fogged and unexplored areas are 3/4. Zero is pending recomputation.
    match word(&bytes, SHROUD_STATES + player * 4) {
        1 | 2 => Some(Visibility::Visible),
        3 | 4 => Some(Visibility::Hidden),
        _ => None,
    }
}
pub(super) const REPAIR_MODULE: usize = 0x384;
pub(super) const REPAIR_VTABLE: usize = 0x832e78;
pub(super) const REPAIR_FLAGS: usize = 0x30;
pub(super) const STRUCTURE_KIND: usize = 0xc0;
pub(super) const STRUCTURE_MASK: u32 = 1 << 9;
pub(super) const UNSALEABLE_KIND: usize = 0xd0;
pub(super) const UNSALEABLE_MASK: u32 = 1 << 23;
pub(super) const BUILDING_STATUS: usize = 0x80;
pub(super) const INACTIVE_BUILDING_MASK: u32 = (1 << 0) | (1 << 2) | (1 << 21);
pub(super) const CANNOT_BE_SOLD: u32 = 1 << 13;
pub(super) const BUILDING_FLAGS: usize = 0x470;
pub(super) const UNAVAILABLE_BUILDING_MASK: u32 = 1 << 8;

pub(super) fn structure_ready(thing: &[u8]) -> bool {
    let status = word(thing, BUILDING_STATUS);
    let unpacking = word(thing, BUILDING_STATUS + 5 * 4) & (1 << 2) != 0;
    status & INACTIVE_BUILDING_MASK == 0 && !unpacking
}

pub(super) fn producer_ready(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    address: u32,
    thing: &[u8],
) -> Option<bool> {
    if !structure_ready(thing) || word(thing, 0x94) & (1 << 2) != 0 {
        return Some(false);
    }
    Some(read_value(read, address as usize, BUILDING_FLAGS).ok()? & UNAVAILABLE_BUILDING_MASK == 0)
}

pub(super) fn has_upgrade(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    thing: &[u8],
    upgrade: u32,
) -> Option<bool> {
    // The Steam object upgrade check at RVA 0x39baa0 reads the ordered set
    // at Thing+0x3f8. Its root is at +0xc, with child links at +0/+4.
    let mut node = word(thing, 0x404);
    for _ in 0..64 {
        if node == 0 {
            return Some(false);
        }
        if !valid_pointer(node) {
            return None;
        }
        let mut entry = [0; 0x14];
        read(node as usize, &mut entry).ok()?;
        match upgrade.cmp(&word(&entry, 0x10)) {
            std::cmp::Ordering::Equal => return Some(true),
            std::cmp::Ordering::Less => node = word(&entry, 0x04),
            std::cmp::Ordering::Greater => node = word(&entry, 0x00),
        }
    }
    None
}

pub(super) fn can_unload(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    base: usize,
    object: u32,
    thing: &[u8],
) -> bool {
    use super::unit_modes::{OCCUPIED_STATUS_MASK, OCCUPIED_STATUS_WORD};
    if word(thing, OCCUPIED_STATUS_WORD) & OCCUPIED_STATUS_MASK == 0 {
        return false;
    }
    // Follow the same contain interface as the already supported transport evacuation.
    let mut interface = word(thing, 0x328);
    if interface == 0 {
        let begin = word(thing, 0x32c);
        let end = word(thing, 0x330);
        if !valid_pointer(begin) || end <= begin {
            return false;
        }
        interface = read_value(read, begin as usize, 0).unwrap_or(0);
    }
    if !valid_pointer(interface)
        || read_value(read, (interface - 0x1c) as usize, 0).ok() != Some(object)
    {
        return false;
    }
    let vtable = read_value(read, interface as usize, 0).unwrap_or(0);
    valid_pointer(vtable)
        && read_value(read, vtable as usize, 0x88)
            .ok()
            .map(|value| value as usize)
            == base.checked_add(0x38fc50)
}

pub(super) fn building_control(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    base: usize,
    address: u32,
    thing: &[u8],
) -> Option<BuildingControl> {
    let template = word(thing, TEMPLATE) as usize;
    let status = word(thing, BUILDING_STATUS);
    if status & INACTIVE_BUILDING_MASK != 0
        || read_value(read, template, STRUCTURE_KIND).ok()? & STRUCTURE_MASK == 0
        || read_value(read, address as usize, BUILDING_FLAGS).ok()? & UNAVAILABLE_BUILDING_MASK != 0
    {
        return None;
    }
    let can_sell = status & CANNOT_BE_SOLD == 0
        && read_value(read, template, UNSALEABLE_KIND).ok()? & UNSALEABLE_MASK == 0;
    let module = word(thing, REPAIR_MODULE);
    let repairing = (|| {
        if !valid_pointer(module)
            || read_value(read, module as usize, 0).ok()? as usize != base + REPAIR_VTABLE
            || read_value(read, module as usize, 8).ok()? != address
        {
            return None;
        }
        Some(read_value(read, module as usize, REPAIR_FLAGS).ok()? & 1 != 0)
    })();
    let can_unload = can_unload(read, base, address, thing);
    (can_sell || repairing.is_some() || can_unload).then_some(BuildingControl {
        clearance: None,
        can_sell,
        repairing,
        can_unload,
    })
}

pub(super) fn read_health(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    body: u32,
) -> Option<Health> {
    if !valid_pointer(body) {
        return None;
    }
    let mut bytes = [0; 16];
    read(body as usize, &mut bytes).ok()?;
    let current = f32::from_bits(word(&bytes, 4));
    let max = f32::from_bits(word(&bytes, 12));
    (current.is_finite() && max.is_finite() && max > 0.0).then_some(Health {
        current: current.max(0.0),
        max,
    })
}

#[derive(Default)]
pub(super) struct Production {
    pub items: Vec<ProductionItem>,
    upgrading: bool,
}

// Only the deployed Allied yard may request this particular object upgrade.
// Keep unreadable state distinct from an idle, eligible producer.
pub(super) fn clearance(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    hash: u32,
    address: u32,
    thing: &[u8],
    production: &Production,
) -> Option<Clearance> {
    use crate::catalogs::production::{ALLIED_TECH2, ALLIED_TECH3};
    if building_catalog::canonical_id(hash) != 0x61A0_93F6 || !producer_ready(read, address, thing)?
    {
        return None;
    }
    if has_upgrade(read, thing, ALLIED_TECH2)? || has_upgrade(read, thing, ALLIED_TECH3)? {
        Some(Clearance::Unlocked)
    } else if production.upgrading {
        Some(Clearance::Researching)
    } else {
        production.items.is_empty().then_some(Clearance::Available)
    }
}

pub(super) fn read_production(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    image_base: usize,
    modules: u32,
) -> Option<Production> {
    if !valid_pointer(modules) {
        return None;
    }
    let vtable = u32::try_from(image_base.checked_add(PRODUCTION_VTABLE)?).ok()?;
    let mut items = Production::default();
    let mut found = false;
    for index in 0..MODULE_LIMIT {
        let module = read_value(read, modules as usize, index * 4).ok()?;
        if module == 0 {
            return found.then_some(items);
        }
        if !valid_pointer(module) {
            return None;
        }
        if read_value(read, module as usize, 0).ok()? == vtable {
            found = true;
            read_queue(read, module as usize, &mut items)?;
        }
    }
    None
}

fn read_queue(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    module: usize,
    queue: &mut Production,
) -> Option<()> {
    // ProductionUpdate::xfer walks the queue from +0x34 through each entry's +0x54 link.
    let mut node = read_value(read, module, 0x34).ok()?;
    let tail = read_value(read, module, 0x38).ok()?;
    let mut previous = 0;
    let mut active = true;
    for _ in 0..128 {
        if node == 0 {
            return (previous == tail).then_some(());
        }
        if queue.items.len() == QUEUE_LIMIT {
            return Some(());
        }
        if !valid_pointer(node) {
            return None;
        }
        let mut entry = [0; 0x66];
        read(node as usize, &mut entry).ok()?;
        if word(&entry, 0x58) != previous {
            return None;
        }
        match word(&entry, 0x0c) {
            1 => {
                let template = word(&entry, 0x10);
                if !valid_pointer(template) {
                    return None;
                }
                let template_hash = read_value(read, template as usize, 0x08).ok()?;
                let progress = f32::from_bits(word(&entry, 0x1c));
                let paused = entry[0x64] != 0;
                let structure_name = building_catalog::name(template_hash);
                queue.items.push(ProductionItem {
                    template_hash,
                    name: unit_catalog::name(template_hash).or(structure_name),
                    progress: (0.0..=100.0).contains(&progress).then_some(progress),
                    active,
                    paused,
                    ready_to_place: active
                        && !paused
                        && entry[0x65] == 0
                        && progress == 100.0
                        && structure_name.is_some()
                        && read_value(read, module, PLACED_STRUCTURE).ok() == Some(0),
                });
            }
            2 => queue.upgrading = true,
            _ => return None,
        }
        active = false;
        previous = node;
        node = word(&entry, 0x54);
    }
    (node == 0 && previous == tail).then_some(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profiles::steam_tuc_112::layout::THING_BYTES;

    #[test]
    fn reads_only_the_local_players_initialized_shroud_state() {
        const THING: u32 = 0x20000;
        const RECORD: u32 = 0x30000;
        let mut thing = [0; THING_BYTES];
        thing[SHROUD_RECORD..SHROUD_RECORD + 4].copy_from_slice(&RECORD.to_le_bytes());
        let local_state_offset = SHROUD_STATES + 2 * 4;

        for (state, expected) in [
            (0u32, None),
            (1, Some(Visibility::Visible)),
            (2, Some(Visibility::Visible)),
            (3, Some(Visibility::Hidden)),
            (4, Some(Visibility::Hidden)),
            (5, None),
        ] {
            let mut read = |address, bytes: &mut [u8]| {
                assert_eq!(address, RECORD as usize);
                bytes[4..8].copy_from_slice(&(THING + SHROUD_OWNER_INTERFACE).to_le_bytes());
                bytes[SHROUD_STATES..SHROUD_STATES + 4].copy_from_slice(&1u32.to_le_bytes());
                bytes[local_state_offset..local_state_offset + 4]
                    .copy_from_slice(&state.to_le_bytes());
                Ok(())
            };
            assert_eq!(read_local_visibility(&mut read, THING, &thing, 2), expected);
            assert_eq!(read_local_visibility(&mut read, THING + 4, &thing, 2), None);
        }

        let mut unreadable = |_, _: &mut [u8]| Err(io::ErrorKind::NotFound.into());
        assert_eq!(
            read_local_visibility(&mut unreadable, THING, &thing, 2),
            None
        );
    }

    #[test]
    fn allied_yard_clearance_requires_readable_upgrade_state_and_a_free_queue() {
        const YARD: u32 = 0x61a093f6;
        let mut thing = [0u8; THING_BYTES];
        let mut read = |address: usize, entry: &mut [u8]| {
            match address {
                BUILDING_FLAGS => entry.fill(0),
                0x10000 => entry[0x10..0x14].copy_from_slice(&0xb0ade8c1u32.to_le_bytes()),
                _ => return Err(io::ErrorKind::UnexpectedEof.into()),
            }
            Ok(())
        };
        let mut queue = Production::default();
        assert_eq!(clearance(&mut read, 0x8209C058, 0, &thing, &queue), None);
        assert_eq!(
            clearance(&mut read, YARD, 0, &thing, &queue),
            Some(Clearance::Available)
        );
        let mut entry = [0u8; 0x66];
        entry[0xc] = 2;
        read_queue(
            &mut |address, buffer| {
                match address {
                    0x34 | 0x38 => buffer.copy_from_slice(&0x20000u32.to_le_bytes()),
                    0x20000 => buffer.copy_from_slice(&entry),
                    _ => return Err(io::ErrorKind::UnexpectedEof.into()),
                }
                Ok(())
            },
            0,
            &mut queue,
        )
        .unwrap();
        assert!(queue.items.is_empty());
        assert_eq!(
            clearance(&mut read, YARD, 0, &thing, &queue),
            Some(Clearance::Researching)
        );
        thing[0x404..0x408].copy_from_slice(&0x10000u32.to_le_bytes());
        assert_eq!(
            clearance(&mut read, YARD, 0, &thing, &queue),
            Some(Clearance::Unlocked)
        );
        thing[0x404..0x408].copy_from_slice(&0x20000u32.to_le_bytes());
        assert_eq!(clearance(&mut read, YARD, 0, &thing, &queue), None);
    }

    #[test]
    fn distinguishes_missing_upgrades_from_unreadable_nodes() {
        const ROOT: u32 = 0x10000;
        const LOWER: u32 = 0x11000;
        const HIGHER: u32 = 0x12000;
        let mut thing = [0; THING_BYTES];
        thing[0x404..0x408].copy_from_slice(&ROOT.to_le_bytes());

        let mut read = |address: usize, entry: &mut [u8]| {
            let (hash, lower, higher): (u32, u32, u32) = match address as u32 {
                ROOT => (200, LOWER, HIGHER),
                LOWER => (100, 0, 0),
                _ => return Err(io::ErrorKind::UnexpectedEof.into()),
            };
            entry[0x10..0x14].copy_from_slice(&hash.to_le_bytes());
            entry[0x04..0x08].copy_from_slice(&lower.to_le_bytes());
            entry[0x00..0x04].copy_from_slice(&higher.to_le_bytes());
            Ok(())
        };

        assert_eq!(has_upgrade(&mut read, &thing, 200), Some(true));
        assert_eq!(has_upgrade(&mut read, &thing, 100), Some(true));
        assert_eq!(has_upgrade(&mut read, &thing, 150), Some(false));
        assert_eq!(has_upgrade(&mut read, &thing, 300), None);
    }
}
