use windows_sys::Win32::{
    Foundation::HWND,
    UI::WindowsAndMessaging::{
        EnumWindows, GetWindowThreadProcessId, IsHungAppWindow, IsWindowVisible,
    },
};

pub(super) fn belongs_to(window: HWND, process_id: u32) -> bool {
    let mut owner = 0;
    !window.is_null()
        && unsafe { GetWindowThreadProcessId(window, &mut owner) } != 0
        && owner == process_id
}

// A responsive game can be minimized or in the background. Only a positive
// Windows hang indication on a visible top-level window invalidates a sample.
#[derive(Clone, Copy)]
pub enum WindowHealth {
    NoVisibleWindow,
    Responsive,
    Unresponsive,
    Unknown,
}

pub(crate) fn window_health(process_id: u32) -> WindowHealth {
    struct Probe {
        process_id: u32,
        health: WindowHealth,
    }
    unsafe extern "system" fn inspect(window: HWND, data: isize) -> i32 {
        // EnumWindows calls this synchronously with our stack-local probe.
        let probe = unsafe { &mut *(data as *mut Probe) };
        if belongs_to(window, probe.process_id) && unsafe { IsWindowVisible(window) != 0 } {
            if unsafe { IsHungAppWindow(window) != 0 } {
                probe.health = WindowHealth::Unresponsive;
                return 0;
            }
            probe.health = WindowHealth::Responsive;
        }
        1
    }
    let mut probe = Probe {
        process_id,
        health: WindowHealth::NoVisibleWindow,
    };
    let success = unsafe { EnumWindows(Some(inspect), (&raw mut probe) as isize) } != 0;
    if success || matches!(probe.health, WindowHealth::Unresponsive) {
        probe.health
    } else {
        WindowHealth::Unknown
    }
}
