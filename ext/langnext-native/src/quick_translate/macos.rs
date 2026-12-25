//! macOS global event tap: the double-Copy pair Quick Translate listens for.

use std::ffi::c_void;
use std::ptr::NonNull;
use std::sync::atomic::Ordering;
use std::sync::{Arc, mpsc};
use std::thread;
use std::time::Instant;

use objc2_app_kit::NSPasteboard;
use objc2_core_foundation::{CFMachPort, CFRunLoop, kCFRunLoopCommonModes};
use objc2_core_graphics::{
    CGEvent, CGEventField, CGEventFlags, CGEventTapLocation, CGEventTapOptions,
    CGEventTapPlacement, CGEventType,
};

use nsh_core::desktop::DisplayId;

use super::selection_gesture::{
    CursorShape, DragPhase, DragSample, DragThreshold, PhysicalPoint, SelectionDragRecognizer,
};
use super::{
    CLIPBOARD_SETTLE_POLL, CLIPBOARD_SETTLE_TIMEOUT, DoubleCopyDecision, DoubleCopyEvent,
    DoubleCopyRecognizer, GestureSession, PointerPress, PressSession, SelectionGestureEvent,
    SelectionGestureKind, WorkerSession, settle_clipboard_copy,
};

/// Stops the run loop at `address`, which a tap's own thread runs.
///
/// # Safety
///
/// `address` must be the run loop of a thread that is still inside `CFRunLoopRun`, and it must
/// outlive this call; a stopped loop's address is only read here.
unsafe fn stop_run_loop(address: usize) {
    if address == 0 {
        return;
    }
    // SAFETY: the caller guarantees a live run loop at this address.
    let run_loop = unsafe { &*(address as *const objc2_core_foundation::CFRunLoop) };
    run_loop.stop();
}

/// The keyboard's `c` key (`kVK_ANSI_C`).
const KEY_C: u16 = 8;

/// The virtual-key code the recognizer reads, so one state machine serves both platforms.
const VK_C: u16 = 0x43;

/// The clipboard's change counter, without reading its contents.
fn clipboard_sequence() -> u32 {
    NSPasteboard::generalPasteboard().changeCount() as u32
}

/// The state the tap callback reads and writes.
struct TapState {
    session: Arc<WorkerSession>,
    recognizer: DoubleCopyRecognizer,
}

/// Reads one `c` press from the tap and starts the clipboard check on a pair.
fn observe(state: &mut TapState, event: &CGEvent, down: bool) {
    // The copy chord is Command+C here, and Command arrives as a flag rather than a key.
    let flags = CGEvent::flags(Some(event));
    state.recognizer.set_platform_modifiers(
        flags.contains(CGEventFlags::MaskCommand),
        flags.contains(CGEventFlags::MaskAlternate),
        flags.contains(CGEventFlags::MaskShift),
    );
    let decision =
        state
            .recognizer
            .handle_raw_key(VK_C, down, Instant::now(), clipboard_sequence());
    if let Some(decision) = decision {
        start_settle(Arc::clone(&state.session), decision);
    }
}

/// Confirms the pair off the tap's thread, as the Windows path does.
fn start_settle(session: Arc<WorkerSession>, decision: DoubleCopyDecision) {
    let pair_id = session.latest_pair.fetch_add(1, Ordering::AcqRel) + 1;
    let settle_session = Arc::clone(&session);
    let spawned = thread::Builder::new()
        .name("quick-translate-clip-settle".into())
        .spawn(move || {
            let has_valid_copy = settle_clipboard_copy(
                decision.seq_before_first,
                decision.seq_at_second,
                CLIPBOARD_SETTLE_TIMEOUT,
                CLIPBOARD_SETTLE_POLL,
                clipboard_sequence,
                || {
                    settle_session.is_stopped()
                        || settle_session.latest_pair.load(Ordering::Acquire) != pair_id
                },
            );
            if settle_session.is_stopped()
                || settle_session.latest_pair.load(Ordering::Acquire) != pair_id
            {
                return;
            }
            settle_session
                .signal
                .send_latest(DoubleCopyEvent { has_valid_copy });
        });
    if let Err(error) = spawned {
        log::warn!("Could not start the clipboard settle check for a double copy: {error}");
    }
}

