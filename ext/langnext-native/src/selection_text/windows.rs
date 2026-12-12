//! Windows selection reader. UI Automation runs on a worker, never on the engine thread.

use std::cell::{Cell, RefCell};
use std::time::{Duration, Instant};

use windows::Win32::Foundation::{HWND, RPC_E_CHANGED_MODE};
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize,
};
use windows::Win32::UI::Accessibility::{
    CUIAutomation8, IUIAutomation2, IUIAutomationElement, IUIAutomationTextPattern,
    IUIAutomationTreeWalker, SupportedTextSelection_None, TextPatternRangeEndpoint_End,
    TextPatternRangeEndpoint_Start, UIA_CONTROLTYPE_ID, UIA_DocumentControlTypeId,
    UIA_E_NOTSUPPORTED, UIA_TextPatternId,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GA_ROOT, GUITHREADINFO, GetAncestor, GetDesktopWindow, GetForegroundWindow, GetGUIThreadInfo,
    GetWindowThreadProcessId,
};
use windows::core::Error;

use super::{SelectionTextResult, SelectionTextStatus};

mod copy;

/// Milliseconds UI Automation may wait for one provider connection.
const CONNECTION_TIMEOUT_MS: u32 = 250;

/// Milliseconds UI Automation may wait for one cross-process transaction.
const TRANSACTION_TIMEOUT_MS: u32 = 250;

/// Time spent between UI Automation calls before the read is given up.
/// An in-flight call cannot be interrupted when this budget ends.
const READ_BUDGET: Duration = Duration::from_millis(750);

/// Chromium can expose more than 20 non-window nodes below the first native handle.
const MAX_ANCESTORS: usize = 32;
const EDIT_CONTEXT_CLASS: &str = "native-edit-context";
const MONACO_EDITOR_CLASS: &str = "monaco-editor";

/// `E_NOINTERFACE`: the element has no TextPattern.
const E_NOINTERFACE: u32 = 0x8000_4002;

/// `E_NOTIMPL`: the provider does not implement TextPattern.
const E_NOTIMPL: u32 = 0x8000_4001;

const TARGET_VERSION: &str = "v1";

enum ApartmentError {
    WrongMode,
    Failed,
}

/// Why one read stopped before it could answer with text.
#[derive(Clone)]
pub(super) struct ReadFailure {
    /// The step that stopped the read, e.g. `focused-element`.
    step: &'static str,
    /// One phrase: an HRESULT, or the check that refused the answer.
    reason: String,
}

impl ReadFailure {
    fn at(step: &'static str, reason: impl Into<String>) -> Self {
        Self {
            step,
            reason: reason.into(),
        }
    }
}

/// One read's time budget and the steps it passed, so the log explains where it stopped.
struct ReadTrace {
    started: Instant,
    /// The step the read is on now.
    step: Cell<&'static str>,
    /// Why the read stopped, once a step refused to answer.
    failure: RefCell<Option<ReadFailure>>,
    copy_sent: Cell<bool>,
}

impl ReadTrace {
    fn new() -> Self {
        Self {
            started: Instant::now(),
            step: Cell::new("start"),
            failure: RefCell::new(None),
            copy_sent: Cell::new(false),
        }
    }

    fn on(&self, step: &'static str) {
        self.step.set(step);
    }

    fn elapsed(&self) -> Duration {
        self.started.elapsed()
    }

    fn ensure_budget(&self) -> Result<(), ReadFailure> {
        if self.elapsed() < READ_BUDGET {
            return Ok(());
        }
        Err(self.fail(ReadFailure::at(
            self.step.get(),
            format!("spent the {}ms budget", READ_BUDGET.as_millis()),
        )))
    }

    /// Records why the read stopped and hands the failure to `?`.
    fn fail(&self, failure: ReadFailure) -> ReadFailure {
        *self.failure.borrow_mut() = Some(failure.clone());
        failure
    }

    fn com(&self, error: &Error) -> ReadFailure {
        self.fail(ReadFailure::at(
            self.step.get(),
            format!(
                "hresult=0x{:08X} {}",
                error.code().0 as u32,
                error.message()
            ),
        ))
    }

    fn unavailable(&self, reason: impl Into<String>) -> SelectionTextResult {
        self.fail(ReadFailure::at(self.step.get(), reason));
        SelectionTextResult::unavailable()
    }

