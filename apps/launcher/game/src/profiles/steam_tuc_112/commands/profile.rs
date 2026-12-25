use super::super::{
    capabilities as unit_orders, layout::THING_VTABLE_RVA, object_details, observation as steam,
};
use crate::memory::{checked_address, read_value};
use std::io;

pub(super) const TICK_SLOT: usize = 0x7f2cfc;
pub(super) const TICK_SLOT_OFFSET: usize = 0x34;
pub(super) const TICK_FUNCTION: usize = 0x139b20;
pub(super) const MOVE_FUNCTION: usize = 0x32e320;
pub(super) const STANCE_FUNCTION: usize = 0x3a25b0;
pub(super) const POWER_LOOKUP: usize = 0x477dd0;
pub(super) const FIND_UNIT_POWER: usize = 0x31c180;
pub(super) const POWER_READY_SLOT: usize = 0x0c;
pub(super) const POWER_REGISTRY: usize = 0x8b62e8;
pub(super) const POWER_MANAGER: usize = 0x8b624c;
pub(super) const CAN_POWER_FUNCTION: usize = 0x4766e0;
pub(super) const CAN_POWER_OBJECT: usize = 0x4766a0;
pub(super) const CAN_POWER_LOCATION: usize = 0x476600;
pub(super) const CAN_POWER_ANGLE: usize = 0x476650;
pub(super) const POWER_FUNCTION: usize = 0x355b10;
pub(super) const GET_CONTAIN: usize = 0x33bef0;
pub(super) const UNLOAD_PASSENGERS: usize = 0x38fc50;
pub(super) const CONTAIN_UNLOAD_SLOT: usize = 0x88;
pub(super) const CLOCK_IMPORT: usize = 0x7c71f0;
pub(super) const TEMPLATE_REGISTRY: usize = 0x8ebde8;
pub(super) const TEMPLATE_LOOKUP: usize = 0x422510;
pub(super) const GET_PRODUCER: usize = 0x355eb0;
pub(super) const PRODUCTION_INTERFACE: usize = 0x846a30;
const QUEUE_TYPE: usize = 0x318c40;
pub(super) const QUEUE_TYPE_SLOT: usize = 0xac;
// The local UI uses the same typed message stream for all player orders.
// The stream supplies the local player and owns the command arguments.
const APPEND_MESSAGE: usize = 0x24b300;
const APPEND_OBJECT_ID: usize = 0x23f140;
const APPEND_INTEGER: usize = 0x23f0c0;
const APPEND_POSITION: usize = 0x241ea0;
const APPEND_BOOL: usize = 0x23f100;
const APPEND_FLOAT: usize = 0x23f0e0;
pub(super) const EMPTY_GAME_STRING: usize = 0x8d7e04;
pub(super) const REPAIR_START: usize = 0x3c8040;
pub(super) const REPAIR_STOP: usize = 0x3966d0;
pub(super) const SELL_MANAGER: usize = 0x8e0d6c;
pub(super) const SELL_VTABLE: usize = 0x7f5cc0;
pub(super) const SELL_FUNCTION: usize = 0x18f9c0;
pub(super) const TICK_ENTRY: &[u8] = &[0x83, 0xec, 0x2c, 0x53, 0x55, 0x56, 0x8b, 0x35];
pub(super) const MOVE_ENTRY: &[u8] = &[
    0x56, 0x8b, 0xf1, 0x8b, 0x4e, 0x3c, 0x8b, 0x01, 0x8b, 0x50, 0x38, 0xff, 0xd2,
];
pub(super) const STANCE_ENTRY: &[u8] = &[0x83, 0xec, 0x14, 0x53, 0x8b, 0xd9, 0x8b, 0x43, 0x08];
pub(super) const CAN_POWER_ENTRY: &[u8] = &[0x8b, 0x44, 0x24, 0x08, 0x85, 0xc0, 0x75, 0x05];
pub(super) const POWER_ENTRY: &[u8] = &[0x55, 0x56, 0x8b, 0x74, 0x24, 0x0c, 0x57, 0x56];
pub(super) const GAME_FRAME: usize = 0x50;
pub(super) const MOVE_SLOT: usize = 0x5c;
pub(super) struct Profile {
    pub(super) slot: usize,
    pub(super) original_tick: u32,
    pub(super) move_function: u32,
    pub(super) thing_vtable: u32,
    pub(super) context: u32,
    pub(super) clock: u32,
    pub(super) stance_function: u32,
    pub(super) stance_vtable: u32,
    pub(super) can_power_function: u32,
    pub(super) power_function: u32,
    pub(super) power_lookup: u32,
    pub(super) find_unit_power: u32,
    pub(super) power_registry: u32,
    pub(super) power_manager: u32,
    pub(super) can_power_object: u32,
    pub(super) can_power_location: u32,
    pub(super) can_power_angle: u32,
    pub(super) get_contain: u32,
    pub(super) unload_passengers: u32,
    pub(super) template_registry: u32,
    pub(super) template_lookup: u32,
    pub(super) get_producer: u32,
    pub(super) production_interface: u32,
    pub(super) empty_game_string: u32,
    pub(super) repair_start: u32,
    pub(super) repair_stop: u32,
    pub(super) repair_vtable: u32,
    pub(super) sell_manager: u32,
    pub(super) sell_vtable: u32,
    pub(super) sell_function: u32,
    pub(super) player_messages: u32,
    pub(super) append_message: u32,
    pub(super) append_object_id: u32,
    pub(super) append_integer: u32,
    pub(super) append_position: u32,
    pub(super) append_float: u32,
    pub(super) append_bool: u32,
    pub(super) attack_function: u32,
    pub(super) order_attack: u32,
    pub(super) order_dispatch: u32,
}

