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
    CGEvent, CGEventField, CGEventTapLocation, CGEventTapOptions, CGEventTapPlacement, CGEventType,
};

use super::{
    CLIPBOARD_SETTLE_POLL, CLIPBOARD_SETTLE_TIMEOUT, DoubleCopyDecision, DoubleCopyEvent,
    DoubleCopyRecognizer, WorkerSession, settle_clipboard_copy,
};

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
fn observe(state: &mut TapState, down: bool) {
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
            CGEventType::KeyDown => observe(state, true),
            CGEventType::KeyUp => observe(state, false),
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
    let (ready, wait) = mpsc::channel::<Result<(), String>>();
    let (stop_tx, stop_rx) = mpsc::channel::<()>();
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
            let _ = ready.send(Ok(()));
            let _ = stop_rx.recv();
            run_loop.stop();
            // SAFETY: the loop stopped, so the callback can no longer run.
            drop(unsafe { Box::from_raw(state) });
        })
        .map_err(|error| format!("Could not start the event tap thread: {error}"))?;

    match wait.recv() {
        Ok(Ok(())) => Ok(Box::new(move || {
            let _ = stop_tx.send(());
            let _ = worker.join();
        })),
        Ok(Err(message)) => Err(message),
        Err(error) => Err(format!("The event tap did not start: {error}")),
    }
}
