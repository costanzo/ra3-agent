//! Steam 1.12 skirmish orders on the game's simulation thread.

use std::{
    arch::global_asm,
    io,
    mem::offset_of,
    thread::sleep,
    time::{Duration, Instant},
};

use sha2::{Digest, Sha256};
use windows_sys::Win32::System::{
    Diagnostics::Debug::FlushInstructionCache,
    Memory::{
        MEM_COMMIT, MEM_RELEASE, MEM_RESERVE, PAGE_EXECUTE_READ, PAGE_READWRITE, VirtualAllocEx,
        VirtualFreeEx, VirtualProtectEx,
    },
    SystemInformation::GetTickCount,
};

use super::{
    ProductionOrder, UnitOrder,
    allied_abilities::{self, AbilityTarget, Dispatch, TargetKind},
    input::InputError,
    object_details,
    process::{OwnedHandle, read_memory, replace_image_bytes, write_memory},
    production_catalog,
    steam::{self, LocalMatch, Observation, checked_address, observe_once, read_value},
    unit_modes, unit_orders,
    units::{self, OBJECT_ID, OWNER, TEMPLATE, TEMPLATE_HASH, THING_BYTES, THING_VTABLE_RVA, word},
};

const TICK_SLOT: usize = 0x7f2cfc;
const TICK_SLOT_OFFSET: usize = 0x34;
const TICK_FUNCTION: usize = 0x139b20;
const MOVE_FUNCTION: usize = 0x32e320;
const STANCE_FUNCTION: usize = 0x3a25b0;
const POWER_LOOKUP: usize = 0x477dd0;
const FIND_UNIT_POWER: usize = 0x31c180;
const POWER_READY_SLOT: usize = 0x0c;
const POWER_REGISTRY: usize = 0x8b62e8;
const POWER_MANAGER: usize = 0x8b624c;
const CAN_POWER_FUNCTION: usize = 0x4766e0;
const CAN_POWER_OBJECT: usize = 0x4766a0;
const CAN_POWER_LOCATION: usize = 0x476600;
const CAN_POWER_ANGLE: usize = 0x476650;
const POWER_FUNCTION: usize = 0x355b10;
const GET_CONTAIN: usize = 0x33bef0;
const UNLOAD_PASSENGERS: usize = 0x38fc50;
const CONTAIN_UNLOAD_SLOT: usize = 0x88;
const CLOCK_IMPORT: usize = 0x7c71f0;
const TEMPLATE_REGISTRY: usize = 0x8ebde8;
const TEMPLATE_LOOKUP: usize = 0x422510;
const GET_PRODUCER: usize = 0x355eb0;
const PRODUCTION_INTERFACE: usize = 0x846a30;
const EMPTY_GAME_STRING: usize = 0x8d7e04;
const REPAIR_START: usize = 0x3c8040;
const REPAIR_STOP: usize = 0x3966d0;
const SELL_MANAGER: usize = 0x8e0d6c;
const SELL_VTABLE: usize = 0x7f5cc0;
const SELL_FUNCTION: usize = 0x18f9c0;
const TICK_ENTRY: &[u8] = &[0x83, 0xec, 0x2c, 0x53, 0x55, 0x56, 0x8b, 0x35];
const MOVE_ENTRY: &[u8] = &[
    0x56, 0x8b, 0xf1, 0x8b, 0x4e, 0x3c, 0x8b, 0x01, 0x8b, 0x50, 0x38, 0xff, 0xd2,
];
const STANCE_ENTRY: &[u8] = &[0x83, 0xec, 0x14, 0x53, 0x8b, 0xd9, 0x8b, 0x43, 0x08];
const CAN_POWER_ENTRY: &[u8] = &[0x8b, 0x44, 0x24, 0x08, 0x85, 0xc0, 0x75, 0x05];
const POWER_ENTRY: &[u8] = &[0x55, 0x56, 0x8b, 0x74, 0x24, 0x0c, 0x57, 0x56];
const GAME_FRAME: usize = 0x50;
const AI: usize = 0x374;
const AI_STATE_MACHINE: usize = 0x3c;
const MOVE_SLOT: usize = 0x5c;
const PAGE: usize = 4096;
const IDLE: u32 = 0;
const READY: u32 = 1;
const RUNNING: u32 = 2;
const ACCEPTED: u32 = 3;
const REJECTED: u32 = 4;
const EXPIRED: u32 = 5;
const EXPIRY_MS: u32 = 1250;
const MOVE: u32 = 0;
const SET_STANCE: u32 = 1;
const SET_MODE: u32 = 2;
const POWER_ON_SELF: u32 = 3;
const POWER_ON_LOCATION: u32 = 4;
const POWER_ON_OBJECT: u32 = 5;
const UNLOAD: u32 = 6;
const QUEUE_PRODUCTION: u32 = 7;
const PLACE_STRUCTURE: u32 = 8;
const SELL: u32 = 9;
const SET_REPAIR: u32 = 10;
// Previous Steam callback used a fixed single-unit argument. The fingerprint
// covers that entire callback with the two process-specific addresses zeroed.
const SINGLE_QUEUE_CALLBACK_SIZE: usize = 1224;
const SINGLE_QUEUE_CALLBACK_SHA256: [u8; 32] = [
    0x05, 0x8f, 0xd2, 0xdd, 0xa0, 0xcc, 0xcd, 0xa9, 0xd4, 0x82, 0x3b, 0xa2, 0xee, 0x73, 0x4f, 0xd7,
    0x1b, 0xc1, 0x9e, 0x9a, 0xcd, 0x82, 0x94, 0x47, 0x11, 0xd6, 0x7f, 0x44, 0xe2, 0x67, 0x39, 0xf2,
];
const BATCH_QUEUE_CALLBACK_SIZE: usize = 1229;
const BATCH_QUEUE_CALLBACK_SHA256: [u8; 32] = [
    0xe8, 0xf4, 0xb5, 0x88, 0xd1, 0x67, 0x67, 0x85, 0xc5, 0x5a, 0xc6, 0x98, 0xaa, 0x94, 0x9d, 0x96,
    0x0e, 0xa8, 0x34, 0x00, 0x5f, 0x6c, 0x94, 0xb6, 0xcc, 0x59, 0xc4, 0x3e, 0xf5, 0x0e, 0x4a, 0x4e,
];

