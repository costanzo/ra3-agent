//! A single windowed RA3 instance, scoped to the desktop's private pipe.
use super::{
    input::belongs_to,
    process::{OwnedHandle, find_game},
};
use crate::BuildSupport;
use std::{io, mem::size_of, ptr};
use windows_sys::Win32::{
    Foundation::{ERROR_ALREADY_EXISTS, GetLastError, HWND, RECT},
    Graphics::{
        Dwm::{DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute},
        Gdi::{GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromWindow},
    },
    System::Threading::CreateMutexW,
    UI::{
        HiDpi::{DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetThreadDpiAwarenessContext},
        WindowsAndMessaging::*,
    },
};

pub struct WindowLayout {
    pub work_area: [i32; 4],
    pub width: i32,
    pub height: i32,
    pub foreground: bool,
}

pub struct DockedGame {
    hwnd: HWND,
    pid: u32,
    original: Option<WINDOWPLACEMENT>,
    // Keep the PID alive and reject a second desktop trying to move this window.
    _process: OwnedHandle,
    _lease: OwnedHandle,
}

fn main_window(pid: u32) -> io::Result<HWND> {
    struct Search {
        pid: u32,
        windows: Vec<HWND>,
    }
    unsafe extern "system" fn visit(hwnd: HWND, data: isize) -> i32 {
        // EnumWindows finishes before the stack-local search is dropped.
        let s = unsafe { &mut *(data as *mut Search) };
        if belongs_to(hwnd, s.pid)
            && unsafe {
                IsWindowVisible(hwnd) != 0
                    && GetWindow(hwnd, GW_OWNER).is_null()
                    && GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW == 0
            }
        {
            let mut client = RECT::default();
            if unsafe { GetClientRect(hwnd, &mut client) } != 0
                && client.right >= 480
                && client.bottom >= 320
            {
                s.windows.push(hwnd);
            }
        }
        1
    }
    let mut search = Search {
        pid,
        windows: Vec::new(),
    };
    if unsafe { EnumWindows(Some(visit), (&raw mut search) as isize) } == 0 {
        return Err(io::Error::last_os_error());
    }
    match search.windows.as_slice() {
        [hwnd] => Ok(*hwnd),
        _ => Err(io::Error::other("no unique game window")),
    }
}

fn frame(hwnd: HWND) -> io::Result<(RECT, RECT)> {
    let mut outer = RECT::default();
    if unsafe { GetWindowRect(hwnd, &mut outer) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut visible = RECT::default();
    // GetWindowRect includes invisible resize borders. Keep those outside the cutout.
    if unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS as u32,
            (&raw mut visible).cast(),
            size_of::<RECT>() as u32,
        )
    } < 0
    {
        visible = outer;
    }
    Ok((outer, visible))
}

