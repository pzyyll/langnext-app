//! macOS selection reader: the Accessibility API first, a simulated copy second.

use std::ptr;
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use accessibility_sys::{
    AXError, AXIsProcessTrusted, AXIsProcessTrustedWithOptions, AXUIElementCopyAttributeValue,
    AXUIElementCopyParameterizedAttributeValue, AXUIElementCreateApplication,
    AXUIElementCreateSystemWide, AXUIElementGetPid, AXUIElementGetTypeID, AXUIElementRef,
    AXUIElementSetMessagingTimeout, kAXErrorAPIDisabled, kAXErrorAttributeUnsupported,
    kAXErrorNoValue, kAXErrorNotImplemented, kAXErrorSuccess, kAXFocusedApplicationAttribute,
    kAXFocusedUIElementAttribute, kAXIdentifierAttribute, kAXRoleAttribute,
    kAXSelectedTextAttribute, kAXSelectedTextRangeAttribute,
    kAXStringForRangeParameterizedAttribute, kAXSubroleAttribute, kAXTitleAttribute,
    kAXTrustedCheckOptionPrompt,
};
use core_foundation::base::{CFRelease, CFRetain, CFType, CFTypeRef, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::dictionary::CFDictionary;
use core_foundation::string::{CFString, CFStringRef};
use objc2_app_kit::{NSPasteboard, NSPasteboardType, NSPasteboardTypeString};
use objc2_core_graphics::{
    CGEvent, CGEventFlags, CGEventSource, CGEventSourceStateID, CGEventTapLocation,
};

use super::SelectionTextResult;

/// Time the reader gives the Accessibility API in all, in milliseconds.
const MESSAGING_TIMEOUT_MS: f32 = 0.25;

/// Time the pasteboard is watched for the copied text.
const CLIPBOARD_TIMEOUT: Duration = Duration::from_millis(350);

/// Time between two looks at the pasteboard.
const POLL_INTERVAL: Duration = Duration::from_millis(10);

/// Time the copied chord's key events travel.
const KEY_PRESS_GAP: Duration = Duration::from_millis(10);

/// The key that types `c` (`kVK_ANSI_C`).
const KEY_C: u16 = 8;

/// Encoded targets keep their version, so a stale string from an older build reads as stale.
const TARGET_VERSION: &str = "v1";

/// Whether the user has let this app use the Accessibility API.
pub(crate) fn permission() -> bool {
    // SAFETY: a plain query with no arguments.
    unsafe { AXIsProcessTrusted() }
}

/// Whether the user has let this app use the Accessibility API, asking once when they have not.
pub(crate) fn request_permission() -> bool {
    // SAFETY: the dictionary holds a known key and a true value, and lives for the call.
    unsafe {
        let key = CFString::wrap_under_get_rule(kAXTrustedCheckOptionPrompt).as_CFType();
        let prompt = CFBoolean::true_value().as_CFType();
        let options = CFDictionary::from_CFType_pairs(&[(key, prompt)]);
        AXIsProcessTrustedWithOptions(options.as_concrete_TypeRef())
    }
}

/// The element the last snapshot named, as a retained raw reference.
///
/// A read runs on a blocking worker, so the element is kept across threads; the window server's
/// Accessibility handles are safe to call from any thread. Keeping it means a read does not
/// depend on the target still holding the system focus, which the hint's click takes away.
static LAST_TARGET: Mutex<Option<(String, usize)>> = Mutex::new(None);

pub(crate) fn snapshot() -> Option<String> {
    let target = focused_target()?;
    let encoded = target.encode();
    let retained = target.element.as_element()?;
    // SAFETY: the pointer is a live element; retaining it keeps it alive past this look.
    let retained = unsafe { CFRetain(retained as CFTypeRef) } as usize;
    if let Ok(mut slot) = LAST_TARGET.lock()
        && let Some((_, previous)) = slot.replace((encoded.clone(), retained))
    {
        // SAFETY: the previous value was retained by this slot alone.
        unsafe { CFRelease(previous as CFTypeRef) };
    }
    Some(encoded)
}

pub(crate) fn is_current(target: &str) -> bool {
    let Some(pid) = target_pid(target) else {
        return false;
    };
    let Some(focus) = focused_target_in(pid) else {
        return false;
    };
    focus.encode() == target
}

pub(crate) fn read_target(target: &str, allow_copy_fallback: bool) -> SelectionTextResult {
    if !permission() {
        log::info!("The Accessibility API is not allowed for this app.");
        return SelectionTextResult::unavailable();
    }
    // The element the snapshot named answers first: the target app keeps its selection while
    // another app holds the focus, so the hint's click cannot lose it.
    let remembered = LAST_TARGET.lock().ok().and_then(|slot| {
        slot.as_ref()
            .filter(|(encoded, _)| encoded == target)
            .map(|(_, p)| *p)
    });
    let element = match remembered.map(|p| p as AXUIElementRef) {
        Some(element) => element,
        None => {
            // A target from an older look: ask the app it names for its focused control.
            let Some(pid) = target_pid(target) else {
                return SelectionTextResult::stale();
            };
            let Some(focus) = focused_target_in(pid) else {
                return SelectionTextResult::unavailable();
            };
            if focus.encode() != target {
                return SelectionTextResult::stale();
            }
            let Some(element) = focus.element.as_element() else {
                return SelectionTextResult::unavailable();
            };
            element
        }
    };
    match selected_text(element) {
        Ok(text) if !text.trim().is_empty() => SelectionTextResult::selected(text),
        Ok(_) => {
            if allow_copy_fallback {
                copied_text()
            } else {
                SelectionTextResult::no_selection()
            }
        }
        Err(error) => {
            let unsupported = error == kAXErrorAttributeUnsupported
                || error == kAXErrorNoValue
                || error == kAXErrorNotImplemented
                || error == kAXErrorAPIDisabled;
            log::debug!("The focused control has no selected text: {error}");
            if allow_copy_fallback && unsupported {
                copied_text()
            } else {
                SelectionTextResult::unavailable()
            }
        }
    }
}

/// The foreground window's focused control, with the attributes that name it.
struct Focus {
    pid: i32,
    element: OwnedElement,
    role: String,
    subrole: String,
    identifier: String,
    title: String,
}

impl Focus {
    /// A string that names this control, stable while the user does not change the focus.
    fn encode(&self) -> String {
        encode_target(
            self.pid,
            &self.role,
            &self.subrole,
            &self.identifier,
            &self.title,
        )
    }
}

/// The target string of one focused control. Fields keep no separator, so two controls cannot
/// share one.
fn encode_target(pid: i32, role: &str, subrole: &str, identifier: &str, title: &str) -> String {
    let field = |value: &str| value.replace(['|', '\\'], " ");
    format!(
        "{TARGET_VERSION}|{pid}|{}|{}|{}|{}",
        field(role),
        field(subrole),
        field(identifier),
        field(title)
    )
}

/// A Core Foundation object this module owns.
struct OwnedElement(CFType);

impl OwnedElement {
    /// The Accessibility element it holds, when it holds one.
    fn as_element(&self) -> Option<AXUIElementRef> {
        // SAFETY: the type id is compared before the cast, and `self` keeps the object alive.
        let is_element = self.0.type_of() == unsafe { AXUIElementGetTypeID() };
        is_element.then(|| self.0.as_CFTypeRef().cast_mut().cast())
    }
}

/// The pid a target names, or None when the string is not a target.
fn target_pid(target: &str) -> Option<i32> {
    let rest = target.strip_prefix(TARGET_VERSION)?.strip_prefix('|')?;
    rest.split('|').next()?.parse().ok()
}

/// The focused control of the application `pid`, whether or not that app is in front.
fn focused_target_in(pid: i32) -> Option<Focus> {
    // SAFETY: every element is owned by the value that wraps it, and released with it.
    unsafe {
        if pid == 0 {
            return None;
        }
        let application = OwnedElement(CFType::wrap_under_create_rule(
            AXUIElementCreateApplication(pid) as CFTypeRef,
        ));
        let application_ref = application.as_element()?;
        AXUIElementSetMessagingTimeout(application_ref, MESSAGING_TIMEOUT_MS);
        let element = element_attribute(application_ref, kAXFocusedUIElementAttribute)?;
        let element_ref = element.as_element()?;
        AXUIElementSetMessagingTimeout(element_ref, MESSAGING_TIMEOUT_MS);
        Some(Focus {
            pid,
            role: string_attribute(element_ref, kAXRoleAttribute).unwrap_or_default(),
            subrole: string_attribute(element_ref, kAXSubroleAttribute).unwrap_or_default(),
            identifier: string_attribute(element_ref, kAXIdentifierAttribute).unwrap_or_default(),
            title: string_attribute(element_ref, kAXTitleAttribute).unwrap_or_default(),
            element,
        })
    }
}

fn focused_target() -> Option<Focus> {
    // SAFETY: every element is owned by the value that wraps it, and released with it.
    unsafe {
        let system = OwnedElement(CFType::wrap_under_create_rule(
            AXUIElementCreateSystemWide() as CFTypeRef,
        ));
        let application = element_attribute(system.as_element()?, kAXFocusedApplicationAttribute)?;
        let application_ref = application.as_element()?;
        AXUIElementSetMessagingTimeout(application_ref, MESSAGING_TIMEOUT_MS);
        let mut pid: i32 = 0;
        if AXUIElementGetPid(application_ref, &mut pid) != kAXErrorSuccess {
            return None;
        }
        let element = element_attribute(application_ref, kAXFocusedUIElementAttribute)?;
        let element_ref = element.as_element()?;
        AXUIElementSetMessagingTimeout(element_ref, MESSAGING_TIMEOUT_MS);
        Some(Focus {
            pid,
            role: string_attribute(element_ref, kAXRoleAttribute).unwrap_or_default(),
            subrole: string_attribute(element_ref, kAXSubroleAttribute).unwrap_or_default(),
            identifier: string_attribute(element_ref, kAXIdentifierAttribute).unwrap_or_default(),
            title: string_attribute(element_ref, kAXTitleAttribute).unwrap_or_default(),
            element,
        })
    }
}

/// The text the control has selected, or an empty string when it has none.
fn selected_text(element: AXUIElementRef) -> Result<String, AXError> {
    match string_attribute(element, kAXSelectedTextAttribute) {
        Ok(text) => Ok(text),
        Err(_) => {
            // Some controls expose only their selected range. Ask for the text inside it.
            let range = attribute(element, kAXSelectedTextRangeAttribute)?;
            // SAFETY: the range and the answer outlive their calls.
            unsafe {
                let name = CFString::new(kAXStringForRangeParameterizedAttribute);
                let mut value: CFTypeRef = ptr::null();
                let error = AXUIElementCopyParameterizedAttributeValue(
                    element,
                    name.as_concrete_TypeRef(),
                    range.as_CFTypeRef(),
                    &mut value,
                );
                if error != kAXErrorSuccess || value.is_null() {
                    return Err(error);
                }
                let value = CFType::wrap_under_create_rule(value);
                Ok(string_of(&value).unwrap_or_default())
            }
        }
    }
}

/// Reads the selection by asking the control to copy it, as the shortcut can.
fn copied_text() -> SelectionTextResult {
    let pasteboard = NSPasteboard::generalPasteboard();
    let before = pasteboard.changeCount();
    post_copy();
    let deadline = Instant::now() + CLIPBOARD_TIMEOUT;
    while Instant::now() < deadline {
        if pasteboard.changeCount() != before {
            // SAFETY: the type name is a constant of the framework.
            let kind: &NSPasteboardType = unsafe { NSPasteboardTypeString };
            let text = pasteboard
                .stringForType(kind)
                .map(|text| text.to_string())
                .unwrap_or_default();
            return if text.trim().is_empty() {
                SelectionTextResult::no_selection()
            } else {
                SelectionTextResult::selected(text)
            };
        }
        thread::sleep(POLL_INTERVAL);
    }
    log::info!("The focused control did not copy its selection.");
    SelectionTextResult::unavailable()
}

/// Presses and releases Command+C, the copy chord of every macOS application.
fn post_copy() {
    let source = CGEventSource::new(CGEventSourceStateID::HIDSystemState);
    let command = CGEventFlags::MaskCommand;
    let Some(down) = CGEvent::new_keyboard_event(source.as_deref(), KEY_C, true) else {
        log::warn!("Could not build the copy key event.");
        return;
    };
    CGEvent::set_flags(Some(&down), command);
    CGEvent::post(CGEventTapLocation::HIDEventTap, Some(&down));

    thread::sleep(KEY_PRESS_GAP);

    let Some(up) = CGEvent::new_keyboard_event(source.as_deref(), KEY_C, false) else {
        log::warn!("Could not build the copy key release.");
        return;
    };
    CGEvent::set_flags(Some(&up), command);
    CGEvent::post(CGEventTapLocation::HIDEventTap, Some(&up));
}

/// The value of an attribute, owned by the caller.
fn attribute(element: AXUIElementRef, name: &str) -> Result<CFType, AXError> {
    let name = CFString::new(name);
    let mut value: CFTypeRef = ptr::null();
    // SAFETY: the name and the answer outlive the call, and the answer follows the create rule.
    let error =
        unsafe { AXUIElementCopyAttributeValue(element, name.as_concrete_TypeRef(), &mut value) };
    if error != kAXErrorSuccess || value.is_null() {
        return Err(error);
    }
    Ok(unsafe { CFType::wrap_under_create_rule(value) })
}

/// The value of a string attribute; a value of another type reads as an empty string.
fn string_attribute(element: AXUIElementRef, name: &str) -> Result<String, AXError> {
    let value = attribute(element, name)?;
    Ok(string_of(&value).unwrap_or_default())
}

/// An element attribute, owned by the caller.
fn element_attribute(element: AXUIElementRef, name: &str) -> Option<OwnedElement> {
    let value = attribute(element, name).ok()?;
    let owned = OwnedElement(value);
    owned.as_element()?;
    Some(owned)
}

/// The Rust string of a Core Foundation value that holds one.
fn string_of(value: &CFType) -> Option<String> {
    if value.type_of() != CFString::type_id() {
        return None;
    }
    // SAFETY: the type id says the value is a CFString, and it outlives the borrow.
    let text = unsafe { CFString::wrap_under_get_rule(value.as_CFTypeRef() as CFStringRef) };
    Some(text.to_string())
}

#[cfg(test)]
mod tests {
    use super::encode_target;

    #[test]
    fn a_target_names_its_control_and_pid() {
        let target = encode_target(501, "AXTextArea", "", "editor", "Draft");
        assert_eq!(target, "v1|501|AXTextArea||editor|Draft");
        assert_eq!(
            target,
            encode_target(501, "AXTextArea", "", "editor", "Draft"),
            "the same control reads the same"
        );
        assert_ne!(
            target,
            encode_target(502, "AXTextArea", "", "editor", "Draft")
        );
        assert_ne!(
            target,
            encode_target(501, "AXTextField", "", "editor", "Draft")
        );
        assert_ne!(
            target,
            encode_target(501, "AXTextArea", "", "notes", "Draft")
        );
    }

    #[test]
    fn a_separator_in_a_name_cannot_forge_another_target() {
        let first = encode_target(7, "AXButton", "", "a|b", "");
        let second = encode_target(7, "AXButton", "", "a", "b");
        assert_ne!(first, second);
        assert_eq!(first.matches('|').count(), 5);
        assert_eq!(encode_target(7, "A\\B", "", "", ""), "v1|7|A B|||");
    }
}