pub(super) enum Order {
    Unit(UnitOrder),
    Production(ProductionOrder),
}

// The code and record have separate page protections. Addresses after the
// payload are fixed when the callback is installed.
#[repr(C)]
struct Record {
    state: u32,
    expires_at: u32,
    logic: u32,
    owner: u32,
    thing: u32,
    id: u32,
    frame: u32,
    action: u32,
    args: [u32; 6],
    thing_vtable: u32,
    context: u32,
    clock: u32,
    move_function: u32,
    stance_function: u32,
    stance_vtable: u32,
    can_power_function: u32,
    power_function: u32,
    power_lookup: u32,
    find_unit_power: u32,
    power_registry: u32,
    power_manager: u32,
    can_power_object: u32,
    can_power_location: u32,
    can_power_angle: u32,
    get_contain: u32,
    unload_passengers: u32,
    template_registry: u32,
    template_lookup: u32,
    get_producer: u32,
    production_interface: u32,
    empty_game_string: u32,
    repair_start: u32,
    repair_stop: u32,
    repair_vtable: u32,
    sell_manager: u32,
    sell_vtable: u32,
    sell_function: u32,
}

unsafe extern "C" {
    static ra3_move_tick_start: u8;
    static ra3_move_tick_end: u8;
}

global_asm!(
    include_str!("steam_move_tick.s"),
    start = sym ra3_move_tick_start,
    end = sym ra3_move_tick_end,
    state = const offset_of!(Record, state),
    expiry = const offset_of!(Record, expires_at),
    logic = const offset_of!(Record, logic),
    owner = const offset_of!(Record, owner),
    thing = const offset_of!(Record, thing),
    id = const offset_of!(Record, id),
    frame = const offset_of!(Record, frame),
    action = const offset_of!(Record, action),
    args = const offset_of!(Record, args),
    thing_vtable = const offset_of!(Record, thing_vtable),
    context = const offset_of!(Record, context),
    clock = const offset_of!(Record, clock),
    move_function = const offset_of!(Record, move_function),
    stance_function = const offset_of!(Record, stance_function),
    stance_vtable = const offset_of!(Record, stance_vtable),
    can_power_function = const offset_of!(Record, can_power_function),
    power_function = const offset_of!(Record, power_function),
    power_lookup = const offset_of!(Record, power_lookup),
    find_unit_power = const offset_of!(Record, find_unit_power),
    power_ready_slot = const POWER_READY_SLOT,
    power_registry = const offset_of!(Record, power_registry),
    power_manager = const offset_of!(Record, power_manager),
    can_power_object = const offset_of!(Record, can_power_object),
    can_power_location = const offset_of!(Record, can_power_location),
    can_power_angle = const offset_of!(Record, can_power_angle),
    get_contain = const offset_of!(Record, get_contain),
    unload_passengers = const offset_of!(Record, unload_passengers),
    template_registry = const offset_of!(Record, template_registry),
    template_lookup = const offset_of!(Record, template_lookup),
    get_producer = const offset_of!(Record, get_producer),
    production_interface = const offset_of!(Record, production_interface),
    empty_game_string = const offset_of!(Record, empty_game_string),
    repair_start = const offset_of!(Record, repair_start),
    repair_stop = const offset_of!(Record, repair_stop),
    repair_vtable = const offset_of!(Record, repair_vtable),
    sell_manager = const offset_of!(Record, sell_manager),
    sell_vtable = const offset_of!(Record, sell_vtable),
    sell_function = const offset_of!(Record, sell_function),
    ready = const READY,
    running = const RUNNING,
    accepted = const ACCEPTED,
    rejected = const REJECTED,
    expired = const EXPIRED,
    game_mode = const unit_orders::GAME_MODE,
    game_frame = const GAME_FRAME,
    skirmish = const unit_orders::SKIRMISH,
    local_player = const steam::LOCAL_PLAYER,
    thing_list = const units::THING_LIST,
    max_things = const units::MAX_THINGS,
    next = const units::NEXT,
    object_id = const OBJECT_ID,
    object_owner = const OWNER,
    object_template = const TEMPLATE,
    template_hash = const TEMPLATE_HASH,
    ai = const AI,
    ai_state = const AI_STATE_MACHINE,
    move_slot = const MOVE_SLOT,
    move_action = const MOVE,
    stance_action = const SET_STANCE,
    mode_action = const SET_MODE,
    power_on_self = const POWER_ON_SELF,
    power_on_location = const POWER_ON_LOCATION,
    power_on_object = const POWER_ON_OBJECT,
    unload_action = const UNLOAD,
    queue_production = const QUEUE_PRODUCTION,
    place_structure = const PLACE_STRUCTURE,
    sell_action = const SELL,
    repair_action = const SET_REPAIR,
    container_id = const units::CONTAINER_ID,
    garrison_word = const units::GARRISON_WORD,
    garrison_mask = const units::GARRISON_MASK,
    repair_module = const object_details::REPAIR_MODULE,
    repair_flags = const object_details::REPAIR_FLAGS,
    structure_kind = const object_details::STRUCTURE_KIND,
    structure_mask = const object_details::STRUCTURE_MASK,
    unsaleable_kind = const object_details::UNSALEABLE_KIND,
    unsaleable_mask = const object_details::UNSALEABLE_MASK,
    building_status = const object_details::BUILDING_STATUS,
    inactive_building_mask = const object_details::INACTIVE_BUILDING_MASK,
    cannot_be_sold = const object_details::CANNOT_BE_SOLD,
    building_flags = const object_details::BUILDING_FLAGS,
    unavailable_building_mask = const object_details::UNAVAILABLE_BUILDING_MASK,
    contain_unload_slot = const CONTAIN_UNLOAD_SLOT,
    contain_owner = const 0x1c,
    occupied_word = const unit_modes::OCCUPIED_STATUS_WORD,
    occupied_mask = const unit_modes::OCCUPIED_STATUS_MASK,
    stances = const unit_orders::STANCES,
    stance_value = const unit_orders::STANCE_VALUE,
    module_object = const unit_orders::MODULE_OBJECT,
    power_data = const unit_orders::POWER_DATA,
    power_type = const unit_orders::POWER_TYPE,
    asset_name = const unit_orders::ASSET_NAME,
    asset_hash = const unit_orders::ASSET_HASH,
    toggle_status_word = const unit_modes::TOGGLE_STATUS_WORD,
    toggle_status_mask = const unit_modes::TOGGLE_STATUS_MASK,
);

