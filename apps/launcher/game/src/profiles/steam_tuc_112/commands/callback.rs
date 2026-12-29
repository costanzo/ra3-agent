use super::super::{
    capabilities as unit_orders,
    layout::{self, OBJECT_ID, OWNER, TEMPLATE, TEMPLATE_HASH},
    object_details, observation as steam, unit_modes,
};
use super::{player_commands::*, profile::*, protocol::*, selection::*};
use crate::{
    memory::{checked_address, matches_bytes, read_value},
    platform::windows::process::{OwnedHandle, read_memory, replace_image_bytes, write_memory},
};
use std::{arch::global_asm, io, mem::offset_of};
use windows_sys::Win32::System::{
    Diagnostics::Debug::FlushInstructionCache,
    Memory::{
        MEM_COMMIT, MEM_RELEASE, MEM_RESERVE, PAGE_EXECUTE_READ, PAGE_READWRITE, VirtualAllocEx,
        VirtualFreeEx, VirtualProtectEx,
    },
};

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
    stance_vtable: u32,
    can_power_function: u32,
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
    repair_vtable: u32,
    sell_manager: u32,
    sell_vtable: u32,
    player_messages: u32,
    append_message: u32,
    append_object_id: u32,
    append_integer: u32,
    append_position: u32,
    append_float: u32,
    attack_function: u32,
    order_dispatch: u32,
    append_bool: u32,
    message: [u32; MESSAGE_WORDS],
    batch_mode: u32,
    batch_count: u32,
    batch_cursor: u32,
    route_steps: [[u32; STEP_WORDS]; ROUTE_LIMIT],
    followers: [u32; MAX_FOLLOWERS],
    selection_group: u32,
    selection_start: u32,
    selection_count: u32,
    selection_ids: [u32; MAX_SELECTED],
}

pub(super) const MESSAGE_OFFSET: usize = offset_of!(Record, message);
const _: () = assert!(size_of::<Record>() <= PAGE);

unsafe extern "C" {
    static ra3_command_tick_start: u8;
    static ra3_command_tick_end: u8;
}

