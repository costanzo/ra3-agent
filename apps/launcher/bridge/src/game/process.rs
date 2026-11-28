use std::{ffi::OsString, io, mem::size_of, os::windows::ffi::OsStringExt, path::PathBuf};

use windows_sys::Win32::{
    Foundation::{CloseHandle, ERROR_NO_MORE_FILES, HANDLE, INVALID_HANDLE_VALUE},
    System::{
        Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
            TH32CS_SNAPPROCESS,
        },
        Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW},
    },
};

pub struct DetectedGame {
    pub image: Option<PathBuf>,
}

struct OwnedHandle(HANDLE);

impl Drop for OwnedHandle {
    fn drop(&mut self) {
        // Only successfully opened handles are wrapped.
        unsafe { CloseHandle(self.0) };
    }
}

pub fn find_game() -> io::Result<Option<DetectedGame>> {
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    let snapshot = OwnedHandle(snapshot);
    let mut entry = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    let mut found = unsafe { Process32FirstW(snapshot.0, &mut entry) };
    while found != 0 {
        let name = String::from_utf16_lossy(
            entry
                .szExeFile
                .split(|value| *value == 0)
                .next()
                .unwrap_or_default(),
        );
        if name.eq_ignore_ascii_case("ra3_1.12.game") {
            return Ok(Some(DetectedGame {
                image: image_path(entry.th32ProcessID),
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

fn image_path(process_id: u32) -> Option<PathBuf> {
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, process_id) };
    if process.is_null() {
        return None;
    }
    let process = OwnedHandle(process);
    let mut path = vec![0u16; 32_768];
    let mut len = path.len() as u32;
    let found = unsafe { QueryFullProcessImageNameW(process.0, 0, path.as_mut_ptr(), &mut len) };
    (found != 0).then(|| PathBuf::from(OsString::from_wide(&path[..len as usize])))
}
