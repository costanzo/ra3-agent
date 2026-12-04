use std::{ffi::OsString, io, mem::size_of, os::windows::ffi::OsStringExt, path::PathBuf};

use windows_sys::Win32::{
    Foundation::{
        CloseHandle, ERROR_ACCESS_DENIED, ERROR_NO_MORE_FILES, FILETIME, HANDLE, HMODULE,
        INVALID_HANDLE_VALUE,
    },
    System::{
        Diagnostics::{
            Debug::{FlushInstructionCache, ReadProcessMemory, WriteProcessMemory},
            ToolHelp::{
                CreateToolhelp32Snapshot, MODULEENTRY32W, Module32FirstW, PROCESSENTRY32W,
                Process32FirstW, Process32NextW, TH32CS_SNAPMODULE, TH32CS_SNAPMODULE32,
                TH32CS_SNAPPROCESS,
            },
        },
        Memory::{PAGE_EXECUTE_READWRITE, VirtualProtectEx},
        ProcessStatus::{K32EnumProcessModulesEx, K32GetModuleBaseNameW, LIST_MODULES_32BIT},
        Threading::{
            GetProcessTimes, OpenProcess, PROCESS_QUERY_INFORMATION,
            PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_VM_OPERATION, PROCESS_VM_READ,
            PROCESS_VM_WRITE, QueryFullProcessImageNameW,
        },
    },
};

use super::{
    build_info,
    build_info::BuildSupport,
    input::{self, Click, InputError, InputFailure},
    sound::{Sound, SoundStatus},
    steam, unit_move,
};

const GAME_IMAGE: &str = "ra3_1.12.game";

#[derive(Clone, PartialEq, Eq)]
pub struct DetectedGame {
    image: Option<PathBuf>,
    created_at: Option<u64>,
    id: u32,
}

#[derive(Clone)]
pub struct GameInspection {
    pub fingerprint: Option<String>,
    pub support: BuildSupport,
    readable_game: Option<DetectedGame>,
}

impl DetectedGame {
    pub fn inspect(&self) -> io::Result<GameInspection> {
        let Some(path) = self.image.as_deref() else {
            return Ok(GameInspection {
                fingerprint: None,
                support: BuildSupport::Unknown,
                readable_game: None,
            });
        };
        let build = build_info::inspect(path, self.created_at.is_some())?;
        Ok(GameInspection {
            fingerprint: Some(build.fingerprint),
            support: build.support,
            readable_game: (build.support == BuildSupport::Supported).then(|| self.clone()),
        })
    }
}

impl GameInspection {
    pub fn observe_match(&self, capture_units: bool) -> io::Result<Option<steam::Observation>> {
        self.readable_game
            .as_ref()
            .map(|game| observe_match(game, capture_units))
            .transpose()
    }

    pub fn sound(&self) -> io::Result<Option<SoundStatus>> {
        let Some(game) = &self.readable_game else {
            return Ok(None);
        };
        let (process, base) = open_game(game, PROCESS_VM_READ)?;
        let read = |address, bytes: &mut [u8]| read_memory(&process, address, bytes);
        Ok(Sound::read(base, &read)?.map(|sound| sound.status))
    }

    pub fn set_background_sound(&self, enabled: bool) -> io::Result<Option<SoundStatus>> {
        let Some(game) = &self.readable_game else {
            return Ok(None);
        };
        let (process, base) = open_game(
            game,
            PROCESS_VM_READ | PROCESS_VM_WRITE | PROCESS_VM_OPERATION,
        )?;
        let read = |address, bytes: &mut [u8]| read_memory(&process, address, bytes);
        let Some(mut sound) = Sound::read(base, &read)? else {
            return Ok(None);
        };
        if sound.status.background_enabled != enabled {
            let (address, opcode) = Sound::patch(enabled, base);
            write_opcode(&process, address, opcode)?;
            let Some(updated) = Sound::read(base, &read)? else {
                return Ok(None);
            };
            sound = updated;
        }
        if let Some((address, gain)) = sound.settled_gain_change() {
            write_memory(&process, address, &gain)?;
            return Ok(Sound::read(base, &read)?.map(|sound| sound.status));
        }
        Ok(Some(sound.status))
    }

    pub fn send_clicks(
        &self,
        expected: &steam::LocalMatch,
        clicks: &[Click],
    ) -> Result<(), InputFailure> {
        let game = self.readable_game.as_ref().ok_or(InputFailure {
            reason: InputError::MatchChanged,
            clicks_sent: 0,
        })?;
        input::send_clicks(game.id, clicks, || {
            matches!(
                observe_match(game, false),
                Ok(steam::Observation::InMatch { player, .. }) if &player == expected
            )
        })
    }