pub(super) fn dispatch(
    process: &OwnedHandle,
    base: usize,
    mut read: impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    expected: &LocalMatch,
    object_id: u32,
    order: Order,
    active: impl Fn() -> bool,
) -> Result<(), InputError> {
    let check_match = |read: &mut _| {
        if !active()
            || !matches!(observe_once(base, read), Ok(Observation::InMatch { player, .. }) if &player == expected)
        {
            return Err(InputError::MatchChanged);
        }
        match read_value(read, expected.game_logic, unit_orders::GAME_MODE) {
            Ok(unit_orders::SKIRMISH) => Ok(()),
            Ok(_) => Err(InputError::CommandUnsupportedMatch),
            Err(_) => Err(InputError::InputUnavailable),
        }
    };
    check_match(&mut read)?;
    let mut object = None;
    units::visit_things(&mut read, base, expected.game_logic, |_, address, thing| {
        if word(thing, OBJECT_ID) == object_id && word(thing, OWNER) as usize == expected.player {
            object = Some(address);
        }
        Ok(())
    })
    .map_err(|_| InputError::InputUnavailable)?;
    let address = object.ok_or(InputError::UnitUnavailable)?;
    let profile = Profile::read(base, &mut read).map_err(|_| InputError::CommandUnavailable)?;
    if read_value(&mut read, expected.game_logic, 0).ok()
        != Some((profile.slot - TICK_SLOT_OFFSET) as u32)
    {
        return Err(InputError::CommandUnavailable);
    }
    let mut thing = [0; THING_BYTES];
    read(address as usize, &mut thing).map_err(|_| InputError::UnitUnavailable)?;
    if word(&thing, 0) != profile.thing_vtable
        || word(&thing, OBJECT_ID) != object_id
        || word(&thing, OWNER) as usize != expected.player
    {
        return Err(InputError::UnitUnavailable);
    }
    if matches!(&order, Order::Unit(_)) && units::containment(&thing).is_some() {
        return Err(InputError::CommandRejected);
    }
    let (action, args) = match order {
        Order::Unit(UnitOrder::Move(step)) => {
            let ai = word(&thing, AI) as usize;
            let vtable = read_value(&mut read, ai, 0).map_err(|_| InputError::CommandRejected)?;
            if read_value(&mut read, vtable as usize, MOVE_SLOT).ok() != Some(profile.move_function)
            {
                return Err(InputError::CommandRejected);
            }
            let origin = units::position(&thing);
            let [x, y, z] = origin;
            let target = [x + step[0] as f32, y + step[1] as f32, z];
            if !target.into_iter().all(f32::is_finite) || origin == target {
                return Err(InputError::TargetUnavailable);
            }
            let [x, y, z] = target.map(f32::to_bits);
            (MOVE, [x, y, z, 0, 0, 0])
        }
        Order::Unit(UnitOrder::SetStance(stance)) => {
            unit_orders::read_stance(&mut read, base, address, &thing)
                .ok_or(InputError::CommandRejected)?;
            (SET_STANCE, [stance as u32, 0, 0, 0, 0, 0])
        }
        Order::Unit(UnitOrder::SetMode { alternate }) => {
            let hash = read_value(
                &mut read,
                word(&thing, TEMPLATE) as usize,
                TEMPLATE_HASH as usize,
            )
            .map_err(|_| InputError::UnitUnavailable)?;
            let mode = unit_modes::toggle_mode(hash).ok_or(InputError::CommandRejected)?;
            unit_orders::find_toggle(&mut read, base, address, &thing, mode)
                .ok_or(InputError::CommandRejected)?;
            (
                SET_MODE,
                [
                    mode.power_hash,
                    unit_orders::POWER_NO_TARGET,
                    0,
                    0,
                    0,
                    u32::from(alternate),
                ],
            )
        }
        Order::Unit(UnitOrder::UseAbility { id, target }) => {
            let hash = read_value(
                &mut read,
                word(&thing, TEMPLATE) as usize,
                TEMPLATE_HASH as usize,
            )
            .map_err(|_| InputError::UnitUnavailable)?;
            let ability = allied_abilities::for_unit(hash)
                .iter()
                .find(|ability| ability.id == id)
                .ok_or(InputError::CommandRejected)?;
            let (hash, target_type) = match ability.dispatch {
                Dispatch::Power { hash, target_type } => (hash, target_type),
                Dispatch::Unload if target == AbilityTarget::None => (0, 0),
                Dispatch::Unload => return Err(InputError::TargetUnavailable),
            };
            match (ability.target, target) {
                (TargetKind::None, AbilityTarget::None) if hash == 0 => (UNLOAD, [0; 6]),
                (TargetKind::None, AbilityTarget::None) => {
                    (POWER_ON_SELF, [hash, target_type, 0, 0, 0, 0])
                }
                (TargetKind::Position, AbilityTarget::Position(position))
                    if position
                        .iter()
                        .all(|axis| axis.is_finite() && axis.abs() <= 65_536.0) =>
                {
                    let [x, y, z] = position.map(f32::to_bits);
                    let angle = word(&thing, 0x44);
                    if !f32::from_bits(angle).is_finite() {
                        return Err(InputError::TargetUnavailable);
                    }
                    (POWER_ON_LOCATION, [hash, target_type, x, y, z, angle])
                }
                (
                    TargetKind::EnemyVehicle | TargetKind::Infantry,
                    AbilityTarget::Unit(target_id),
                ) if target_id != 0 && target_id != u32::MAX && target_id != object_id => {
                    (POWER_ON_OBJECT, [hash, target_type, target_id, 0, 0, 0])
                }
                _ => return Err(InputError::TargetUnavailable),
            }
        }
        Order::Production(ProductionOrder::Sell | ProductionOrder::Repair { .. }) => {
            let control = object_details::building_control(&mut read, base, address, &thing)
                .ok_or(InputError::CommandRejected)?;
            match order {
                Order::Production(ProductionOrder::Sell) if control.can_sell => (SELL, [0; 6]),
                Order::Production(ProductionOrder::Repair { enabled })
                    if control.repairing.is_some() =>
                {
                    (SET_REPAIR, [u32::from(enabled), 0, 0, 0, 0, 0])
                }
                _ => return Err(InputError::CommandRejected),
            }
        }
        Order::Production(order) => {
            let producer_hash = read_value(
                &mut read,
                word(&thing, TEMPLATE) as usize,
                TEMPLATE_HASH as usize,
            )
            .map_err(|_| InputError::UnitUnavailable)?;
            let hash = match order {
                ProductionOrder::Queue { template_hash, .. }
                | ProductionOrder::Place { template_hash, .. } => template_hash,
                _ => unreachable!("building maintenance has its own command path"),
            };
            let option = production_catalog::options(producer_hash)
                .iter()
                .find(|option| option.template_hash == hash)
                .ok_or(InputError::CommandRejected)?;
            match order {
                ProductionOrder::Queue { batch, .. } if !batch || !option.structure => (
                    QUEUE_PRODUCTION,
                    [hash, producer_hash, u32::from(batch), 0, 0, 0],
                ),
                ProductionOrder::Queue { .. } => return Err(InputError::CommandRejected),
                ProductionOrder::Place { position, .. }
                    if option.structure
                        && position
                            .iter()
                            .all(|axis| axis.is_finite() && axis.abs() <= 65_536.0) =>
                {
                    let angle = word(&thing, 0x44);
                    if !f32::from_bits(angle).is_finite() {
                        return Err(InputError::TargetUnavailable);
                    }
                    let [x, y, z] = position.map(f32::to_bits);
                    (PLACE_STRUCTURE, [hash, producer_hash, x, y, z, angle])
                }
                ProductionOrder::Place { .. } => return Err(InputError::TargetUnavailable),
                _ => unreachable!("building maintenance has its own command path"),
            }
        }
    };
    check_match(&mut read)?;
    let frame = read_value(&mut read, expected.game_logic, GAME_FRAME)
        .map_err(|_| InputError::CommandUnavailable)?;
    let record = profile.record(process).map_err(|error| {
        if error.kind() == io::ErrorKind::WouldBlock {
            InputError::InputBusy
        } else {
            InputError::CommandUnavailable
        }
    })?;
    match read_value(&mut read, record, 0).map_err(|_| InputError::CommandUnavailable)? {
        IDLE | ACCEPTED | REJECTED | EXPIRED => {}
        READY | RUNNING => return Err(InputError::InputBusy),
        _ => return Err(InputError::CommandUnavailable),
    }
    check_match(&mut read)?;
    write_memory(
        process,
        record + 4,
        &words(
            [
                unsafe { GetTickCount() }.wrapping_add(EXPIRY_MS),
                expected.game_logic as u32,
                expected.player as u32,
                address,
                object_id,
                frame,
                action,
            ]
            .into_iter()
            .chain(args),
        ),
    )
    .map_err(|_| InputError::CommandUnavailable)?;
    write_memory(process, record, &READY.to_le_bytes())
        .map_err(|_| InputError::CommandUnconfirmed)?;

    let started = Instant::now();
    while active() && started.elapsed() < Duration::from_millis(u64::from(EXPIRY_MS) + 250) {
        match read_value(&mut read, record, 0) {
            Ok(ACCEPTED) => return Ok(()),
            Ok(REJECTED) => return Err(InputError::CommandRejected),
            Ok(READY | RUNNING) => sleep(Duration::from_millis(10)),
            _ => break,
        }
    }
    Err(InputError::CommandUnconfirmed)
}

