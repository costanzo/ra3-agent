use std::{
    ffi::OsString,
    io,
    mem::{ManuallyDrop, size_of},
    os::windows::{
        ffi::OsStringExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle as ProcessHandle},
    },
    path::PathBuf,
};

use windows_sys::Win32::{
    Foundation::{
        CloseHandle, ERROR_ACCESS_DENIED, ERROR_NO_MORE_FILES, FILETIME, HANDLE, HMODULE,
        INVALID_HANDLE_VALUE, WAIT_TIMEOUT,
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
        ProcessStatus::{
            K32EnumProcessModulesEx, K32GetModuleBaseNameW, K32GetProcessMemoryInfo,
            LIST_MODULES_32BIT, PROCESS_MEMORY_COUNTERS,
        },
        Threading::{
            GetProcessTimes, OpenProcess, PROCESS_QUERY_INFORMATION,
            PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, PROCESS_VM_READ,
            QueryFullProcessImageNameW, WaitForSingleObject,
        },
    },
};

const GAME_IMAGE: &str = "ra3_1.12.game";

#[derive(Clone, PartialEq, Eq)]
pub struct DetectedGame {
    pub(crate) image: Option<PathBuf>,
    pub(crate) created_at: Option<u64>,
    pub(crate) id: u32,
}

pub struct ProcessMetrics {
    pub cpu_time_ms: Option<u64>,
    pub working_set_bytes: Option<u64>,
}

impl DetectedGame {
    pub(super) fn verified_handle(&self) -> io::Result<OwnedHandle> {
        let process = open_process(self.id, PROCESS_QUERY_LIMITED_INFORMATION)?;
        verify_process(self, &process)?;
        Ok(process)
    }

    pub fn pid(&self) -> u32 {
        self.id
    }

    pub fn metrics(&self) -> io::Result<ProcessMetrics> {
        let process = open_process(self.id, PROCESS_QUERY_LIMITED_INFORMATION)?;
        verify_process(self, &process)?;
        let mut created = FILETIME::default();
        let mut exited = FILETIME::default();
        let mut kernel = FILETIME::default();
        let mut user = FILETIME::default();
        let valid = unsafe {
            GetProcessTimes(process.0, &mut created, &mut exited, &mut kernel, &mut user)
        } != 0;
        let ticks = |value: FILETIME| {
            (u64::from(value.dwHighDateTime) << 32) | u64::from(value.dwLowDateTime)
        };
        let mut memory = PROCESS_MEMORY_COUNTERS {
            cb: size_of::<PROCESS_MEMORY_COUNTERS>() as u32,
            ..Default::default()
        };
        let can_read_memory =
            unsafe { K32GetProcessMemoryInfo(process.0, &mut memory, memory.cb) } != 0;
        Ok(ProcessMetrics {
            cpu_time_ms: valid.then(|| (ticks(kernel) + ticks(user)) / 10_000),
            working_set_bytes: can_read_memory.then_some(memory.WorkingSetSize as u64),
        })
    }
}

pub(crate) struct OwnedHandle(pub(crate) HANDLE);

impl Drop for OwnedHandle {
    fn drop(&mut self) {
        // Only successfully opened handles are wrapped.
        unsafe { CloseHandle(self.0) };
    }
}

/// The main image stays at the same base for the lifetime of this process
/// object. A newly created process (even with the same PID) cannot reuse it.
pub(crate) struct GameReader {
    process: ProcessHandle,
    pub base: usize,
}

impl GameReader {
    pub fn open(game: &DetectedGame) -> io::Result<Self> {
        let (process, base) = open_game(game, PROCESS_VM_READ | PROCESS_SYNCHRONIZE)?;
        Ok(Self::from_process(process, base))
    }

    fn from_process(process: OwnedHandle, base: usize) -> Self {
        // Transfer sole ownership of the verified, read-only process handle
        // to std's thread-safe owner. Never retain a handle with write access.
        let process = unsafe { ProcessHandle::from_raw_handle(ManuallyDrop::new(process).0) };
        Self { process, base }
    }

    pub fn running(&self) -> bool {
        // Exit and wait failures both require rediscovery.
        unsafe { WaitForSingleObject(self.process.as_raw_handle(), 0) == WAIT_TIMEOUT }
    }

    pub fn read(&self, address: usize, bytes: &mut [u8]) -> io::Result<()> {
        read_from(self.process.as_raw_handle(), address, bytes)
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

pub(crate) fn open_game(game: &DetectedGame, access: u32) -> io::Result<(OwnedHandle, usize)> {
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

pub(crate) fn read_memory(
    process: &OwnedHandle,
    address: usize,
    bytes: &mut [u8],
) -> io::Result<()> {
    read_from(process.0, address, bytes)
}

fn read_from(process: HANDLE, address: usize, bytes: &mut [u8]) -> io::Result<()> {
    let mut count = 0;
    let read = unsafe {
        ReadProcessMemory(
            process,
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

pub(crate) fn write_memory(process: &OwnedHandle, address: usize, bytes: &[u8]) -> io::Result<()> {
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

pub(crate) fn write_opcode(process: &OwnedHandle, address: usize, opcode: u8) -> io::Result<()> {
    replace_image_bytes(process, address, &[opcode])
}

pub(crate) fn replace_image_bytes(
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reader_tracks_the_original_process_and_does_not_cache_sample_bytes() {
        let handle =
            open_process(std::process::id(), PROCESS_VM_READ | PROCESS_SYNCHRONIZE).unwrap();
        let reader = GameReader::from_process(handle, 0);
        let mut value: u32;
        for expected in [42, 75] {
            value = expected;
            let mut bytes = [0; 4];
            assert!(reader.running());
            reader
                .read(std::ptr::from_ref(&value) as usize, &mut bytes)
                .unwrap();
            assert_eq!(u32::from_le_bytes(bytes), expected);
        }
    }

    #[test]
    fn signalled_process_handle_requires_rediscovery() {
        use std::{
            os::windows::io::AsHandle,
            process::{Command, Stdio},
        };
        let mut child = Command::new(std::env::current_exe().unwrap())
            .arg("--list")
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let reader = GameReader {
            process: child.as_handle().try_clone_to_owned().unwrap(),
            base: 0,
        };
        assert!(child.wait().unwrap().success());
        assert!(!reader.running());
    }

    #[test]
    fn resource_metrics_use_verified_process_identity() {
        let id = std::process::id();
        let handle = open_process(id, PROCESS_QUERY_LIMITED_INFORMATION).expect("current process");
        let mut game = DetectedGame {
            id,
            image: image_path(&handle),
            created_at: creation_time(&handle),
        };
        let metrics = game.metrics().expect("verified process");
        assert!(metrics.cpu_time_ms.is_some());
        assert!(metrics.working_set_bytes.is_some_and(|bytes| bytes > 0));
        game.created_at = game.created_at.map(|time| time.wrapping_add(1));
        assert!(verify_process(&game, &handle).is_err());
        game.created_at = None;
        assert!(game.metrics().is_err());
    }
}
