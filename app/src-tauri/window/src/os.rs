//! GPUI にない OS の操作。窓を隠す・出す、ほかのプロセスに前面へ出ることを許す。

use gpui::Window;

#[cfg(windows)]
mod imp {
    use gpui::Window;
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        ASFW_ANY, AllowSetForegroundWindow, SW_HIDE, SW_SHOW, ShowWindow,
    };

    fn hwnd(window: &Window) -> Option<HWND> {
        match HasWindowHandle::window_handle(window).ok()?.as_raw() {
            RawWindowHandle::Win32(h) => Some(h.hwnd.get() as HWND),
            _ => None,
        }
    }

    pub fn hide(window: &Window) {
        if let Some(h) = hwnd(window) {
            unsafe { ShowWindow(h, SW_HIDE) };
        }
    }

    pub fn show(window: &Window) {
        if let Some(h) = hwnd(window) {
            unsafe { ShowWindow(h, SW_SHOW) };
        }
    }

    pub fn allow_foreground() {
        unsafe { AllowSetForegroundWindow(ASFW_ANY) };
    }
}

#[cfg(not(windows))]
mod imp {
    use gpui::Window;

    pub fn hide(window: &Window) {
        window.minimize_window();
    }

    pub fn show(_: &Window) {}

    pub fn allow_foreground() {}
}

pub fn hide(window: &Window) {
    imp::hide(window);
}

pub fn show(window: &Window) {
    imp::show(window);
}

/// 二重に起動された側から呼ぶ。動いている側が窓を前面に出せるようにする。
pub fn allow_foreground() {
    imp::allow_foreground();
}