struct Profile {
    slot: usize,
    original_tick: u32,
    move_function: u32,
    thing_vtable: u32,
    context: u32,
    clock: u32,
    stance_function: u32,
    stance_vtable: u32,
    can_power_function: u32,
    power_function: u32,
    power_lookup: u32,
    find_unit_power: u32,
    power_registry: u32,
    power_manager: u32,
    can_power_object: u32,
    can_power_location: u32,
    can_power_angle: u32,
    get_contain: u32,
    unload_passengers: u32,
    template_registry: u32,
    template_lookup: u32,
    get_producer: u32,
    production_interface: u32,
    empty_game_string: u32,
    repair_start: u32,
    repair_stop: u32,
    repair_vtable: u32,
    sell_manager: u32,
    sell_vtable: u32,
    sell_function: u32,
}

impl Profile {
    fn read(
        base: usize,
        read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    ) -> io::Result<Self> {
        for (rva, expected) in [
            (TICK_FUNCTION, TICK_ENTRY),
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
        })
    }

    fn record(&self, process: &OwnedHandle) -> io::Result<usize> {
        let read = &mut |address, bytes: &mut [u8]| read_memory(process, address, bytes);
        let callback = read_value(read, self.slot, 0)?;
        if callback == self.original_tick {
            return self.install(process, callback);
        }
        // A Launcher restart can reuse this game's already installed callback.
        let record = checked_address(callback as usize, PAGE)?;
        let expected = callback_image(callback, record as u32, self.original_tick);
        let mut actual = vec![0; expected.len().max(BATCH_QUEUE_CALLBACK_SIZE)];
        read(callback as usize, &mut actual)?;
        let expected_constants = self.constants();
        let mut constants = vec![0; expected_constants.len()];
        read(record + offset_of!(Record, thing_vtable), &mut constants)?;
        if constants == expected_constants && actual.starts_with(&expected) {
            return Ok(record);
        }
        let previous_constants_size =
            offset_of!(Record, repair_start) - offset_of!(Record, thing_vtable);
        if constants[..previous_constants_size] == expected_constants[..previous_constants_size]
            && [
                (SINGLE_QUEUE_CALLBACK_SIZE, SINGLE_QUEUE_CALLBACK_SHA256),
                (BATCH_QUEUE_CALLBACK_SIZE, BATCH_QUEUE_CALLBACK_SHA256),
            ]
            .iter()
            .any(|(size, hash)| {
                is_previous_callback(
                    &actual[..*size],
                    callback,
                    record as u32,
                    self.original_tick,
                    hash,
                )
            })
        {
            return self.install(process, callback);
        }
        Err(io::Error::other(
            "unknown handler in Steam simulation callback",
        ))
    }

    fn constants(&self) -> Vec<u8> {
        words([
            self.thing_vtable,
            self.context,
            self.clock,
            self.move_function,
            self.stance_function,
            self.stance_vtable,
            self.can_power_function,
            self.power_function,
            self.power_lookup,
            self.find_unit_power,
            self.power_registry,
            self.power_manager,
            self.can_power_object,
            self.can_power_location,
            self.can_power_angle,
            self.get_contain,
            self.unload_passengers,
            self.template_registry,
            self.template_lookup,
            self.get_producer,
            self.production_interface,
            self.empty_game_string,
            self.repair_start,
            self.repair_stop,
            self.repair_vtable,
            self.sell_manager,
            self.sell_vtable,
            self.sell_function,
        ])
    }

    fn install(&self, process: &OwnedHandle, previous_callback: u32) -> io::Result<usize> {
        let pages = unsafe {
            VirtualAllocEx(
                process.0,
                std::ptr::null(),
                PAGE * 2,
                MEM_COMMIT | MEM_RESERVE,
                PAGE_READWRITE,
            )
        };
        if pages.is_null() {
            return Err(io::Error::last_os_error());
        }
        let callback = pages as usize;
        let setup = || {
            let record = checked_address(callback, PAGE)?;
            let code = callback_image(callback as u32, record as u32, self.original_tick);
            write_memory(process, callback, &code)?;
            write_memory(
                process,
                record + offset_of!(Record, thing_vtable),
                &self.constants(),
            )?;
            let mut protection = 0;
            if unsafe {
                VirtualProtectEx(process.0, pages, PAGE, PAGE_EXECUTE_READ, &mut protection)
            } == 0
                || unsafe { FlushInstructionCache(process.0, pages, code.len()) } == 0
            {
                return Err(io::Error::last_os_error());
            }
            let mut previous = [0; 4];
            read_memory(process, self.slot, &mut previous)?;
            if u32::from_le_bytes(previous) != previous_callback {
                return Err(io::Error::other(
                    "Steam simulation callback changed during setup",
                ));
            }
            if previous_callback != self.original_tick {
                let previous_record = checked_address(previous_callback as usize, PAGE)?;
                match read_value(
                    &mut |address, bytes| read_memory(process, address, bytes),
                    previous_record,
                    0,
                )? {
                    IDLE | ACCEPTED | REJECTED | EXPIRED => {}
                    READY | RUNNING => return Err(io::ErrorKind::WouldBlock.into()),
                    _ => return Err(io::Error::other("unexpected Steam command state")),
                }
            }
            Ok(record)
        };
        let record = match setup() {
            Ok(record) => record,
            Err(error) => {
                unsafe { VirtualFreeEx(process.0, pages, 0, MEM_RELEASE) };
                return Err(error);
            }
        };
        // The game's thread may already hold this function pointer after publication.
        // Keep the pages valid until this game process exits.
        replace_image_bytes(process, self.slot, &(callback as u32).to_le_bytes())?;
        Ok(record)
    }
}