impl Profile {
    pub(super) fn read(
        base: usize,
        read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    ) -> io::Result<Self> {
        for (rva, expected) in [
            (TICK_FUNCTION, TICK_ENTRY),
            (QUEUE_TYPE, &[0x8b, 0x41, 0xe0, 0x8b, 0x40, 0x30, 0xc3]),
            (MOVE_FUNCTION, MOVE_ENTRY),
            (STANCE_FUNCTION, STANCE_ENTRY),
            (CAN_POWER_FUNCTION, CAN_POWER_ENTRY),
            (POWER_LOOKUP, &[0x8b, 0x44, 0x24, 0x04, 0x6a, 0x00, 0x50]),
            (FIND_UNIT_POWER, &[0x53, 0x8b, 0x5c, 0x24, 0x08, 0x85, 0xdb]),
            (CAN_POWER_OBJECT, &[0x8b, 0x44, 0x24, 0x0c, 0x85, 0xc0]),
            (CAN_POWER_LOCATION, &[0x8b, 0x44, 0x24, 0x0c, 0x85, 0xc0]),
            (CAN_POWER_ANGLE, &[0x8b, 0x44, 0x24, 0x10, 0x85, 0xc0]),
            (GET_CONTAIN, &[0x8b, 0x81, 0x28, 0x03, 0x00, 0x00]),
            (
                UNLOAD_PASSENGERS,
                &[0x83, 0xec, 0x0c, 0x53, 0x8b, 0x5c, 0x24, 0x14],
            ),
            (POWER_FUNCTION, POWER_ENTRY),
            (TEMPLATE_LOOKUP, &[0x83, 0xec, 0x08, 0x56, 0x8d, 0x71, 0x28]),
            (
                APPEND_MESSAGE,
                &[0x83, 0xec, 0x0c, 0x56, 0x57, 0x6a, 0x74, 0x8b, 0xf1],
            ),
            (
                APPEND_OBJECT_ID,
                &[0xe8, 0x0b, 0xff, 0xff, 0xff, 0x8b, 0x4c, 0x24, 0x04],
            ),
            (
                APPEND_INTEGER,
                &[0xe8, 0x8b, 0xff, 0xff, 0xff, 0x8b, 0x4c, 0x24, 0x04],
            ),
            (
                APPEND_POSITION,
                &[0xe8, 0xab, 0xd1, 0xff, 0xff, 0x8b, 0x4c, 0x24, 0x04],
            ),
            (
                APPEND_BOOL,
                &[0xe8, 0x4b, 0xff, 0xff, 0xff, 0x8a, 0x4c, 0x24, 0x04],
            ),
            (
                APPEND_FLOAT,
                &[0xe8, 0x6b, 0xff, 0xff, 0xff, 0xf3, 0x0f, 0x10],
            ),
            (REPAIR_START, &[0x83, 0xec, 0x3c, 0x56, 0x57, 0x8b, 0xf9]),
            (REPAIR_STOP, &[0x56, 0x8b, 0xf1, 0xf6, 0x46, 0x30, 0x01]),
            (
                SELL_FUNCTION,
                &[0x83, 0xec, 0x28, 0x55, 0x56, 0x8b, 0x74, 0x24, 0x34],
            ),
            (
                GET_PRODUCER,
                &[0x51, 0x56, 0x8b, 0xf1, 0x83, 0xbe, 0x10, 0x03],
            ),
        ] {
            let mut entry = vec![0; expected.len()];
            read(checked_address(base, rva)?, &mut entry)?;
            if entry != expected {
                return Err(io::Error::other("unexpected Steam command entry"));
            }
        }
        if read_value(read, base, PRODUCTION_INTERFACE + QUEUE_TYPE_SLOT)? as usize
            != checked_address(base, QUEUE_TYPE)?
        {
            return Err(io::Error::other("unexpected production queue getter"));
        }
        let clock = read_value(read, base, CLOCK_IMPORT)?;
        if clock == 0 {
            return Err(io::Error::other("Steam clock import is unavailable"));
        }
        Ok(Self {
            slot: checked_address(base, TICK_SLOT)?,
            original_tick: checked_address(base, TICK_FUNCTION)? as u32,
            move_function: checked_address(base, MOVE_FUNCTION)? as u32,
            thing_vtable: checked_address(base, THING_VTABLE_RVA)? as u32,
            context: checked_address(base, steam::PLAYER_CONTEXT)? as u32,
            clock,
            stance_function: checked_address(base, STANCE_FUNCTION)? as u32,
            stance_vtable: checked_address(base, unit_orders::STANCES_VTABLE)? as u32,
            can_power_function: checked_address(base, CAN_POWER_FUNCTION)? as u32,
            power_function: checked_address(base, POWER_FUNCTION)? as u32,
            power_lookup: checked_address(base, POWER_LOOKUP)? as u32,
            find_unit_power: checked_address(base, FIND_UNIT_POWER)? as u32,
            power_registry: checked_address(base, POWER_REGISTRY)? as u32,
            power_manager: checked_address(base, POWER_MANAGER)? as u32,
            can_power_object: checked_address(base, CAN_POWER_OBJECT)? as u32,
            can_power_location: checked_address(base, CAN_POWER_LOCATION)? as u32,
            can_power_angle: checked_address(base, CAN_POWER_ANGLE)? as u32,
            get_contain: checked_address(base, GET_CONTAIN)? as u32,
            unload_passengers: checked_address(base, UNLOAD_PASSENGERS)? as u32,
            template_registry: checked_address(base, TEMPLATE_REGISTRY)? as u32,
            template_lookup: checked_address(base, TEMPLATE_LOOKUP)? as u32,
            get_producer: checked_address(base, GET_PRODUCER)? as u32,
            production_interface: checked_address(base, PRODUCTION_INTERFACE)? as u32,
            empty_game_string: checked_address(base, EMPTY_GAME_STRING)? as u32,
            repair_start: checked_address(base, REPAIR_START)? as u32,
            repair_stop: checked_address(base, REPAIR_STOP)? as u32,
            repair_vtable: checked_address(base, object_details::REPAIR_VTABLE)? as u32,
            sell_manager: checked_address(base, SELL_MANAGER)? as u32,
            sell_vtable: checked_address(base, SELL_VTABLE)? as u32,
            sell_function: checked_address(base, SELL_FUNCTION)? as u32,
            player_messages: checked_address(base, unit_orders::PLAYER_MESSAGES)? as u32,
            append_message: checked_address(base, APPEND_MESSAGE)? as u32,
            append_object_id: checked_address(base, APPEND_OBJECT_ID)? as u32,
            append_integer: checked_address(base, APPEND_INTEGER)? as u32,
            append_position: checked_address(base, APPEND_POSITION)? as u32,
            append_bool: checked_address(base, APPEND_BOOL)? as u32,
            append_float: checked_address(base, APPEND_FLOAT)? as u32,
            attack_function: checked_address(base, unit_orders::ATTACK_FUNCTION)? as u32,
            order_attack: checked_address(base, unit_orders::ORDER_ATTACK)? as u32,
            order_dispatch: checked_address(base, unit_orders::ORDER_DISPATCH)? as u32,
        })
    }
}

#[cfg(test)]
#[test]
#[ignore = "requires RA3_GAME_IMAGE pointing to the Steam TUC 1.12 game file"]
fn verifies_order_profile_against_offline_game_image() {
    use sha2::{Digest, Sha256};
    let bytes = std::fs::read(std::env::var_os("RA3_GAME_IMAGE").unwrap()).unwrap();
    assert_eq!(format!("{:x}", Sha256::digest(&bytes)), steam::SHA256);
    // This build's code and read-only data have identical raw offsets and RVAs.
    let base = 0x400000;
    Profile::read(base, &mut |address, dst| {
        let offset = address - base;
        dst.copy_from_slice(&bytes[offset..offset + dst.len()]);
        Ok(())
    })
    .unwrap();
}