    /// Writes the single line this read leaves in the log. The text itself never reaches it.
    fn report(&self, target: &str, allow_copy_fallback: bool, result: &SelectionTextResult) {
        let elapsed = self.elapsed().as_millis();
        let copy_sent = self.copy_sent.get();
        match result.status {
            SelectionTextStatus::Selected => log::info!(
                "Selection read returned {} characters in {elapsed}ms: target={target} copy_allowed={allow_copy_fallback} copy_sent={copy_sent}",
                result.text.as_ref().map_or(0, |text| text.chars().count()),
            ),
            SelectionTextStatus::NoSelection => log::debug!(
                "Selection read found no selection in {elapsed}ms at {}: target={target} copy_allowed={allow_copy_fallback} copy_sent={copy_sent}",
                self.step.get(),
            ),
            SelectionTextStatus::Stale => log::debug!(
                "Selection read went stale in {elapsed}ms at {}: target={target}",
                self.step.get(),
            ),
            SelectionTextStatus::Unavailable => {
                let failure = self.failure.borrow();
                let (step, reason) = failure
                    .as_ref()
                    .map_or((self.step.get(), "no step reported"), |failure| {
                        (failure.step, failure.reason.as_str())
                    });
                log::warn!(
                    "Selection read could not answer in {elapsed}ms at {step} ({reason}): target={target} copy_allowed={allow_copy_fallback} copy_sent={copy_sent} thread={:?}",
                    std::thread::current().id(),
                );
            }
        }
    }
}