/// The tap's callback: a `c` press feeds the recognizer, a pair starts the clipboard check.
unsafe extern "C-unwind" fn on_event(
    _proxy: objc2_core_graphics::CGEventTapProxy,
    event_type: CGEventType,
    event: NonNull<CGEvent>,
    user_info: *mut c_void,
) -> *mut CGEvent {
    if user_info.is_null() {
        return event.as_ptr();
    }
    // SAFETY: `user_info` holds the `TapState` this module allocated for the tap's lifetime.
    let state = unsafe { &mut *(user_info.cast::<TapState>()) };
    // SAFETY: the tap hands a live event, read only through the bindings.
    let event_ref = unsafe { event.as_ref() };
    let is_c = CGEvent::integer_value_field(Some(event_ref), CGEventField::KeyboardEventKeycode)
        as u16
        == KEY_C;
    if is_c {
        match event_type {
            CGEventType::KeyDown => observe(state, event_ref, true),
            CGEventType::KeyUp => observe(state, event_ref, false),
            _ => {}
        }
    }
    event.as_ptr()
}

/// Starts the tap on its own thread, and answers the stop handle once it is listening.
pub(super) fn start_double_copy(session: Arc<WorkerSession>) -> Result<Box<dyn FnOnce()>, String> {
    if !objc2_core_graphics::CGPreflightListenEventAccess() {
        return Err("Input Monitoring is not allowed for this app.".to_owned());
    }
    let (ready, wait) = mpsc::channel::<Result<usize, String>>();
    let worker = thread::Builder::new()
        .name("quick-translate-event-tap".into())
        .spawn(move || {
            let state = Box::into_raw(Box::new(TapState {
                session,
                recognizer: DoubleCopyRecognizer::new(),
            }));
            let mask = (1u64 << CGEventType::KeyDown.0) | (1u64 << CGEventType::KeyUp.0);
            // SAFETY: the callback reads the state this thread owns, and the tap holds it until
            // the loop ends.
            let tap = unsafe {
                CGEvent::tap_create(
                    CGEventTapLocation::HIDEventTap,
                    CGEventTapPlacement::HeadInsertEventTap,
                    CGEventTapOptions::ListenOnly,
                    mask,
                    Some(on_event),
                    state.cast(),
                )
            };
            let Some(tap) = tap else {
                let _ = ready.send(Err("Could not create the event tap.".to_owned()));
                // SAFETY: the tap never started, so nothing else holds the state.
                drop(unsafe { Box::from_raw(state) });
                return;
            };
            let Some(run_loop) = CFRunLoop::current() else {
                let _ = ready.send(Err("There is no run loop for the event tap.".to_owned()));
                drop(unsafe { Box::from_raw(state) });
                return;
            };
            let source = CFMachPort::new_run_loop_source(None, Some(&tap), 0);
            let Some(source) = source else {
                let _ = ready.send(Err(
                    "Could not attach the event tap to its run loop.".to_owned()
                ));
                drop(unsafe { Box::from_raw(state) });
                return;
            };
            // SAFETY: both values live for the loop's lifetime.
            run_loop.add_source(Some(&source), unsafe { kCFRunLoopCommonModes });
            // The loop is the thread's own, and only `CFRunLoopStop` may end it from outside.
            let _ = ready.send(Ok(&*run_loop as *const CFRunLoop as usize));
            CFRunLoop::run();
            // SAFETY: the loop stopped, so the callback can no longer run.
            drop(unsafe { Box::from_raw(state) });
        })
        .map_err(|error| format!("Could not start the event tap thread: {error}"))?;

    match wait.recv() {
        Ok(Ok(address)) => Ok(Box::new(move || {
            // SAFETY: the loop is still the one the worker runs, and stopping it wakes the thread.
            unsafe { stop_run_loop(address) };
            let _ = worker.join();
        })),
        Ok(Err(message)) => Err(message),
        Err(error) => Err(format!("The event tap did not start: {error}")),
    }
}

