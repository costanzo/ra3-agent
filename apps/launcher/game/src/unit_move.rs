//! Steam 1.12 skirmish movement on the game's simulation thread.

use std::{
    arch::global_asm,
    io,
    mem::offset_of,
    thread::sleep,
    time::{Duration, Instant},
};

use windows_sys::Win32::System::{
    Diagnostics::Debug::FlushInstructionCache,
    Memory::{
        MEM_COMMIT, MEM_RELEASE, MEM_RESERVE, PAGE_EXECUTE_READ, PAGE_READWRITE, VirtualAllocEx,
        VirtualFreeEx, VirtualProtectEx,
    },
    SystemInformation::GetTickCount,
};

use super::{
    input::InputError,
    process::{OwnedHandle, read_memory, replace_image_bytes, write_memory},
    steam::{self, LocalMatch, Observation, checked_address, observe_once, read_value},
    units::{self, OBJECT_ID, OWNER, THING_BYTES, THING_VTABLE_RVA, word},
};

const TICK_SLOT: usize = 0x7f2cfc;
const TICK_SLOT_OFFSET: usize = 0x34;
const TICK_FUNCTION: usize = 0x139b20;
const MOVE_FUNCTION: usize = 0x32e320;
const CLOCK_IMPORT: usize = 0x7c71f0;
const TICK_ENTRY: &[u8] = &[0x83, 0xec, 0x2c, 0x53, 0x55, 0x56, 0x8b, 0x35];
const MOVE_ENTRY: &[u8] = &[
    0x56, 0x8b, 0xf1, 0x8b, 0x4e, 0x3c, 0x8b, 0x01, 0x8b, 0x50, 0x38, 0xff, 0xd2,
];
const GAME_MODE: usize = 0x148;
const GAME_FRAME: usize = 0x50;
const SKIRMISH: u32 = 2;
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

// The code and record have separate page protections. The addresses in the final
// four fields are fixed when the callback is installed, outside the command payload.
#[repr(C)]
struct Record {
    state: u32,
    expires_at: u32,
    logic: u32,
    owner: u32,
    thing: u32,
    id: u32,
    frame: u32,
    target: [u32; 3],
    thing_vtable: u32,
    context: u32,
    clock: u32,
    move_function: u32,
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
    target = const offset_of!(Record, target),
    thing_vtable = const offset_of!(Record, thing_vtable),
    context = const offset_of!(Record, context),
    clock = const offset_of!(Record, clock),
    move_function = const offset_of!(Record, move_function),
    ready = const READY,
    running = const RUNNING,
    accepted = const ACCEPTED,
    rejected = const REJECTED,
    expired = const EXPIRED,
    game_mode = const GAME_MODE,
    game_frame = const GAME_FRAME,
    skirmish = const SKIRMISH,
    local_player = const steam::LOCAL_PLAYER,
    thing_list = const units::THING_LIST,
    max_things = const units::MAX_THINGS,
    next = const units::NEXT,
    object_id = const OBJECT_ID,
    object_owner = const OWNER,
    ai = const AI,
    ai_state = const AI_STATE_MACHINE,
    move_slot = const MOVE_SLOT,
);