enum CandidateText {
    Unsupported,
    Empty,
    Text(String),
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum FocusKind {
    Standard,
    MonacoEditContext,
    WindowlessDocument,
}

impl FocusKind {
    fn can_copy_empty_range(self, level: usize) -> bool {
        matches!(self, Self::MonacoEditContext) && level == 0
    }
}

/// Keeps this thread in the multithreaded apartment until COM objects from the read are gone.
struct ComApartment;

impl ComApartment {
    fn enter() -> Result<Self, ApartmentError> {
        // SAFETY: this worker has not created COM objects yet. `Drop` releases the apartment
        // only after those objects have been dropped by the caller.
        let started = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        if started == RPC_E_CHANGED_MODE {
            return Err(ApartmentError::WrongMode);
        }
        if started.is_ok() {
            Ok(Self)
        } else {
            Err(ApartmentError::Failed)
        }
    }
}

impl Drop for ComApartment {
    fn drop(&mut self) {
        // SAFETY: every interface created while this guard was alive has already been dropped.
        unsafe { CoUninitialize() };
    }
}

/// Opaque ids of the foreground window and its focused control, or `None` when nothing is in front.
pub(crate) fn snapshot() -> Option<String> {
    // SAFETY: both calls read process-wide window state and do not retain the returned handles.
    let foreground = unsafe { GetForegroundWindow() };
    if foreground.is_invalid() {
        return None;
    }
    let thread_id = unsafe { GetWindowThreadProcessId(foreground, None) };
    if thread_id == 0 {
        return Some(encode_target(foreground, HWND::default()));
    }
    let mut info = GUITHREADINFO {
        cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
        ..GUITHREADINFO::default()
    };
    // SAFETY: `info.cbSize` is set, and the pointer stays valid for the call.
    let focus = match unsafe { GetGUIThreadInfo(thread_id, &mut info) } {
        Ok(()) => info.hwndFocus,
        Err(error) => {
            log::debug!("Could not read the foreground thread's focused window: {error}");
            HWND::default()
        }
    };
    if focus.is_invalid() {
        log::debug!(
            "Foreground window {:x} reports no focused window",
            foreground.0 as usize
        );
    }
    Some(encode_target(foreground, focus))
}

pub(crate) fn is_current(target: &str) -> bool {
    snapshot().as_deref() == Some(target)
}

pub(crate) fn read_target(target: &str, allow_copy_fallback: bool) -> SelectionTextResult {
    let trace = ReadTrace::new();
    let result = read_foreground_target(target, allow_copy_fallback, &trace);
    trace.report(target, allow_copy_fallback, &result);
    result
}

fn read_foreground_target(
    target: &str,
    allow_copy_fallback: bool,
    trace: &ReadTrace,
) -> SelectionTextResult {
    trace.on("current-check");
    if !is_current(target) {
        return SelectionTextResult::stale();
    }
    let Some((foreground, focus)) = decode_target(target) else {
        trace.on("target-id");
        return SelectionTextResult::stale();
    };
    if focus.is_invalid() {
        // `snapshot` found no focused window for the target's thread.
        return keep_current(
            target,
            trace,
            trace.unavailable("the target records no focused window"),
        );
    }

    trace.on("apartment");
    let _apartment = match ComApartment::enter() {
        Ok(apartment) => apartment,
        Err(error) => {
            let reason = match error {
                ApartmentError::WrongMode => "the thread already uses a single-threaded apartment",
                ApartmentError::Failed => "COM could not start on the thread",
            };
            return keep_current(target, trace, trace.unavailable(reason));
        }
    };
    let result = read_focused_selection(target, foreground, trace, allow_copy_fallback)
        .unwrap_or_else(|_| SelectionTextResult::unavailable());
    keep_current(target, trace, result)
}

fn keep_current(
    target: &str,
    trace: &ReadTrace,
    result: SelectionTextResult,
) -> SelectionTextResult {
    if result.status == SelectionTextStatus::Stale || is_current(target) {
        result
    } else {
        trace.on("current-check");
        SelectionTextResult::stale()
    }
}

fn read_focused_selection(
    target: &str,
    foreground: HWND,
    trace: &ReadTrace,
    allow_copy_fallback: bool,
) -> Result<SelectionTextResult, ReadFailure> {
    trace.ensure_budget()?;
    trace.on("automation");
    // SAFETY: `CUIAutomation8` is the in-process UI Automation class, created on this MTA worker.
    let automation: IUIAutomation2 = unsafe {
        CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)
            .map_err(|error| trace.com(&error))?
    };
    trace.on("timeouts");
    // SAFETY: these setters only change this client's timeouts and focus behavior.
    unsafe {
        automation
            .SetConnectionTimeout(CONNECTION_TIMEOUT_MS)
            .map_err(|error| trace.com(&error))?;
        automation
            .SetTransactionTimeout(TRANSACTION_TIMEOUT_MS)
            .map_err(|error| trace.com(&error))?;
        // A selection read must not move the user's focus to another control.
        automation
            .SetAutoSetFocus(false)
            .map_err(|error| trace.com(&error))?;
    }
    trace.ensure_budget()?;
    trace.on("focused-element");
    // SAFETY: `GetFocusedElement` and `RawViewWalker` borrow this automation client.
    let focused = unsafe { automation.GetFocusedElement() }.map_err(|error| trace.com(&error))?;
    trace.on("protected-check");
    // A protected focused control ends the read before any ancestor is considered.
    if is_protected(&focused, trace)? {
        return Ok(trace.unavailable("the focused control is protected"));
    }
    trace.on("walker");
    let walker = unsafe { automation.RawViewWalker() }.map_err(|error| trace.com(&error))?;
    let Some(kind) = foreground_focus_kind(
        &automation,
        &walker,
        &focused,
        foreground,
        trace,
        allow_copy_fallback,
    )?
    else {
        return Ok(trace.unavailable(format!(
            "no native window of the foreground belongs to the focused control; {}",
            describe_element(&focused)
        )));
    };
    let try_copy = || {
        trace.on("copy-fallback");
        trace.ensure_budget()?;
        copy::read(
            target,
            foreground,
            kind == FocusKind::MonacoEditContext,
            trace,
            || Ok(focus_matches(&automation, &focused, trace)? && !is_protected(&focused, trace)?),
        )
    };

    let mut candidate = clone_element(&focused)?;
    let mut examined = 0;
    for level in 0..=MAX_ANCESTORS {
        trace.ensure_budget()?;
        if level > 0 {
            let Some(parent) = parent_element(&automation, &walker, &candidate, trace)? else {
                break;
            };
            candidate = parent;
        }
        if above_foreground(&candidate, foreground, trace)? {
            break;
        }
        examined += 1;
        trace.on("protected-check");
        if is_protected(&candidate, trace)? {
            return Ok(trace.unavailable("a candidate above the selection is protected"));
        }
        match selection_text(&candidate, trace)? {
            CandidateText::Unsupported => {}
            // Monaco's hidden input has its own range, which does not represent the editor selection.
            CandidateText::Empty if kind.can_copy_empty_range(level) => return try_copy(),
            CandidateText::Empty => {
                // A control can expose a text pattern whose selection is empty while the
                // application still holds one: a terminal keeps its selection out of the
                // hidden input that has the caret. The copy is the second look here.
                let result = if allow_copy_fallback {
                    copied_or_empty(try_copy()?)
                } else {
                    SelectionTextResult::no_selection()
                };
                return confirm_focus(&automation, &focused, trace, result);
            }
            CandidateText::Text(text) => {
                return confirm_focus(
                    &automation,
                    &focused,
                    trace,
                    SelectionTextResult::selected(text),
                );
            }
        }
        if kind == FocusKind::WindowlessDocument
            || at_foreground_root(&candidate, foreground, trace)?
        {
            if allow_copy_fallback {
                return try_copy();
            }
            break;
        }
    }
    Ok(trace.unavailable(format!(
        "no candidate of {examined} level(s) offered a selection; {}",
        describe_element(&focused)
    )))
}

