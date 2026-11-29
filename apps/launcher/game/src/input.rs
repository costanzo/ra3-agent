/// A click in physical pixels in the game client or on the Windows desktop.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Click {
    Left(u16, u16),
    Right(u16, u16),
    ScreenLeft(i32, i32),
    ScreenRight(i32, i32),
}

#[cfg(windows)]
pub(super) use windows::send_clicks;
#[cfg(windows)]
pub use windows::{InputError, InputFailure};

#[cfg(windows)]
mod windows {
    use std::{mem::size_of, thread::sleep, time::Duration};

    use windows_sys::Win32::{
        Foundation::{HWND, POINT, RECT},
        Graphics::Gdi::{ClientToScreen, ScreenToClient},
        UI::{
            HiDpi::{
                DPI_AWARENESS_CONTEXT, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
                SetThreadDpiAwarenessContext,
            },
            Input::KeyboardAndMouse::{
                GetAsyncKeyState, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_LEFTDOWN,
                MOUSEEVENTF_LEFTUP, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEINPUT,
                SendInput, VK_CONTROL, VK_LBUTTON, VK_MBUTTON, VK_MENU, VK_RBUTTON, VK_SHIFT,
            },
            WindowsAndMessaging::{
                GA_ROOT, GetAncestor, GetClientRect, GetCursorPos, GetForegroundWindow,
                GetWindowThreadProcessId, SetCursorPos, WindowFromPoint,
            },
        },
    };

    use super::Click;

    #[derive(Clone, Copy, Debug)]
    pub enum InputError {
        MatchChanged,
        GameNotForeground,
        InvalidPoint,
        InputBusy,
        InputFailed,
    }

    #[derive(Debug)]
    pub struct InputFailure {
        pub reason: InputError,
        pub clicks_sent: usize,
    }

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
        let dpi =
            unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
        if dpi.is_null() {
            return Err(before_input(InputError::InputFailed));
        }
        let _dpi = DpiContext(dpi);
        let window = unsafe { GetForegroundWindow() };
        let mut owner = 0;
        if window.is_null()
            || unsafe { GetWindowThreadProcessId(window, &mut owner) } == 0
            || owner != process_id
        {
            return Err(before_input(InputError::GameNotForeground));
        }

        let size = client_size(window).map_err(before_input)?;
        for &click in clicks {
            screen_point(window, size, click).map_err(before_input)?;
        }
        for (clicks_sent, &click) in clicks.iter().enumerate() {
            let mut step = || -> Result<(), InputError> {
                if !match_is_current() {
                    return Err(InputError::MatchChanged);
                }
                let point = screen_point(window, size, click)?;
                check_input(window, point)?;
                if unsafe { SetCursorPos(point.x, point.y) } == 0 {
                    return Err(InputError::InputFailed);
                }
                // Let the game update its cursor before pressing a button.
                sleep(Duration::from_millis(40));
                check_input(window, point)?;
                let mut cursor = POINT::default();
                if unsafe { GetCursorPos(&mut cursor) } == 0 {
                    return Err(InputError::InputFailed);
                }
                if (cursor.x, cursor.y) != (point.x, point.y) {
                    return Err(InputError::InputBusy);
                }
                click_mouse(click)
            };
            step().map_err(|reason| InputFailure {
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
            Click::ScreenLeft(x, y) | Click::ScreenRight(x, y) => {
                let mut point = POINT { x, y };
                if unsafe { ScreenToClient(window, &mut point) } == 0 {
                    return Err(InputError::GameNotForeground);
                }
                point
            }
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
        if [
            VK_LBUTTON, VK_RBUTTON, VK_MBUTTON, VK_SHIFT, VK_CONTROL, VK_MENU,
        ]
        .into_iter()
        .any(|key| unsafe { GetAsyncKeyState(i32::from(key)) } < 0)
        {
            return Err(InputError::InputBusy);
        }
        Ok(())
    }

    fn click_mouse(click: Click) -> Result<(), InputError> {
        let (down, up) = match click {
            Click::Left(..) | Click::ScreenLeft(..) => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
            Click::Right(..) | Click::ScreenRight(..) => {
                (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP)
            }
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
}