global_asm!(
    include_str!("command_callback.s"),
    start = sym ra3_command_tick_start,
    end = sym ra3_command_tick_end,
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
    stance_vtable = const offset_of!(Record, stance_vtable),
    can_power_function = const offset_of!(Record, can_power_function),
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
    queue_type_slot = const QUEUE_TYPE_SLOT,
    repair_vtable = const offset_of!(Record, repair_vtable),
    sell_manager = const offset_of!(Record, sell_manager),
    sell_vtable = const offset_of!(Record, sell_vtable),
    player_messages = const offset_of!(Record, player_messages),
    append_message = const offset_of!(Record, append_message),
    append_object_id = const offset_of!(Record, append_object_id),
    append_integer = const offset_of!(Record, append_integer),
    append_position = const offset_of!(Record, append_position),
    append_float = const offset_of!(Record, append_float),
    append_bool = const offset_of!(Record, append_bool),
    message = const MESSAGE_OFFSET,
    batch_action = const BATCH,
    group_mode = const GROUP_MODE,
    stance_message = const STANCE_MESSAGE,
    batch_mode = const offset_of!(Record, batch_mode),
    batch_count = const offset_of!(Record, batch_count),
    batch_cursor = const offset_of!(Record, batch_cursor),
    route_steps = const offset_of!(Record, route_steps),
    step_bytes = const STEP_WORDS * 4,
    route_limit = const ROUTE_LIMIT,
    player_order_mode = const PLAYER_ORDER_MODE,
    followers = const offset_of!(Record, followers),
    max_followers = const MAX_FOLLOWERS,
    formation = const FORMATION,
    rally = const RALLY,
    max_args = const MAX_ARGS,
    arg_bytes = const ARG_WORDS * 4,
    arg_object = const ARG_OBJECT,
    arg_position = const ARG_POSITION,
    arg_bool = const ARG_BOOL,
    arg_float = const ARG_FLOAT,
    arg_queue = const ARG_QUEUE,
    arg_int = const ARG_INT,
    select_silent = const SELECT_SILENT,
    player_group = const SELECTED_GROUP,
    ids_start = const IDS_START,
    ids_end = const IDS_END,
    selection_group = const offset_of!(Record, selection_group),
    selection_start = const offset_of!(Record, selection_start),
    selection_count = const offset_of!(Record, selection_count),
    selection_ids = const offset_of!(Record, selection_ids),
    max_selected = const MAX_SELECTED,
    busy = const BUSY,
    ready = const READY,
    running = const RUNNING,
    accepted = const ACCEPTED,
    rejected = const REJECTED,
    expired = const EXPIRED,
    game_mode = const unit_orders::GAME_MODE,
    game_frame = const GAME_FRAME,
    skirmish = const unit_orders::SKIRMISH,
    local_player = const steam::LOCAL_PLAYER,
    thing_list = const layout::THING_LIST,
    max_things = const layout::MAX_THINGS,
    next = const layout::NEXT,
    object_id = const OBJECT_ID,
    object_owner = const OWNER,
    object_template = const TEMPLATE,
    template_hash = const TEMPLATE_HASH,
    ai = const unit_orders::AI,
    ai_state = const unit_orders::AI_STATE_MACHINE,
    select_protocol = const SELECT_PROTOCOL,
    protocol_store = const super::super::players::PLAYER_PROTOCOL_STORE,
    protocol_points = const super::super::players::PROTOCOL_POINTS,
    attack_action = const ATTACK,
    attack_slot = const unit_orders::ATTACK_SLOT,
    attack_function = const offset_of!(Record, attack_function),
    order_dispatch = const offset_of!(Record, order_dispatch),
    order_interface = const unit_orders::ORDER_INTERFACE,
    position = const layout::POSITION,
    body = const layout::BODY,
    shroud = const object_details::SHROUD_RECORD,
    shroud_owner = const object_details::SHROUD_OWNER_INTERFACE,
    shroud_states = const object_details::SHROUD_STATES,
    max_players = const super::super::players::MAX_PLAYERS,
    move_slot = const MOVE_SLOT,
    move_action = const MOVE,
    stance_action = const SET_STANCE,
    mode_action = const SET_MODE,
    power_on_self = const POWER_ON_SELF,
    power_on_location = const POWER_ON_LOCATION,
    power_on_object = const POWER_ON_OBJECT,
    unload_action = const UNLOAD,
    queue_production = const QUEUE_PRODUCTION,
    upgrade_clearance = const UPGRADE_CLEARANCE,
    place_structure = const PLACE_STRUCTURE,
    sell_action = const SELL,
    repair_action = const SET_REPAIR,
    container_id = const layout::CONTAINER_ID,
    garrison_word = const layout::GARRISON_WORD,
    garrison_mask = const layout::GARRISON_MASK,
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
    shrunk_word = const unit_modes::SHRUNK_WORD,
    shrunk_mask = const unit_modes::SHRUNK_MASK,
    no_attack_word = const unit_modes::NO_ATTACK_WORD,
    no_attack_mask = const unit_modes::NO_ATTACK_MASK,
);

impl Profile {
    pub(super) fn record(&self, process: &OwnedHandle) -> io::Result<usize> {
        match self.installed_record(&mut |address, bytes| read_memory(process, address, bytes))? {
            Some(record) => Ok(record),
            None => self.install(process),
        }
    }

    // Only the game's original handler permits a fresh install. An unrecognized
    // handler must remain untouched until the game process exits.
    fn installed_record(
        &self,
        read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    ) -> io::Result<Option<usize>> {
        let callback = read_value(read, self.slot, 0)?;
        if callback == self.original_tick {
            return Ok(None);
        }
        let record = checked_address(callback as usize, PAGE)?;
        let constants = checked_address(record, offset_of!(Record, thing_vtable))?;
        let code = callback_image(callback, record as u32, self.original_tick);
        if !matches_bytes(read, callback as usize, &code)?
            || !matches_bytes(read, constants, &self.constants())?
        {
            return Err(io::Error::other(
                "unknown handler in Steam simulation callback",
            ));
        }
        Ok(Some(record))
    }

