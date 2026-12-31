use std::io;

use super::{
    layout::MODULES,
    object_details::MODULE_LIMIT,
    unit_modes::{self, ToggleMode},
};
use crate::{
    catalogs::abilities,
    memory::{read_value, valid_pointer, word},
    model::{Ability, NativeCapabilities, NativeMode, Stance},
};

pub(super) const GAME_MODE: usize = 0x148;
pub(super) const SKIRMISH: u32 = 2;
pub(super) const PLAYER_MESSAGES: usize = 0x8e8148;

pub(super) fn stream_available(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    base: usize,
) -> bool {
    read_value(read, base, PLAYER_MESSAGES).is_ok_and(valid_pointer)
}

pub(super) const AI: usize = 0x374;
pub(super) const AI_STATE_MACHINE: usize = 0x3c;
// The ordinary AttackObject case of the unit order dispatcher (RVA
// 0x3c5bea) enters UnitAIAttackObjectState (10), not ForceAttackObject.
pub(super) const ATTACK_SLOT: usize = 0xb4;
pub(super) const ATTACK_FUNCTION: usize = 0x3acb70;
pub(super) const ORDER_INTERFACE: usize = 0x24;
pub(super) const ORDER_DISPATCH: usize = 0x3c58a0;
pub(super) const ORDER_ATTACK: usize = 0x1b3970;
pub(super) const ATTACK_ENTRY: [u8; 15] = [
    0x83, 0xec, 0x5c, 0x8b, 0x44, 0x24, 0x68, 0x56, 0x6a, 0x01, 0x50, 0x8b, 0xf1, 0x6a, 0x0b,
];
pub(super) const STANCES: usize = 0x380;
pub(super) const STANCE_VALUE: usize = 0x38;
pub(super) const STANCES_VTABLE: usize = 0x83f118;
pub(super) const TOGGLE_VTABLE: usize = 0x84bef0;
pub(super) const MODULE_DATA: usize = 0x04;
pub(super) const MODULE_OBJECT: usize = 0x08;
pub(super) const TOGGLE_POWER: usize = 0x08;
pub(super) const POWER_DATA: usize = 0x08;
pub(super) const POWER_TYPE: usize = 0x14;
pub(super) const POWER_NO_TARGET: u32 = 4;
pub(super) const ASSET_NAME: usize = 0;
pub(super) const ASSET_HASH: usize = 4;

pub(super) fn read_capabilities(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    base: usize,
    address: u32,
    thing: &[u8],
    hash: u32,
) -> Option<NativeCapabilities> {
    let stance = read_stance(read, base, address, thing);
    let mode = unit_modes::toggle_mode(hash).and_then(|mode| {
        find_toggle(read, base, address, thing, mode)?;
        let alternate = unit_modes::toggle_active(thing);
        Some(NativeMode {
            alternate,
            next_label: if alternate {
                mode.normal
            } else {
                mode.alternate
            },
        })
    });
    let abilities = available_abilities(hash, thing);
    let direct_attack = can_attack(read, base, address, thing, hash);
    (stance.is_some() || mode.is_some() || !abilities.is_empty() || direct_attack).then_some(
        NativeCapabilities {
            direct_attack,
            stance,
            mode,
            abilities,
        },
    )
}

// Both observation and final order validation use the current unit state.
pub(super) fn available_abilities(hash: u32, thing: &[u8]) -> &'static [Ability<'static>] {
    let abilities = abilities::for_unit(hash);
    // SpecialPower_TeslaNova requires OVER_WATER. Recheck on dispatch as well.
    if hash == 0xAFF6_2E78 && !unit_modes::over_water(thing) {
        return &[];
    }
    if unit_modes::unpacking(thing) && abilities.iter().any(|ability| ability.id == "deploy") {
        return &[];
    }
    abilities
}

pub(super) fn can_attack(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    base: usize,
    address: u32,
    thing: &[u8],
    hash: u32,
) -> bool {
    // Loading a passenger changes the IFV's weapon and target compatibility.
    if crate::attack_range(hash).is_none()
        || unit_modes::no_attack(thing)
        || super::units::containment(thing).is_some()
        || (hash == 0xBB06_395A
            && word(thing, unit_modes::OCCUPIED_STATUS_WORD) & unit_modes::OCCUPIED_STATUS_MASK
                != 0)
    {
        return false;
    }
    let ai = word(thing, AI);
    if !valid_pointer(ai)
        || read_value(read, ai as usize, MODULE_OBJECT).ok() != Some(address)
        || !read_value(read, ai as usize, AI_STATE_MACHINE).is_ok_and(valid_pointer)
    {
        return false;
    }
    let Ok(table) = read_value(read, ai as usize, 0) else {
        return false;
    };
    let Ok(orders) = read_value(read, ai as usize, ORDER_INTERFACE) else {
        return false;
    };
    let mut entry = [0; ATTACK_ENTRY.len()];
    valid_pointer(table)
        && valid_pointer(orders)
        && read_value(read, table as usize, ATTACK_SLOT)
            .is_ok_and(|v| v as usize == base + ATTACK_FUNCTION)
        && read_value(read, orders as usize, 0).is_ok_and(|v| v as usize == base + ORDER_DISPATCH)
        && read(base + ORDER_ATTACK, &mut entry).is_ok()
        && entry == ATTACK_ENTRY
}

pub(super) fn read_stance(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    base: usize,
    address: u32,
    thing: &[u8],
) -> Option<Stance> {
    let module = word(thing, STANCES);
    if !valid_pointer(module)
        || read_value(read, module as usize, 0).ok()? as usize != base + STANCES_VTABLE
        || read_value(read, module as usize, MODULE_OBJECT).ok()? != address
    {
        return None;
    }
    match read_value(read, module as usize, STANCE_VALUE).ok()? {
        0 => Some(Stance::Guard),
        1 => Some(Stance::Aggressive),
        2 => Some(Stance::HoldGround),
        3 => Some(Stance::HoldFire),
        _ => None,
    }
}

pub(super) fn find_toggle(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    base: usize,
    address: u32,
    thing: &[u8],
    mode: ToggleMode<'_>,
) -> Option<u32> {
    let modules = word(thing, MODULES) as usize;
    let read_word = |read: &mut _, pointer, offset| {
        valid_pointer(pointer)
            .then(|| read_value(read, pointer as usize, offset).ok())
            .flatten()
    };
    for index in 0..MODULE_LIMIT {
        let module = read_value(read, modules, index * 4).ok()?;
        if read_word(read, module, 0)? as usize != base + TOGGLE_VTABLE {
            continue;
        }
        if read_word(read, module, MODULE_OBJECT)? != address {
            return None;
        }
        let data = read_word(read, module, MODULE_DATA)?;
        let power = read_word(read, data, TOGGLE_POWER)?;
        let power_data = read_word(read, power, POWER_DATA)?;
        let asset = read_word(read, power_data, ASSET_NAME)?;
        // The no-target dispatch is valid only for the intended power.
        if read_word(read, power_data, POWER_TYPE)? == POWER_NO_TARGET
            && read_word(read, asset, ASSET_HASH)? == mode.power_hash
        {
            return Some(module);
        }
    }
    None
}
