//! Commands and capability readings for the verified Steam 1.12 build.

#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(u32)]
pub enum Stance {
    Guard = 0,
    Aggressive = 1,
    HoldGround = 2,
    HoldFire = 3,
}

#[derive(Clone, Debug, PartialEq)]
pub enum UnitOrder {
    Move([i32; 2]),
    SetStance(Stance),
    SetMode {
        alternate: bool,
    },
    UseAbility {
        id: String,
        target: crate::AbilityTarget,
    },
}

#[cfg(any(windows, test))]
mod steam {
    use std::io;

    use super::Stance;
    use crate::{
        allied_abilities::{self, Ability},
        object_details::{MODULE_LIMIT, valid_pointer},
        steam::read_value,
        unit_modes::{self, ToggleMode},
        units::{MODULES, word},
    };

    pub(crate) const GAME_MODE: usize = 0x148;
    pub(crate) const SKIRMISH: u32 = 2;
    pub(crate) const STANCES: usize = 0x380;
    pub(crate) const STANCE_VALUE: usize = 0x38;
    pub(crate) const STANCES_VTABLE: usize = 0x83f118;
    pub(crate) const TOGGLE_VTABLE: usize = 0x84bef0;
    pub(crate) const MODULE_DATA: usize = 0x04;
    pub(crate) const MODULE_OBJECT: usize = 0x08;
    pub(crate) const TOGGLE_POWER: usize = 0x08;
    pub(crate) const POWER_DATA: usize = 0x08;
    pub(crate) const POWER_TYPE: usize = 0x14;
    pub(crate) const POWER_NO_TARGET: u32 = 4;
    pub(crate) const ASSET_NAME: usize = 0;
    pub(crate) const ASSET_HASH: usize = 4;

    #[derive(Clone, Copy, Debug)]
    pub struct NativeCapabilities {
        pub stance: Option<Stance>,
        pub mode: Option<NativeMode>,
        pub abilities: &'static [Ability],
    }

    #[derive(Clone, Copy, Debug)]
    pub struct NativeMode {
        pub alternate: bool,
        pub next_label: &'static str,
    }

    pub(crate) fn read_capabilities(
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
        let abilities = allied_abilities::for_unit(hash);
        (stance.is_some() || mode.is_some() || !abilities.is_empty()).then_some(
            NativeCapabilities {
                stance,
                mode,
                abilities,
            },
        )
    }

    pub(crate) fn read_stance(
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

    pub(crate) fn find_toggle(
        read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
        base: usize,
        address: u32,
        thing: &[u8],
        mode: ToggleMode,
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
}

#[cfg(any(windows, test))]
pub use steam::*;