/// Keeps the empty answer when the simulated copy found nothing: the control still has no selection.
fn copied_or_empty(copied: SelectionTextResult) -> SelectionTextResult {
    match copied.status {
        SelectionTextStatus::Selected | SelectionTextStatus::Stale => copied,
        _ => SelectionTextResult::no_selection(),
    }
}

fn foreground_focus_kind(
    automation: &IUIAutomation2,
    walker: &IUIAutomationTreeWalker,
    start: &IUIAutomationElement,
    foreground: HWND,
    trace: &ReadTrace,
    allow_copy_fallback: bool,
) -> Result<Option<FocusKind>, ReadFailure> {
    let identify_editor = allow_copy_fallback && has_class(start, EDIT_CONTEXT_CLASS);
    let mut kind = FocusKind::Standard;
    let mut current = start.clone();
    trace.on("focus-kind-walk");
    for level in 0..=MAX_ANCESTORS {
        trace.ensure_budget()?;
        if identify_editor
            && matches!(kind, FocusKind::Standard)
            && level > 0
            && has_class(&current, MONACO_EDITOR_CLASS)
        {
            kind = FocusKind::MonacoEditContext;
        }
        if let Some(hwnd) = native_hwnd(&current, trace)? {
            // The desktop is the end of the UIA tree, not the document's host.
            // SAFETY: GetDesktopWindow returns a borrowed system handle.
            if hwnd == unsafe { GetDesktopWindow() } {
                break;
            }
            let root = window_root(hwnd);
            if root != foreground {
                log::debug!(
                    "Selection focus has another root: depth={level} hwnd={:x} root={:x}",
                    hwnd.0 as usize,
                    root.0 as usize
                );
                trace.on("foreign-window");
                return Ok(None);
            }
            return Ok(Some(kind));
        }
        if level == MAX_ANCESTORS {
            break;
        }
        let Some(parent) = parent_element(automation, walker, &current, trace)? else {
            break;
        };
        current = parent;
    }
    // A windowless document may expose its own selection, but its ancestors are
    // not verified candidates. Never use this path after a foreign window match.
    trace.ensure_budget()?;
    trace.on("windowless-document");
    let pid = window_process(foreground);
    // SAFETY: these calls only read properties of the focused UIA element.
    let accepted = unsafe {
        accept_windowless_document(
            start
                .CurrentControlType()
                .map_err(|error| trace.com(&error))?,
            start
                .CurrentHasKeyboardFocus()
                .map_err(|error| trace.com(&error))?
                .as_bool(),
            start
                .CurrentProcessId()
                .map_err(|error| trace.com(&error))?,
            pid,
        )
    };
    log::debug!("Selection focus has no host window: document_accepted={accepted}");
    Ok(accepted.then_some(FocusKind::WindowlessDocument))
}

fn accept_windowless_document(
    control: UIA_CONTROLTYPE_ID,
    has_keyboard_focus: bool,
    process: i32,
    foreground_process: u32,
) -> bool {
    control == UIA_DocumentControlTypeId
        && has_keyboard_focus
        && foreground_process != 0
        && u32::try_from(process) == Ok(foreground_process)
}

/// Names the focused element for the log: class, control type, and name length, never its text.
fn describe_element(element: &IUIAutomationElement) -> String {
    // SAFETY: each call reads one current property of this element and keeps nothing.
    let class = unsafe { element.CurrentClassName() }
        .map_or_else(|_| "?".to_owned(), |class| class.to_string());
    let control = unsafe { element.CurrentControlType() }
        .map_or_else(|_| "?".to_owned(), |kind| kind.0.to_string());
    let name_length =
        unsafe { element.CurrentName() }.map_or(0, |name| name.to_string().chars().count());
    format!("focused class={class} control={control} name_len={name_length}")
}