/// Starts an event tap on its own thread and answers the stop handle once it listens.
///
/// `state` is the address of the boxed state the callback reads; this function only passes it
/// through, and `release` frees it once the loop has stopped.
fn start_tap(
    mask: u64,
    state: usize,
    callback: objc2_core_graphics::CGEventTapCallBack,
    release: impl FnOnce() + Send + 'static,
) -> Result<Box<dyn FnOnce()>, String> {
    let (ready, wait) = mpsc::channel::<Result<usize, String>>();
    let worker = thread::Builder::new()
        .name("quick-translate-event-tap".into())
        .spawn(move || {
            // SAFETY: `state` belongs to this tap alone, and is released when the loop ends.
            let tap = unsafe {
                CGEvent::tap_create(
                    CGEventTapLocation::HIDEventTap,
                    CGEventTapPlacement::HeadInsertEventTap,
                    CGEventTapOptions::ListenOnly,
                    mask,
                    callback,
                    state as *mut c_void,
                )
            };
            let Some(tap) = tap else {
                let _ = ready.send(Err("Could not create the event tap.".to_owned()));
                release();
                return;
            };
            let Some(run_loop) = CFRunLoop::current() else {
                let _ = ready.send(Err("There is no run loop for the event tap.".to_owned()));
                release();
                return;
            };
            let Some(source) = CFMachPort::new_run_loop_source(None, Some(&tap), 0) else {
                let _ = ready.send(Err(
                    "Could not attach the event tap to its run loop.".to_owned()
                ));
                release();
                return;
            };
            // SAFETY: both values live for the loop's lifetime.
            run_loop.add_source(Some(&source), unsafe { kCFRunLoopCommonModes });
            let _ = ready.send(Ok(&*run_loop as *const CFRunLoop as usize));
            CFRunLoop::run();
            release();
        })
        .map_err(|error| format!("Could not start the event tap thread: {error}"))?;

    match wait.recv() {
        Ok(Ok(address)) => Ok(Box::new(move || {
            // SAFETY: the loop is still the one the worker runs, and stopping it wakes the thread.
            unsafe { stop_run_loop(address) };
            let _ = worker.join();
        })),
        Ok(Err(message)) => Err(message),
        Err(error) => Err(format!("The event tap did not start: {error}")),
    }
}

/// A physical point from the app's screen coordinates, in a display's own pixels.
fn display_at(point: objc2_core_foundation::CGPoint) -> Option<(DisplayId, f64, f64)> {
    use objc2_core_graphics::{
        CGDisplayBounds, CGDisplayCopyDisplayMode, CGDisplayMode, CGDisplayModelNumber,
        CGDisplaySerialNumber, CGDisplayUnitNumber, CGDisplayVendorNumber, CGGetActiveDisplayList,
    };

    let mut displays = [0u32; 16];
    let mut count = 0u32;
    // SAFETY: the array holds `displays.len()` entries, and the call writes at most that many.
    let error =
        unsafe { CGGetActiveDisplayList(displays.len() as u32, displays.as_mut_ptr(), &mut count) };
    if error.0 != 0 {
        return None;
    }
    for display in &displays[..(count as usize).min(displays.len())] {
        let bounds = CGDisplayBounds(*display);
        let inside = point.x >= bounds.origin.x
            && point.x < bounds.origin.x + bounds.size.width
            && point.y >= bounds.origin.y
            && point.y < bounds.origin.y + bounds.size.height;
        if !inside {
            continue;
        }
        // The mode's pixel width is the Retina backing width; `CGDisplayPixelsWide` reports the
        // point width here, which would halve every offset the shared code reads as pixels.
        let scale = CGDisplayCopyDisplayMode(*display).map_or(1.0, |mode| {
            if bounds.size.width > 0.0 {
                CGDisplayMode::pixel_width(Some(&mode)) as f64 / bounds.size.width
            } else {
                1.0
            }
        });
        let vendor = CGDisplayVendorNumber(*display);
        let model = CGDisplayModelNumber(*display);
        let serial = CGDisplaySerialNumber(*display);
        let name = if serial != 0 {
            format!("{vendor:x}:{model:x}:{serial:x}")
        } else {
            format!("{vendor:x}:{model:x}:unit{}", CGDisplayUnitNumber(*display))
        };
        return Some((
            DisplayId::from_name(name.as_bytes()),
            (point.x - bounds.origin.x) * scale,
            (point.y - bounds.origin.y) * scale,
        ));
    }
    None
}

/// The state a pointer-press tap reads.
struct PressState {
    session: Arc<PressSession>,
}

/// Reports every left-button press with the display it landed on.
unsafe extern "C-unwind" fn on_press_event(
    _proxy: objc2_core_graphics::CGEventTapProxy,
    event_type: CGEventType,
    event: NonNull<CGEvent>,
    user_info: *mut c_void,
) -> *mut CGEvent {
    if user_info.is_null() || event_type != CGEventType::LeftMouseDown {
        return event.as_ptr();
    }
    // SAFETY: `user_info` holds the state this module allocated for the tap's lifetime.
    let state = unsafe { &*(user_info.cast::<PressState>()) };
    // SAFETY: the tap hands a live event, read only through the bindings.
    let point = CGEvent::location(Some(unsafe { event.as_ref() }));
    if let Some((display_id, offset_x, offset_y)) = display_at(point) {
        state.session.signal.send_latest(PointerPress {
            display_id,
            offset_x,
            offset_y,
            owner_bounds: None,
        });
    }
    event.as_ptr()
}