    pub fn order_unit(
        &self,
        expected: &steam::LocalMatch,
        unit_id: u32,
        order: crate::UnitOrder,
        active: impl Fn() -> bool,
    ) -> Result<(), InputFailure> {
        self.dispatch_order(expected, unit_id, unit_move::Order::Unit(order), active)
    }

    pub fn order_production(
        &self,
        expected: &steam::LocalMatch,
        building_id: u32,
        order: crate::ProductionOrder,
        active: impl Fn() -> bool,
    ) -> Result<(), InputFailure> {
        self.dispatch_order(
            expected,
            building_id,
            unit_move::Order::Production(order),
            active,
        )
    }

    fn dispatch_order(
        &self,
        expected: &steam::LocalMatch,
        object_id: u32,
        order: unit_move::Order,
        active: impl Fn() -> bool,
    ) -> Result<(), InputFailure> {
        let game = self.readable_game.as_ref().ok_or(InputFailure {
            reason: InputError::MatchChanged,
            clicks_sent: 0,
        })?;
        let (process, base) = open_game(
            game,
            PROCESS_VM_READ | PROCESS_VM_WRITE | PROCESS_VM_OPERATION,
        )
        .map_err(|_| InputFailure {
            reason: InputError::InputUnavailable,
            clicks_sent: 0,
        })?;
        unit_move::dispatch(
            &process,
            base,
            |address, bytes| read_memory(&process, address, bytes),
            expected,
            object_id,
            order,
            active,
        )
        .map_err(|reason| InputFailure {
            reason,
            clicks_sent: 0,
        })
    }
}

pub(super) struct OwnedHandle(pub(super) HANDLE);

impl Drop for OwnedHandle {
    fn drop(&mut self) {
        // Only successfully opened handles are wrapped.
        unsafe { CloseHandle(self.0) };
    }
}

pub fn find_game() -> io::Result<Option<DetectedGame>> {
    let snapshot = snapshot(TH32CS_SNAPPROCESS, 0)?;
    let mut entry = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    let mut found = unsafe { Process32FirstW(snapshot.0, &mut entry) };
    while found != 0 {
        if image_name(&entry.szExeFile).eq_ignore_ascii_case(GAME_IMAGE) {
            let id = entry.th32ProcessID;
            let process = open_process(id, PROCESS_QUERY_LIMITED_INFORMATION).ok();
            return Ok(Some(DetectedGame {
                image: process.as_ref().and_then(image_path),
                created_at: process.as_ref().and_then(creation_time),
                id,
            }));
        }
        found = unsafe { Process32NextW(snapshot.0, &mut entry) };
    }
    let error = io::Error::last_os_error();
    if error.raw_os_error() == Some(ERROR_NO_MORE_FILES as i32) {
        Ok(None)
    } else {
        Err(error)
    }
}

fn observe_match(game: &DetectedGame, capture_units: bool) -> io::Result<steam::Observation> {
    let (process, image_base) = open_game(game, PROCESS_VM_READ)?;
    steam::observe(
        image_base,
        |address, bytes| read_memory(&process, address, bytes),
        capture_units,
    )
}

fn open_game(game: &DetectedGame, access: u32) -> io::Result<(OwnedHandle, usize)> {
    let process = open_process(game.id, PROCESS_QUERY_LIMITED_INFORMATION | access)?;
    verify_process(game, &process)?;
    match toolhelp_image_base(game.id) {
        Ok(base) => Ok((process, base)),
        Err(error) if error.raw_os_error() == Some(ERROR_ACCESS_DENIED as i32) => {
            let query = open_process(game.id, PROCESS_QUERY_INFORMATION | PROCESS_VM_READ)?;
            verify_process(game, &query)?;
            Ok((process, psapi_image_base(&query)?))
        }
        Err(error) => Err(error),
    }
}

fn verify_process(game: &DetectedGame, process: &OwnedHandle) -> io::Result<()> {
    if game.created_at.is_none()
        || creation_time(process) != game.created_at
        || image_path(process) != game.image
    {
        return Err(io::Error::other("game process changed during detection"));
    }
    Ok(())
}

fn toolhelp_image_base(id: u32) -> io::Result<usize> {
    let snapshot = snapshot(TH32CS_SNAPMODULE | TH32CS_SNAPMODULE32, id)?;
    let mut image = MODULEENTRY32W {
        dwSize: size_of::<MODULEENTRY32W>() as u32,
        ..Default::default()
    };
    if unsafe { Module32FirstW(snapshot.0, &mut image) } == 0 {
        return Err(io::Error::last_os_error());
    }
    if !image_name(&image.szModule).eq_ignore_ascii_case(GAME_IMAGE) || image.modBaseAddr.is_null()
    {
        return Err(io::Error::other("cannot locate the RA3 executable image"));
    }

    Ok(image.modBaseAddr as usize)
}

