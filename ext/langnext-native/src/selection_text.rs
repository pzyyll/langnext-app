//! Foreground selection reader. The shortcut asks for the current selection; nothing is watched.

use nsh_core::prelude::*;

#[cfg(windows)]
mod windows;

#[cfg(target_os = "macos")]
mod macos;

#[cfg(all(windows, test))]
mod desktop_tests;

/// How one selection read ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum SelectionTextStatus {
    /// The target still has a nonblank selection in `text`.
    Selected,
    /// The target is current and has no nonblank selection.
    NoSelection,
    /// The target is current, but the control is protected, unsupported, or did not answer.
    Unavailable,
    /// The foreground window or its focused control changed before the read finished.
    Stale,
}

/// One selection answer. Only [`SelectionTextStatus::Selected`] carries `text`.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct SelectionTextResult {
    /// How the read ended.
    pub status: SelectionTextStatus,
    /// The selected text, present only for [`SelectionTextStatus::Selected`].
    pub text: Option<String>,
}

impl SelectionTextResult {
    pub fn selected(text: String) -> Self {
        Self {
            status: SelectionTextStatus::Selected,
            text: Some(text),
        }
    }

    pub fn no_selection() -> Self {
        Self {
            status: SelectionTextStatus::NoSelection,
            text: None,
        }
    }

    pub fn unavailable() -> Self {
        Self {
            status: SelectionTextStatus::Unavailable,
            text: None,
        }
    }

    pub fn stale() -> Self {
        Self {
            status: SelectionTextStatus::Stale,
            text: None,
        }
    }
}

/// Whether the system lets this app read other apps' selections.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum SelectionPermission {
    /// The system grants the read.
    Granted,
    /// The user has to allow the app in the system's privacy settings.
    Denied,
}

/// Native selection reader: one on-demand read of the foreground control.
#[module]
pub struct SelectionTextNative;

#[module]
impl SelectionTextNative {
    /// Opaque foreground target, or `null` when no window is in front.
    ///
    /// # Rust
    ///
    /// The string identifies the top-level window and its focused control. It is not a
    /// numeric handle. Outside Windows and macOS there is never a target.
    pub fn snapshot() -> Option<String> {
        platform_snapshot()
    }

    /// Whether `target` still names the foreground window and its focused control.
    pub fn is_current(target: String) -> bool {
        platform_is_current(&target)
    }

    /// Whether the system lets this app read other apps' selections.
    ///
    /// # Rust
    ///
    /// Windows reads UI Automation without a grant, so it is always [`SelectionPermission::Granted`].
    pub fn permission() -> SelectionPermission {
        platform_permission()
    }

    /// Asks the system for the grant `permission` reports, once per launch.
    ///
    /// # Rust
    ///
    /// Windows needs no grant, so the answer stays [`SelectionPermission::Granted`].
    pub fn request_permission() -> SelectionPermission {
        platform_request_permission()
    }

    /// Reads the selection captured in `target`. If allowed, try Copy when the platform's
    /// selection API lacks the text.
    ///
    /// # Rust
    ///
    /// The read runs on a blocking worker so UI Automation and the Accessibility API stay off
    /// the engine thread. A worker failure is `unavailable`.
    pub async fn read(target: String, allow_copy_fallback: bool) -> SelectionTextResult {
        let joined = blocking(move || read_target(&target, allow_copy_fallback)).await;
        match joined {
            Ok(result) => result,
            Err(error) => {
                log::warn!("Selection read worker failed: {error}");
                SelectionTextResult::unavailable()
            }
        }
    }
}

fn platform_permission() -> SelectionPermission {
    #[cfg(target_os = "macos")]
    {
        if macos::permission() {
            SelectionPermission::Granted
        } else {
            SelectionPermission::Denied
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        SelectionPermission::Granted
    }
}

fn platform_request_permission() -> SelectionPermission {
    #[cfg(target_os = "macos")]
    {
        if macos::request_permission() {
            SelectionPermission::Granted
        } else {
            SelectionPermission::Denied
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        SelectionPermission::Granted
    }
}

fn platform_snapshot() -> Option<String> {
    #[cfg(windows)]
    {
        windows::snapshot()
    }
    #[cfg(target_os = "macos")]
    {
        macos::snapshot()
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        None
    }
}

fn platform_is_current(target: &str) -> bool {
    #[cfg(windows)]
    {
        windows::is_current(target)
    }
    #[cfg(target_os = "macos")]
    {
        macos::is_current(target)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = target;
        false
    }
}

pub(crate) fn read_target(target: &str, allow_copy_fallback: bool) -> SelectionTextResult {
    #[cfg(windows)]
    {
        windows::read_target(target, allow_copy_fallback)
    }
    #[cfg(target_os = "macos")]
    {
        macos::read_target(target, allow_copy_fallback)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = (target, allow_copy_fallback);
        SelectionTextResult::unavailable()
    }
}
