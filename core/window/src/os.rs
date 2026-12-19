//! GPUI にない OS の操作。窓を出す、窓の角を丸めない、ほかのプロセスに前面へ出ることを許す。

use gpui::Window;

#[cfg(windows)]
mod imp {
    use gpui::Window;
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::Graphics::Dwm::{
        DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND, DwmSetWindowAttribute,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        ASFW_ANY, AllowSetForegroundWindow, SW_SHOW, ShowWindow,
    };

    fn hwnd(window: &Window) -> Option<HWND> {
        match HasWindowHandle::window_handle(window).ok()?.as_raw() {
            RawWindowHandle::Win32(h) => Some(h.hwnd.get() as HWND),
            _ => None,
        }
    }

    pub fn show(window: &Window) {
        if let Some(h) = hwnd(window) {
            unsafe { ShowWindow(h, SW_SHOW) };
        }
    }

    pub fn square_corners(window: &Window) {
        if let Some(h) = hwnd(window) {
            let pref = DWMWCP_DONOTROUND;
            unsafe {
                DwmSetWindowAttribute(
                    h,
                    DWMWA_WINDOW_CORNER_PREFERENCE as u32,
                    &pref as *const _ as *const _,
                    size_of_val(&pref) as u32,
                )
            };
        }
    }

    pub fn allow_foreground() {
        unsafe { AllowSetForegroundWindow(ASFW_ANY) };
    }
}

#[cfg(not(windows))]
mod imp {
    use gpui::Window;

    pub fn show(_: &Window) {}

    pub fn square_corners(_: &Window) {}

    pub fn allow_foreground() {}
}

pub fn show(window: &Window) {
    imp::show(window);
}

/// Windows 11 が窓の角を丸めないようにする。窓の形をそのまま見せる窓に使う。
pub fn square_corners(window: &Window) {
    imp::square_corners(window);
}

/// 二重に起動された側から呼ぶ。動いている側が窓を前面に出せるようにする。
pub fn allow_foreground() {
    imp::allow_foreground();
}