fn has_class(element: &IUIAutomationElement, name: &str) -> bool {
    // SAFETY: reads only the class of this UI Automation element.
    unsafe { element.CurrentClassName() }.is_ok_and(|classes| {
        classes
            .to_string()
            .split_ascii_whitespace()
            .any(|class| class == name)
    })
}

fn confirm_focus(
    automation: &IUIAutomation2,
    initial: &IUIAutomationElement,
    trace: &ReadTrace,
    result: SelectionTextResult,
) -> Result<SelectionTextResult, ReadFailure> {
    trace.ensure_budget()?;
    if focus_matches(automation, initial, trace)? {
        Ok(result)
    } else {
        trace.on("focus-confirm");
        Ok(SelectionTextResult::stale())
    }
}

fn focus_matches(
    automation: &IUIAutomation2,
    initial: &IUIAutomationElement,
    trace: &ReadTrace,
) -> Result<bool, ReadFailure> {
    trace.on("focus-compare");
    // SAFETY: both elements come from this same automation client.
    let current = unsafe { automation.GetFocusedElement() }.map_err(|error| trace.com(&error))?;
    let same = unsafe { automation.CompareElements(initial, &current) }
        .map_err(|error| trace.com(&error))?;
    Ok(same.as_bool())
}

fn selection_text(
    element: &IUIAutomationElement,
    trace: &ReadTrace,
) -> Result<CandidateText, ReadFailure> {
    trace.ensure_budget()?;
    trace.on("text-pattern");
    // SAFETY: asks this element for its current TextPattern, if it has one.
    let pattern =
        match unsafe { element.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId) }
        {
            Ok(pattern) => pattern,
            Err(error) if pattern_is_missing(&error) => return Ok(CandidateText::Unsupported),
            Err(error) => return Err(trace.com(&error)),
        };
    trace.ensure_budget()?;
    trace.on("selection-ranges");
    // SAFETY: `GetSelection` returns only the selected ranges, never the whole document.
    let ranges = match unsafe { pattern.GetSelection() } {
        Ok(ranges) => ranges,
        Err(error) if pattern_is_missing(&error) => {
            return if lacks_text_selection(&pattern, trace)? {
                Ok(CandidateText::Unsupported)
            } else {
                Err(trace.com(&error))
            };
        }
        Err(error) => return Err(trace.com(&error)),
    };
    trace.on("range-count");
    let length = unsafe { ranges.Length() }.map_err(|error| trace.com(&error))?;
    if length <= 0 {
        return if lacks_text_selection(&pattern, trace)? {
            Ok(CandidateText::Unsupported)
        } else {
            Ok(CandidateText::Empty)
        };
    }

    let mut parts = Vec::new();
    for index in 0..length {
        trace.ensure_budget()?;
        trace.on("range-text");
        // SAFETY: `index` is inside the range array returned above.
        let range = unsafe { ranges.GetElement(index) }.map_err(|error| trace.com(&error))?;
        let collapsed = unsafe {
            range.CompareEndpoints(
                TextPatternRangeEndpoint_Start,
                &range,
                TextPatternRangeEndpoint_End,
            )
        }
        .map_err(|error| trace.com(&error))?;
        if collapsed == 0 {
            continue;
        }
        // SAFETY: `-1` asks the provider for the whole range. Failure discards every part.
        let raw = unsafe { range.GetText(-1) }.map_err(|error| trace.com(&error))?;
        let text = String::from_utf16(&raw)
            .map_err(|error| trace.fail(ReadFailure::at("range-text", error.to_string())))?;
        if !text.is_empty() {
            parts.push(text);
        }
    }

    let text = parts.join("\n");
    if text.chars().all(char::is_whitespace) {
        Ok(CandidateText::Empty)
    } else {
        Ok(CandidateText::Text(text))
    }
}

fn lacks_text_selection(
    pattern: &IUIAutomationTextPattern,
    trace: &ReadTrace,
) -> Result<bool, ReadFailure> {
    trace.ensure_budget()?;
    trace.on("selection-support");
    // SAFETY: queries the selection capabilities of this text pattern.
    unsafe { pattern.SupportedTextSelection() }
        .map(|support| support == SupportedTextSelection_None)
        .map_err(|error| trace.com(&error))
}