fn psapi_image_base(process: &OwnedHandle) -> io::Result<usize> {
    // Only the first 32-bit module, the executable, is needed.
    let size = size_of::<HMODULE>() as u32;
    let mut module: HMODULE = std::ptr::null_mut();
    let mut needed = 0;
    let found = unsafe {
        K32EnumProcessModulesEx(
            process.0,
            &mut module,
            size,
            &mut needed,
            LIST_MODULES_32BIT,
        )
    };
    if found == 0 {
        return Err(io::Error::last_os_error());
    }
    if needed < size || module.is_null() {
        return Err(io::Error::other("cannot locate the RA3 executable image"));
    }
    let mut name = [0; 260];
    if unsafe { K32GetModuleBaseNameW(process.0, module, name.as_mut_ptr(), name.len() as u32) }
        == 0
    {
        return Err(io::Error::last_os_error());
    }
    if !image_name(&name).eq_ignore_ascii_case(GAME_IMAGE) {
        return Err(io::Error::other("cannot locate the RA3 executable image"));
    }
    Ok(module as usize)
}

pub(super) fn read_memory(
    process: &OwnedHandle,
    address: usize,
    bytes: &mut [u8],
) -> io::Result<()> {
    let mut count = 0;
    let read = unsafe {
        ReadProcessMemory(
            process.0,
            address as *const _,
            bytes.as_mut_ptr().cast(),
            bytes.len(),
            &mut count,
        )
    };
    if read == 0 {
        return Err(io::Error::last_os_error());
    }
    if count != bytes.len() {
        return Err(io::Error::new(
            io::ErrorKind::UnexpectedEof,
            "partial game read",
        ));
    }
    Ok(())
}

pub(super) fn write_memory(process: &OwnedHandle, address: usize, bytes: &[u8]) -> io::Result<()> {
    let mut count = 0;
    let written = unsafe {
        WriteProcessMemory(
            process.0,
            address as *mut _,
            bytes.as_ptr().cast(),
            bytes.len(),
            &mut count,
        )
    };
    if written == 0 {
        return Err(io::Error::last_os_error());
    }
    if count != bytes.len() {
        return Err(io::Error::new(
            io::ErrorKind::WriteZero,
            "partial game write",
        ));
    }
    Ok(())
}

fn write_opcode(process: &OwnedHandle, address: usize, opcode: u8) -> io::Result<()> {
    replace_image_bytes(process, address, &[opcode])
}

pub(super) fn replace_image_bytes(
    process: &OwnedHandle,
    address: usize,
    bytes: &[u8],
) -> io::Result<()> {
    let mut previous = 0;
    if unsafe {
        VirtualProtectEx(
            process.0,
            address as *const _,
            bytes.len(),
            PAGE_EXECUTE_READWRITE,
            &mut previous,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    let result = write_memory(process, address, bytes).and_then(|()| {
        if unsafe { FlushInstructionCache(process.0, address as *const _, bytes.len()) } == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    });
    let mut unused = 0;
    if unsafe {
        VirtualProtectEx(
            process.0,
            address as *const _,
            bytes.len(),
            previous,
            &mut unused,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    result
}

fn snapshot(flags: u32, id: u32) -> io::Result<OwnedHandle> {
    let handle = unsafe { CreateToolhelp32Snapshot(flags, id) };
    if handle == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    Ok(OwnedHandle(handle))
}

fn open_process(id: u32, access: u32) -> io::Result<OwnedHandle> {
    let handle = unsafe { OpenProcess(access, 0, id) };
    if handle.is_null() {
        return Err(io::Error::last_os_error());
    }
    Ok(OwnedHandle(handle))
}

fn image_name(buffer: &[u16]) -> String {
    String::from_utf16_lossy(buffer.split(|value| *value == 0).next().unwrap_or_default())
}

fn image_path(process: &OwnedHandle) -> Option<PathBuf> {
    let mut path = vec![0u16; 32_768];
    let mut len = path.len() as u32;
    let found = unsafe { QueryFullProcessImageNameW(process.0, 0, path.as_mut_ptr(), &mut len) };
    (found != 0).then(|| PathBuf::from(OsString::from_wide(&path[..len as usize])))
}

fn creation_time(process: &OwnedHandle) -> Option<u64> {
    let mut created = FILETIME::default();
    let mut exited = FILETIME::default();
    let mut kernel = FILETIME::default();
    let mut user = FILETIME::default();
    let found =
        unsafe { GetProcessTimes(process.0, &mut created, &mut exited, &mut kernel, &mut user) };
    (found != 0)
        .then(|| (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime))
}