/// The state a selection-gesture tap reads.
struct GestureState {
    session: Arc<GestureSession>,
    recognizer: SelectionDragRecognizer,
}

/// Feeds one left-button sample to the drag recognizer and answers what it reports.
unsafe extern "C-unwind" fn on_gesture_event(
    _proxy: objc2_core_graphics::CGEventTapProxy,
    event_type: CGEventType,
    event: NonNull<CGEvent>,
    user_info: *mut c_void,
) -> *mut CGEvent {
    if user_info.is_null() {
        return event.as_ptr();
    }
    // SAFETY: `user_info` holds the state this module allocated for the tap's lifetime.
    let state = unsafe { &mut *(user_info.cast::<GestureState>()) };
    let phase = match event_type {
        CGEventType::LeftMouseDown => DragPhase::Down,
        CGEventType::LeftMouseDragged => DragPhase::Move,
        CGEventType::LeftMouseUp => DragPhase::Up,
        _ => return event.as_ptr(),
    };
    // SAFETY: the tap hands a live event, read only through the bindings.
    let point = CGEvent::location(Some(unsafe { event.as_ref() }));
    let Some((display_id, offset_x, offset_y)) = display_at(point) else {
        return event.as_ptr();
    };
    if phase == DragPhase::Down {
        state.session.queue.send(SelectionGestureEvent {
            kind: SelectionGestureKind::Press,
            display_id,
            offset_x,
            offset_y,
        });
    }
    // The window server does not report the pointer's image to a tap, so every sample passes the
    // I-beam hint: macOS treats any drag past the threshold as a possible selection.
    let sample = DragSample {
        phase,
        point: PhysicalPoint {
            x: offset_x as i32,
            y: offset_y as i32,
        },
        cursor: CursorShape::IBeam,
    };
    let candidate = state.recognizer.handle(sample);
    if phase == DragPhase::Up && candidate.is_some() {
        state.session.queue.send(SelectionGestureEvent {
            kind: SelectionGestureKind::Candidate,
            display_id,
            offset_x,
            offset_y,
        });
    }
    event.as_ptr()
}

/// Starts a pointer-press tap.
pub(super) fn start_pointer_press(session: Arc<PressSession>) -> Result<Box<dyn FnOnce()>, String> {
    let state = Box::into_raw(Box::new(PressState { session })) as usize;
    start_tap(
        1u64 << CGEventType::LeftMouseDown.0,
        state,
        Some(on_press_event),
        move || {
            // SAFETY: the tap stopped, so the callback can no longer run.
            drop(unsafe { Box::from_raw(state as *mut PressState) });
        },
    )
}

/// Starts a selection-gesture tap.
pub(super) fn start_selection_gesture(
    session: Arc<GestureSession>,
) -> Result<Box<dyn FnOnce()>, String> {
    if !objc2_core_graphics::CGPreflightListenEventAccess() {
        return Err("Input Monitoring is not allowed for this app.".to_owned());
    }
    let threshold = DragThreshold::new(4, 4);
    let state = Box::into_raw(Box::new(GestureState {
        session,
        recognizer: SelectionDragRecognizer::new(threshold),
    })) as usize;
    let mask = (1u64 << CGEventType::LeftMouseDown.0)
        | (1u64 << CGEventType::LeftMouseDragged.0)
        | (1u64 << CGEventType::LeftMouseUp.0);
    start_tap(mask, state, Some(on_gesture_event), move || {
        // SAFETY: the tap stopped, so the callback can no longer run.
        drop(unsafe { Box::from_raw(state as *mut GestureState) });
    })
}

#[cfg(test)]
mod tests {
    use objc2_core_foundation::CGPoint;

    /// A plain `cargo test` process has no window server session, so `CGGetActiveDisplayList`
    /// reports no display there: only the refusal is asserted here. The resolved display and
    /// its offsets are checked in a running app.
    #[test]
    fn a_point_off_every_display_names_none() {
        let bounds = objc2_core_graphics::CGDisplayBounds(objc2_core_graphics::CGMainDisplayID());
        let outside = CGPoint {
            x: bounds.origin.x - 10_000.0,
            y: bounds.origin.y - 10_000.0,
        };
        assert!(super::display_at(outside).is_none());
    }
}
