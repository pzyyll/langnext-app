//! The macOS privacy grants the capture and event features need.
//!
//! Windows and Linux take the screen and the pointer without a grant of their own, so both
//! report `Granted` there and the settings screen never asks.

use nsh_core::prelude::*;

/// Whether the system grants an access, or waits for the user to switch it on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum PermissionState {
    /// The system grants the access.
    Granted,
    /// The user has to allow the app in the system's privacy settings.
    Denied,
}

/// The grants macOS asks for beside a window: the screen, and the event stream.
#[module]
pub struct SystemPermissionsNative;

#[module]
impl SystemPermissionsNative {
    /// Whether the system lets this app read the screen's pixels.
    ///
    /// # Rust
    ///
    /// Asks Core Graphics without showing a prompt (`CGPreflightScreenCaptureAccess`).
    pub fn screen_recording() -> PermissionState {
        screen_capture()
    }

    /// Asks for the screen grant once: the system shows its own prompt the first time.
    pub fn request_screen_recording() -> PermissionState {
        request_screen_capture()
    }

    /// Whether the system lets this app watch keys and the pointer outside its windows.
    ///
    /// # Rust
    ///
    /// Asks Core Graphics without showing a prompt (`CGPreflightListenEventAccess`).
    pub fn input_monitoring() -> PermissionState {
        listen_events()
    }

    /// Asks for the input monitoring grant once, as the system's own prompt does.
    pub fn request_input_monitoring() -> PermissionState {
        request_listen_events()
    }
}

#[cfg(target_os = "macos")]
fn state(granted: bool) -> PermissionState {
    if granted {
        PermissionState::Granted
    } else {
        PermissionState::Denied
    }
}

#[cfg(target_os = "macos")]
fn screen_capture() -> PermissionState {
    state(objc2_core_graphics::CGPreflightScreenCaptureAccess())
}

#[cfg(target_os = "macos")]
fn request_screen_capture() -> PermissionState {
    state(objc2_core_graphics::CGRequestScreenCaptureAccess())
}

#[cfg(target_os = "macos")]
fn listen_events() -> PermissionState {
    state(objc2_core_graphics::CGPreflightListenEventAccess())
}

#[cfg(target_os = "macos")]
fn request_listen_events() -> PermissionState {
    state(objc2_core_graphics::CGRequestListenEventAccess())
}

#[cfg(not(target_os = "macos"))]
fn screen_capture() -> PermissionState {
    PermissionState::Granted
}

#[cfg(not(target_os = "macos"))]
fn request_screen_capture() -> PermissionState {
    PermissionState::Granted
}

#[cfg(not(target_os = "macos"))]
fn listen_events() -> PermissionState {
    PermissionState::Granted
}

#[cfg(not(target_os = "macos"))]
fn request_listen_events() -> PermissionState {
    PermissionState::Granted
}