pub(super) fn move_unit(
    process: &OwnedHandle,
    base: usize,
    mut read: impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    expected: &LocalMatch,
    unit_id: u32,
    step: [i32; 2],
    active: impl Fn() -> bool,
) -> Result<(), InputError> {
    let check_match = |read: &mut _| {
        if !active()
            || !matches!(observe_once(base, read), Ok(Observation::InMatch { player, .. }) if &player == expected)
        {
            return Err(InputError::MatchChanged);
        }
        match read_value(read, expected.game_logic, GAME_MODE) {
            Ok(SKIRMISH) => Ok(()),
            Ok(_) => Err(InputError::CommandUnsupportedMatch),
            Err(_) => Err(InputError::InputUnavailable),
        }
    };
    check_match(&mut read)?;
    let mut unit = None;
    units::visit_things(&mut read, base, expected.game_logic, |_, address, thing| {
        if word(thing, OBJECT_ID) == unit_id && word(thing, OWNER) as usize == expected.player {
            unit = Some(address);
        }
        Ok(())
    })
    .map_err(|_| InputError::InputUnavailable)?;
    let address = unit.ok_or(InputError::UnitUnavailable)?;
    let profile = Profile::read(base, &mut read).map_err(|_| InputError::CommandUnavailable)?;
    if read_value(&mut read, expected.game_logic, 0).ok()
        != Some((profile.slot - TICK_SLOT_OFFSET) as u32)
    {
        return Err(InputError::CommandUnavailable);
    }
    let mut thing = [0; THING_BYTES];
    read(address as usize, &mut thing).map_err(|_| InputError::UnitUnavailable)?;
    if word(&thing, 0) != profile.thing_vtable
        || word(&thing, OBJECT_ID) != unit_id
        || word(&thing, OWNER) as usize != expected.player
    {
        return Err(InputError::UnitUnavailable);
    }
    let ai = word(&thing, AI) as usize;
    let vtable = read_value(&mut read, ai, 0).map_err(|_| InputError::CommandRejected)?;
    if read_value(&mut read, vtable as usize, MOVE_SLOT).ok() != Some(profile.move_function) {
        return Err(InputError::CommandRejected);
    }
    let origin = units::position(&thing);
    let [x, y, z] = origin;
    let target = [x + step[0] as f32, y + step[1] as f32, z];
    if !target.into_iter().all(f32::is_finite) || origin == target {
        return Err(InputError::TargetUnavailable);
    }
    check_match(&mut read)?;
    let frame = read_value(&mut read, expected.game_logic, GAME_FRAME)
        .map_err(|_| InputError::CommandUnavailable)?;
    let record = profile
        .record(process)
        .map_err(|_| InputError::CommandUnavailable)?;
    match read_value(&mut read, record, 0).map_err(|_| InputError::CommandUnavailable)? {
        IDLE | ACCEPTED | REJECTED | EXPIRED => {}
        READY | RUNNING => return Err(InputError::InputBusy),
        _ => return Err(InputError::CommandUnavailable),
    }
    check_match(&mut read)?;
    write_memory(
        process,
        record + 4,
        &words([
            unsafe { GetTickCount() }.wrapping_add(EXPIRY_MS),
            expected.game_logic as u32,
            expected.player as u32,
            address,
            unit_id,
            frame,
            target[0].to_bits(),
            target[1].to_bits(),
            target[2].to_bits(),
        ]),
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
}

impl Profile {
    fn read(
        base: usize,
        read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    ) -> io::Result<Self> {
        for (rva, expected) in [(TICK_FUNCTION, TICK_ENTRY), (MOVE_FUNCTION, MOVE_ENTRY)] {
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
        })
    }

    fn record(&self, process: &OwnedHandle) -> io::Result<usize> {
        let read = &mut |address, bytes: &mut [u8]| read_memory(process, address, bytes);
        let callback = read_value(read, self.slot, 0)?;
        if callback == self.original_tick {
            return self.install(process);
        }
        // A Launcher restart can reuse this game's already installed callback.
        let record = checked_address(callback as usize, PAGE)?;
        let expected = callback_image(callback, record as u32, self.original_tick);
        let mut actual = vec![0; expected.len()];
        read(callback as usize, &mut actual)?;
        let mut constants = [0; 16];
        read(record + offset_of!(Record, thing_vtable), &mut constants)?;
        if actual != expected || constants.as_slice() != self.constants() {
            return Err(io::Error::other(
                "unknown handler in Steam simulation callback",
            ));
        }
        Ok(record)
    }

    fn constants(&self) -> Vec<u8> {
        words([
            self.thing_vtable,
            self.context,
            self.clock,
            self.move_function,
        ])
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