    fn constants(&self) -> Vec<u8> {
        let values: [u32; (MESSAGE_OFFSET - offset_of!(Record, thing_vtable)) / 4] = [
            self.thing_vtable,
            self.context,
            self.clock,
            self.move_function,
            self.stance_vtable,
            self.can_power_function,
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
            self.repair_vtable,
            self.sell_manager,
            self.sell_vtable,
            self.player_messages,
            self.append_message,
            self.append_object_id,
            self.append_integer,
            self.append_position,
            self.append_float,
            self.attack_function,
            self.order_dispatch,
            self.append_bool,
        ];
        words(values)
    }

    fn install(&self, process: &OwnedHandle) -> io::Result<usize> {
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
            if u32::from_le_bytes(previous) != self.original_tick {
                return Err(io::Error::other(
                    "Steam simulation callback changed during setup",
                ));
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

fn callback_image(callback: u32, record: u32, original: u32) -> Vec<u8> {
    let start = &raw const ra3_command_tick_start;
    let end = &raw const ra3_command_tick_end;
    let size = end as usize - start as usize;
    let mut image = unsafe { std::slice::from_raw_parts(start, size) }.to_vec();
    image[3..7].copy_from_slice(&record.to_le_bytes());
    let next = callback.wrapping_add(size as u32);
    image[size - 4..].copy_from_slice(&original.wrapping_sub(next).to_le_bytes());
    image
}

pub(super) fn words(values: impl IntoIterator<Item = u32>) -> Vec<u8> {
    values.into_iter().flat_map(u32::to_le_bytes).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::word;

    #[test]
    fn only_the_original_slot_or_a_complete_current_callback_is_accepted() {
        let profile = Profile {
            original_tick: 0x539b20,
            thing_vtable: 1,
            append_bool: 2,
            ..Profile::default()
        };
        let inspect = |memory: &[u8]| {
            profile.installed_record(&mut |address, dst| {
                let bytes = memory
                    .get(address..address + dst.len())
                    .ok_or(io::ErrorKind::UnexpectedEof)?;
                dst.copy_from_slice(bytes);
                Ok(())
            })
        };
        assert_eq!(inspect(&profile.original_tick.to_le_bytes()).unwrap(), None);

        let entry = PAGE;
        let record = entry + PAGE;
        let code = callback_image(entry as u32, record as u32, profile.original_tick);
        let mut memory = vec![0; record + MESSAGE_OFFSET];
        memory[..4].copy_from_slice(&(entry as u32).to_le_bytes());
        memory[entry..entry + code.len()].copy_from_slice(&code);
        memory[record + offset_of!(Record, thing_vtable)..].copy_from_slice(&profile.constants());
        memory[record] = RUNNING as u8;
        assert_eq!(inspect(&memory).unwrap(), Some(record));

        memory[entry + code.len() - 1] ^= 1;
        assert!(inspect(&memory).is_err());
        memory[entry + code.len() - 1] ^= 1;
        memory[record + MESSAGE_OFFSET - 1] ^= 1;
        assert!(inspect(&memory).is_err());
        assert!(inspect(&memory[..memory.len() - 1]).is_err());
    }

    #[test]
    fn relocates_the_record_and_simulation_return() {
        let entry = 0x3a000000;
        let command = entry + PAGE as u32;
        let original = 0x539b20;
        let code = callback_image(entry, command, original);
        assert!(code.len() < PAGE);
        assert_eq!(offset_of!(Record, thing_vtable), 14 * 4);
        assert_eq!(
            offset_of!(Record, selection_group),
            MESSAGE_OFFSET + 4 * (MESSAGE_WORDS + 3 + MAX_FOLLOWERS + STEP_WORDS * ROUTE_LIMIT)
        );
        assert_eq!(&code[..3], &[0x9c, 0x60, 0xbb]);
        assert_eq!(word(&code, 3), command);
        assert_eq!(code[code.len() - 5], 0xe9);
        assert_eq!(
            (entry + code.len() as u32).wrapping_add(word(&code, code.len() - 4)),
            original
        );
    }
}
