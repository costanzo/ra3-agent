use std::{
    ffi::OsString,
    io,
    mem::size_of,
    os::windows::ffi::OsStringExt,
    path::PathBuf,
    time::{Duration, Instant},
};

use windows_sys::Win32::{
    Foundation::{
        CloseHandle, ERROR_INVALID_PARAMETER, ERROR_NO_MORE_FILES, FILETIME, HANDLE,
        INVALID_HANDLE_VALUE,
    },
    System::{
        Diagnostics::{
            Debug::ReadProcessMemory,
            ToolHelp::{
                CreateToolhelp32Snapshot, MODULEENTRY32W, Module32FirstW, PROCESSENTRY32W,
                Process32FirstW, Process32NextW, TH32CS_SNAPMODULE, TH32CS_SNAPMODULE32,
                TH32CS_SNAPPROCESS,
            },
        },
        Memory::{
            MEM_COMMIT, MEM_PRIVATE, MEMORY_BASIC_INFORMATION, PAGE_EXECUTE_READ,
            PAGE_EXECUTE_READWRITE, PAGE_EXECUTE_WRITECOPY, PAGE_GUARD, PAGE_READONLY,
            PAGE_READWRITE, PAGE_WRITECOPY, VirtualQueryEx,
        },
        Threading::{
            GetProcessTimes, OpenProcess, PROCESS_QUERY_INFORMATION,
            PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_VM_READ, QueryFullProcessImageNameW,
        },
    },
};

use super::{
    build_info,
    build_info::BuildSupport,
    retail,
    units::{UnitScan, UnitSnapshot},
};

const GAME_IMAGE: &str = "ra3_1.12.game";
const SCAN_CHUNK_BYTES: usize = 64 * 1024;
const SCAN_TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Clone, PartialEq, Eq)]
pub struct DetectedGame {
    image: Option<PathBuf>,
    created_at: Option<u64>,
    id: u32,
}

pub struct GameInspection {
    pub fingerprint: Option<String>,
    pub support: BuildSupport,
    readable_game: Option<DetectedGame>,
    money_vtables: Vec<u32>,
}

impl DetectedGame {
    pub fn inspect(&self) -> io::Result<GameInspection> {
        let Some(path) = self.image.as_deref() else {
            return Ok(GameInspection {
                fingerprint: None,
                support: BuildSupport::Unknown,
                readable_game: None,
                money_vtables: Vec::new(),
            });
        };
        let build = build_info::inspect(path, self.created_at.is_some())?;
        Ok(GameInspection {
            fingerprint: Some(build.fingerprint),
            support: build.support,
            readable_game: (build.support == BuildSupport::Supported).then(|| self.clone()),
            money_vtables: build.money_vtables,
        })
    }
}

impl GameInspection {
    pub fn observe_match(&self, capture_units: bool) -> io::Result<Option<retail::Observation>> {
        self.readable_game
            .as_ref()
            .map(|game| observe_match(game, &self.money_vtables, capture_units))
            .transpose()
    }
}

struct OwnedHandle(HANDLE);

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

fn observe_match(
    game: &DetectedGame,
    money_vtables: &[u32],
    capture_units: bool,
) -> io::Result<retail::Observation> {
    let process = open_process(game.id, PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ)?;
    if game.created_at.is_none()
        || creation_time(&process) != game.created_at
        || image_path(&process) != game.image
    {
        return Err(io::Error::other("game process changed during detection"));
    }

    let snapshot = snapshot(TH32CS_SNAPMODULE | TH32CS_SNAPMODULE32, game.id)?;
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

    let image_base = image.modBaseAddr as usize;
    retail::observe(
        image_base,
        money_vtables,
        |address, bytes| read_memory(&process, address, bytes),
        |owner| capture_units.then(|| scan_units(game, &process, image_base, owner)),
    )
}

fn scan_units(
    game: &DetectedGame,
    process: &OwnedHandle,
    image_base: usize,
    owner: usize,
) -> io::Result<UnitSnapshot> {
    // VirtualQueryEx needs broader query access than the regular match observer.
    let query = open_process(game.id, PROCESS_QUERY_INFORMATION)?;
    if creation_time(&query) != game.created_at {
        return Err(io::Error::other("game process changed during unit scan"));
    }

    let mut scan = UnitScan::new(image_base, owner)?;
    let mut bytes = vec![0; SCAN_CHUNK_BYTES];
    let mut cursor = 0x10000u64;
    let address_limit = u64::from(u32::MAX) + 1;
    let deadline = Instant::now() + SCAN_TIMEOUT;
    while cursor < address_limit {
        let mut region = MEMORY_BASIC_INFORMATION::default();
        let size = unsafe {
            VirtualQueryEx(
                query.0,
                cursor as usize as *const _,
                &mut region,
                size_of::<MEMORY_BASIC_INFORMATION>(),
            )
        };
        if size == 0 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() == Some(ERROR_INVALID_PARAMETER as i32) {
                // The target's maximum application address can be below 4 GiB.
                break;
            }
            return Err(error);
        }
        let end =
            (region.BaseAddress as usize as u64 + region.RegionSize as u64).min(address_limit);
        if end <= cursor {
            return Err(io::Error::other("invalid game memory region"));
        }
        let readable_heap = region.State == MEM_COMMIT
            && region.Type == MEM_PRIVATE
            && region.Protect & PAGE_GUARD == 0
            && matches!(
                region.Protect & 0xff,
                PAGE_READONLY
                    | PAGE_READWRITE
                    | PAGE_WRITECOPY
                    | PAGE_EXECUTE_READ
                    | PAGE_EXECUTE_READWRITE
                    | PAGE_EXECUTE_WRITECOPY
            );
        if readable_heap {
            while cursor < end {
                if Instant::now() >= deadline {
                    return Err(io::Error::new(
                        io::ErrorKind::TimedOut,
                        "game heap scan timed out",
                    ));
                }
                let len = (end - cursor).min(SCAN_CHUNK_BYTES as u64) as usize;
                let chunk = &mut bytes[..len];
                read_memory(process, cursor as usize, chunk)?;
                scan.scan_chunk(cursor as usize, chunk, |address, bytes| {
                    read_memory(process, address, bytes)
                })?;
                cursor += len as u64;
            }
        }
        cursor = end;
    }
    scan.finish()
}

fn read_memory(process: &OwnedHandle, address: usize, bytes: &mut [u8]) -> io::Result<()> {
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