fn work_area(hwnd: HWND) -> io::Result<RECT> {
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    let monitor = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
    if unsafe { GetMonitorInfoW(monitor, &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(info.rcWork)
}

impl DockedGame {
    pub fn open(pid: u32) -> io::Result<Self> {
        let game = find_game()?
            .filter(|g| g.pid() == pid)
            .ok_or(io::ErrorKind::NotFound)?;
        if game.inspect()?.support != BuildSupport::Supported {
            return Err(io::ErrorKind::Unsupported.into());
        }
        let process = game.verified_handle()?;
        let name = windows_sys::w!("Local\\RA3AgentGameWindow");
        let mutex = unsafe { CreateMutexW(ptr::null(), 0, name) };
        if mutex.is_null() {
            return Err(io::Error::last_os_error());
        }
        let lease = OwnedHandle(mutex);
        if unsafe { GetLastError() } == ERROR_ALREADY_EXISTS {
            return Err(io::Error::other("dock busy"));
        }
        // The dedicated helper thread only deals in physical screen pixels.
        if unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) }
            .is_null()
        {
            return Err(io::Error::last_os_error());
        }
        let hwnd = main_window(pid)?;
        Ok(Self {
            hwnd,
            pid,
            original: None,
            _process: process,
            _lease: lease,
        })
    }

    fn check(&self) -> io::Result<()> {
        if !belongs_to(self.hwnd, self.pid)
            || unsafe {
                IsHungAppWindow(self.hwnd) != 0
                    || IsWindowVisible(self.hwnd) == 0
                    || IsZoomed(self.hwnd) != 0
                    || GetWindowLongW(self.hwnd, GWL_STYLE) as u32 & WS_CAPTION != WS_CAPTION
            }
        {
            return Err(io::Error::other("not windowed"));
        }
        Ok(())
    }

    pub fn layout(&mut self) -> io::Result<Option<WindowLayout>> {
        self.check()?;
        if unsafe { IsIconic(self.hwnd) } != 0 {
            return Ok(None);
        }
        let (_, r) = frame(self.hwnd)?;
        let work = work_area(self.hwnd)?;
        if self.original.is_some()
            && (r.left.abs_diff(work.left) > 1 || r.top.abs_diff(work.top) > 1)
        {
            // Respect a manual drag instead of chasing the game around the desktop.
            self.original = None;
            return Err(io::Error::other("window moved"));
        }
        Ok(Some(WindowLayout {
            work_area: [
                work.left,
                work.top,
                work.right - work.left,
                work.bottom - work.top,
            ],
            width: r.right - r.left,
            height: r.bottom - r.top,
            foreground: unsafe { GetForegroundWindow() } == self.hwnd,
        }))
    }

    pub fn attach(&mut self) -> io::Result<()> {
        if self.original.is_some() || self.layout()?.is_none() {
            return Err(io::Error::other("not ready"));
        }
        let (outer, r) = frame(self.hwnd)?;
        let work = work_area(self.hwnd)?;
        let mut before = WINDOWPLACEMENT {
            length: size_of::<WINDOWPLACEMENT>() as u32,
            ..Default::default()
        };
        if unsafe { GetWindowPlacement(self.hwnd, &mut before) } == 0 {
            return Err(io::Error::last_os_error());
        }
        if unsafe {
            SetWindowPos(
                self.hwnd,
                HWND_TOP,
                work.left + outer.left - r.left,
                work.top + outer.top - r.top,
                0,
                0,
                SWP_NOACTIVATE | SWP_NOSIZE | SWP_NOOWNERZORDER,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        self.original = Some(before);
        Ok(())
    }

    pub fn raise(&self) -> io::Result<()> {
        self.check()?;
        if self.original.is_some() && unsafe { IsIconic(self.hwnd) } == 0 {
            unsafe {
                SetWindowPos(
                    self.hwnd,
                    HWND_TOP,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOACTIVATE | SWP_NOSIZE | SWP_NOMOVE | SWP_NOOWNERZORDER,
                );
            }
        }
        Ok(())
    }

    pub fn minimize(&self, minimized: bool) -> io::Result<()> {
        self.check()?;
        if self.original.is_some() && (unsafe { IsIconic(self.hwnd) } != 0) != minimized {
            unsafe {
                ShowWindow(
                    self.hwnd,
                    if minimized {
                        SW_SHOWMINNOACTIVE
                    } else {
                        SW_SHOWNOACTIVATE
                    },
                );
            }
        }
        Ok(())
    }
}

impl Drop for DockedGame {
    fn drop(&mut self) {
        if let Some(mut original) = self.original.take()
            && self.check().is_ok()
        {
            original.showCmd = SW_SHOWNOACTIVATE as u32;
            unsafe {
                SetWindowPlacement(self.hwnd, &original);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires an interactive Windows desktop"]
    fn move_minimize_and_restore_own_window() {
        // A fully transparent, non-activating test window. Never discover or touch a game.
        unsafe {
            let old = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
            assert!(!old.is_null());
            let hwnd = CreateWindowExW(
                WS_EX_NOACTIVATE | WS_EX_TRANSPARENT | WS_EX_LAYERED | WS_EX_TOOLWINDOW,
                windows_sys::w!("STATIC"),
                windows_sys::w!("RA3 Agent window test"),
                WS_OVERLAPPEDWINDOW,
                112,
                86,
                720,
                512,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null(),
            );
            assert!(!hwnd.is_null());
            assert_ne!(SetLayeredWindowAttributes(hwnd, 0, 0, LWA_ALPHA), 0);
            ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            let (initial, visible) = frame(hwnd).unwrap();
            {
                let handle = || OwnedHandle(CreateMutexW(ptr::null(), 0, ptr::null()));
                let mut dock = DockedGame {
                    hwnd,
                    pid: std::process::id(),
                    original: None,
                    _process: handle(),
                    _lease: handle(),
                };
                dock.attach().unwrap();
                assert!(dock.attach().is_err());
                let layout = dock.layout().unwrap().unwrap();
                assert_eq!(layout.width, visible.right - visible.left);
                assert_eq!(layout.height, visible.bottom - visible.top);
                let (_, current) = frame(hwnd).unwrap();
                assert_eq!([current.left, current.top], layout.work_area[..2]);
                dock.minimize(true).unwrap();
                assert!(dock.layout().unwrap().is_none());
                dock.minimize(false).unwrap();
                assert!(dock.layout().unwrap().is_some());
            }
            let (restored, _) = frame(hwnd).unwrap();
            assert_eq!((initial.left, initial.top), (restored.left, restored.top));
            assert_ne!(DestroyWindow(hwnd), 0);
            SetThreadDpiAwarenessContext(old);
        }
    }
}