fn is_protected(element: &IUIAutomationElement, trace: &ReadTrace) -> Result<bool, ReadFailure> {
    // SAFETY: reads the password flag and does not retrieve the control's text.
    match unsafe { element.CurrentIsPassword() } {
        Ok(value) => Ok(value.as_bool()),
        Err(error) => Err(trace.com(&error)),
    }
}

fn parent_element(
    automation: &IUIAutomation2,
    walker: &IUIAutomationTreeWalker,
    element: &IUIAutomationElement,
    trace: &ReadTrace,
) -> Result<Option<IUIAutomationElement>, ReadFailure> {
    trace.ensure_budget()?;
    trace.on("parent-walk");
    // SAFETY: the raw walker returns the parent without crossing into another tree view.
    let parent = match unsafe { walker.GetParentElement(element) } {
        Ok(parent) => parent,
        Err(error) => return Err(trace.com(&error)),
    };
    let same = unsafe { automation.CompareElements(element, &parent) }
        .map_err(|error| trace.com(&error))?;
    if same.as_bool() {
        Ok(None)
    } else {
        Ok(Some(parent))
    }
}

fn above_foreground(
    element: &IUIAutomationElement,
    foreground: HWND,
    trace: &ReadTrace,
) -> Result<bool, ReadFailure> {
    Ok(match native_hwnd(element, trace)? {
        Some(hwnd) => window_root(hwnd) != foreground,
        None => false,
    })
}

fn at_foreground_root(
    element: &IUIAutomationElement,
    foreground: HWND,
    trace: &ReadTrace,
) -> Result<bool, ReadFailure> {
    Ok(native_hwnd(element, trace)? == Some(foreground))
}

fn native_hwnd(
    element: &IUIAutomationElement,
    trace: &ReadTrace,
) -> Result<Option<HWND>, ReadFailure> {
    trace.on("native-window");
    // SAFETY: reads the native window id and does not use it after this check.
    let hwnd = unsafe { element.CurrentNativeWindowHandle() }.map_err(|error| trace.com(&error))?;
    if hwnd.is_invalid() {
        Ok(None)
    } else {
        Ok(Some(hwnd))
    }
}

fn window_process(window: HWND) -> u32 {
    if window.is_invalid() {
        return 0;
    }
    let mut pid = 0;
    // SAFETY: `pid` is writable, and Win32 checks the window handle.
    unsafe { GetWindowThreadProcessId(window, Some(&mut pid)) };
    pid
}

fn window_root(hwnd: HWND) -> HWND {
    // SAFETY: `GA_ROOT` only queries the ancestor of a window id already read from UI Automation.
    let root = unsafe { GetAncestor(hwnd, GA_ROOT) };
    if root.is_invalid() { hwnd } else { root }
}

fn clone_element(element: &IUIAutomationElement) -> Result<IUIAutomationElement, ReadFailure> {
    Ok(element.clone())
}

fn pattern_is_missing(error: &Error) -> bool {
    let code = error.code().0 as u32;
    // windows-rs returns an empty error when UI Automation leaves the interface null.
    error.code() == Error::empty().code()
        || code == UIA_E_NOTSUPPORTED
        || code == E_NOINTERFACE
        || code == E_NOTIMPL
}

fn encode_target(foreground: HWND, focus: HWND) -> String {
    format!(
        "{TARGET_VERSION}:{:x}:{:x}",
        foreground.0 as usize, focus.0 as usize
    )
}

fn decode_target(target: &str) -> Option<(HWND, HWND)> {
    let mut parts = target.split(':');
    if parts.next() != Some(TARGET_VERSION) {
        return None;
    }
    let foreground = usize::from_str_radix(parts.next()?, 16).ok()?;
    let focus = usize::from_str_radix(parts.next()?, 16).ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((hwnd_from_bits(foreground), hwnd_from_bits(focus)))
}

fn hwnd_from_bits(value: usize) -> HWND {
    HWND(value as *mut core::ffi::c_void)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_windowless_document_requires_keyboard_focus_in_the_foreground_process() {
        let document = UIA_DocumentControlTypeId;
        assert!(accept_windowless_document(document, true, 42, 42));
        assert!(!accept_windowless_document(document, false, 42, 42));
        assert!(!accept_windowless_document(document, true, 43, 42));
        assert!(!accept_windowless_document(document, true, 0, 0));
        assert!(!accept_windowless_document(
            windows::Win32::UI::Accessibility::UIA_EditControlTypeId,
            true,
            42,
            42,
        ));
    }
}