fn is_previous_callback(
    code: &[u8],
    callback: u32,
    record: u32,
    original: u32,
    expected: &[u8; 32],
) -> bool {
    let tail = code.len() - 4;
    let return_offset = original.wrapping_sub(callback.wrapping_add(code.len() as u32));
    if code[3..7] != record.to_le_bytes() || code[tail..] != return_offset.to_le_bytes() {
        return false;
    }
    let mut hash = Sha256::new();
    hash.update(&code[..3]);
    hash.update([0; 4]);
    hash.update(&code[7..tail]);
    hash.update([0; 4]);
    hash.finalize()[..] == expected[..]
}

fn callback_image(callback: u32, record: u32, original: u32) -> Vec<u8> {
    let start = &raw const ra3_move_tick_start;
    let end = &raw const ra3_move_tick_end;
    let size = end as usize - start as usize;
    let mut image = unsafe { std::slice::from_raw_parts(start, size) }.to_vec();
    image[3..7].copy_from_slice(&record.to_le_bytes());
    let next = callback.wrapping_add(size as u32);
    image[size - 4..].copy_from_slice(&original.wrapping_sub(next).to_le_bytes());
    image
}

fn words(values: impl IntoIterator<Item = u32>) -> Vec<u8> {
    values.into_iter().flat_map(u32::to_le_bytes).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relocates_the_record_and_simulation_return() {
        let entry = 0x3a000000;
        let command = entry + PAGE as u32;
        let original = 0x539b20;
        let code = callback_image(entry, command, original);
        assert!(code.len() < PAGE);
        assert_eq!(&code[..3], &[0x9c, 0x60, 0xbb]);
        assert_eq!(word(&code, 3), command);
        assert_eq!(code[code.len() - 5], 0xe9);
        assert_eq!(
            (entry + code.len() as u32).wrapping_add(word(&code, code.len() - 4)),
            original
        );
    }
}
