use std::{
    mem::size_of,
    ptr::null_mut,
    thread::sleep,
    time::{Duration, Instant},
};

use windows_sys::Win32::{
    Foundation::{HWND, POINT, RECT},
    Graphics::Gdi::ClientToScreen,
    UI::{
        HiDpi::{
            DPI_AWARENESS_CONTEXT, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
            SetThreadDpiAwarenessContext,
        },
        Input::KeyboardAndMouse::{
            GetAsyncKeyState, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_LEFTDOWN,
            MOUSEEVENTF_LEFTUP, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEINPUT, SendInput,
            VK_CONTROL, VK_LBUTTON, VK_MBUTTON, VK_MENU, VK_RBUTTON, VK_SHIFT,
        },
        WindowsAndMessaging::{
            EnumWindows, GA_ROOT, GetAncestor, GetClientRect, GetCursorPos, GetForegroundWindow,
            GetWindowThreadProcessId, IsHungAppWindow, IsWindowVisible, SetCursorPos,
            WindowFromPoint,
        },
    },
};

use crate::model::{Click, InputError, InputFailure};

struct DpiContext(DPI_AWARENESS_CONTEXT);

impl Drop for DpiContext {
    fn drop(&mut self) {
        unsafe { SetThreadDpiAwarenessContext(self.0) };
    }
}

pub(crate) fn send_clicks(
    process_id: u32,
    clicks: &[Click],
    mut match_is_current: impl FnMut() -> bool,
) -> Result<(), InputFailure> {
    let before_input = |reason| InputFailure {
        reason,
        clicks_sent: 0,
    };
    let input = GameInput::new(foreground_for(process_id)).map_err(before_input)?;
    for &click in clicks {
        input.screen_point(click).map_err(before_input)?;
    }
    for (clicks_sent, &click) in clicks.iter().enumerate() {
        if !match_is_current() {
            return Err(InputFailure {
                reason: InputError::MatchChanged,
                clicks_sent,
            });
        }
        input.click(click).map_err(|reason| InputFailure {
            reason,
            clicks_sent,
        })?;
        if clicks_sent + 1 < clicks.len() {
            // Selection and targeting mode are applied on later game frames.
            sleep(Duration::from_millis(110));
        }
    }
    Ok(())
}

struct GameInput {
    window: HWND,
    size: (i32, i32),
    _dpi: DpiContext,
}

pub(crate) fn wait_for_game(process_id: u32, active: impl Fn() -> bool) -> Result<(), InputError> {
    let deadline = Instant::now() + Duration::from_secs(3);
    while active() {
        if !foreground_for(process_id).is_null() {
            return Ok(());
        }
        if Instant::now() >= deadline {
            return Err(InputError::GameNotForeground);
        }
        sleep(Duration::from_millis(25));
    }
    Err(InputError::MatchChanged)
}

impl GameInput {
    fn new(window: HWND) -> Result<Self, InputError> {
        if window.is_null() {
            return Err(InputError::GameNotForeground);
        }
        let dpi =
            unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
        if dpi.is_null() {
            return Err(InputError::InputFailed);
        }
        let dpi = DpiContext(dpi);
        Ok(Self {
            window,
            size: client_size(window)?,
            _dpi: dpi,
        })
    }

    fn screen_point(&self, click: Click) -> Result<POINT, InputError> {
        screen_point(self.window, self.size, click)
    }

    fn click(&self, click: Click) -> Result<(), InputError> {
        let point = self.screen_point(click)?;
        check_input(self.window, point)?;
        if unsafe { SetCursorPos(point.x, point.y) } == 0 {
            return Err(InputError::InputFailed);
        }
        // Let the game update its cursor before pressing a button.
        sleep(Duration::from_millis(40));
        check_input(self.window, point)?;
        let mut cursor = POINT::default();
        if unsafe { GetCursorPos(&mut cursor) } == 0 {
            return Err(InputError::InputFailed);
        }
        let current_point = self.screen_point(click)?;
        if (point.x, point.y) != (current_point.x, current_point.y)
            || (cursor.x, cursor.y) != (point.x, point.y)
        {
            return Err(InputError::InputBusy);
        }
        click_mouse(click)
    }
}

fn belongs_to(window: HWND, process_id: u32) -> bool {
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

fn foreground_for(process_id: u32) -> HWND {
    let window = unsafe { GetForegroundWindow() };
    if belongs_to(window, process_id) {
        window
    } else {
        null_mut()
    }
}

fn client_size(window: HWND) -> Result<(i32, i32), InputError> {
    let mut rect = RECT::default();
    if unsafe { GetClientRect(window, &mut rect) } == 0 {
        return Err(InputError::GameNotForeground);
    }
    Ok((rect.right, rect.bottom))
}

fn screen_point(window: HWND, size: (i32, i32), click: Click) -> Result<POINT, InputError> {
    let mut point = match click {
        Click::Left(x, y) | Click::Right(x, y) => POINT {
            x: i32::from(x),
            y: i32::from(y),
        },
    };
    if !(0..size.0).contains(&point.x)
        || !(0..size.1).contains(&point.y)
        || client_size(window)? != size
    {
        return Err(InputError::InvalidPoint);
    }
    if unsafe { ClientToScreen(window, &mut point) } == 0 {
        return Err(InputError::GameNotForeground);
    }
    Ok(point)
}

fn check_input(window: HWND, point: POINT) -> Result<(), InputError> {
    if unsafe { GetForegroundWindow() } != window
        || unsafe { GetAncestor(WindowFromPoint(point), GA_ROOT) } != window
    {
        return Err(InputError::GameNotForeground);
    }
    if input_held() {
        return Err(InputError::InputBusy);
    }
    Ok(())
}

fn input_held() -> bool {
    [
        VK_LBUTTON, VK_RBUTTON, VK_MBUTTON, VK_SHIFT, VK_CONTROL, VK_MENU,
    ]
    .into_iter()
    .any(|key| unsafe { GetAsyncKeyState(i32::from(key)) } < 0)
}

fn click_mouse(click: Click) -> Result<(), InputError> {
    let (down, up) = match click {
        Click::Left(..) => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
        Click::Right(..) => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
    };
    let send = |flags| {
        let event = INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dwFlags: flags,
                    ..Default::default()
                },
            },
        };
        unsafe { SendInput(1, &event, size_of::<INPUT>() as i32) == 1 }
    };
    if !send(down) {
        return Err(InputError::InputFailed);
    }
    sleep(Duration::from_millis(35));
    // Release the button even if the foreground window changed during the press.
    if send(up) || send(up) {
        Ok(())
    } else {
        Err(InputError::InputFailed)
    }
}
