//! Optional Thing data from the verified Steam TUC 1.12 image.

use std::io;

use super::{building_catalog, steam::read_value, unit_catalog};

const PRODUCTION_VTABLE: usize = 0x846c38;
pub(super) const MODULE_LIMIT: usize = 96;
const QUEUE_LIMIT: usize = 50;
const PLACED_STRUCTURE: usize = 0x110;

#[derive(Clone, Copy, Debug)]
pub struct Health {
    pub current: f32,
    pub max: f32,
}

#[derive(Debug)]
pub struct ProductionItem {
    pub template_hash: u32,
    pub name: Option<&'static str>,
    pub progress: Option<f32>,
    pub active: bool,
    pub paused: bool,
    pub ready_to_place: bool,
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

pub(super) fn read_production(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    image_base: usize,
    modules: u32,
) -> Option<Vec<ProductionItem>> {
    if !valid_pointer(modules) {
        return None;
    }
    let vtable = u32::try_from(image_base.checked_add(PRODUCTION_VTABLE)?).ok()?;
    let mut items = Vec::new();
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
    items: &mut Vec<ProductionItem>,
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
        if items.len() == QUEUE_LIMIT {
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
                items.push(ProductionItem {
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
            2 => {} // Upgrades are separate from unit and structure production.
            _ => return None,
        }
        active = false;
        previous = node;
        node = word(&entry, 0x54);
    }
    (node == 0 && previous == tail).then_some(())
}

pub(super) fn valid_pointer(pointer: u32) -> bool {
    pointer >= 0x10000 && pointer.is_multiple_of(4)
}

fn word(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap())
}
