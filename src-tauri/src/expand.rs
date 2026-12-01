//! System-wide `;trigger` expansion in any app on Windows and Linux (Wayland & X11).
//!
//! - Watches keystrokes passively: Windows uses a low-level keyboard hook (`WH_KEYBOARD_LL` + `ToUnicodeEx`,
//!   which follows any OS keyboard layout natively); Linux reads keyboard devices from `/dev/input/event*` via
//!   `evdev` + `poll` (works on both Wayland and X11 without compositor hooks, and adapts to QWERTY, QWERTZ
//!   such as Bosnian/Croatian/German, and AZERTY).
//! - Typing `;trigger` + Space in another app checks explicit `;trigger` entries across all copyable collections:
//!   - **One exact match with no interactive `{{blanks}}`**: erases `;trigger `, fills `{{today}}`/`{{clipboard}}`,
//!     pastes the expanded text (`Ctrl+V`, or `Ctrl+Shift+V` in Linux terminals), and restores the previous clipboard.
//!   - **Multiple `## heading` versions or interactive `{{blanks}}`**: erases `;trigger ` and opens the Quick Bar
//!     pre-filtered to `;trigger` so you can pick the version or fill the blanks and press `Ctrl Enter` to paste.
//! - Skips Petrel's own windows (handled natively by CodeMirror with inline completion and blanks), ignores
//!   synthetic injected keys, respects Tray › Pause hotkeys, and can be toggled in Settings › Keys.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use petrel_core::triggers::{self, TriggerEntry};
use tauri::{AppHandle, Manager};

use crate::AppState;

/// Setting key: absent or `"1"` means on, `"0"` means off.
pub const SETTING_KEY: &str = "ui.global_triggers";
/// Clear the rolling key buffer after this much silence so stray earlier text never joins a trigger.
const IDLE_RESET: Duration = Duration::from_secs(3);
/// Wait briefly after pasting before restoring the previous clipboard so slow target apps finish reading it.
const RESTORE_DELAY: Duration = Duration::from_millis(350);
/// Minimum spacing between two global trigger pastes so key bounce or duplicate events can never double-paste.
const PASTE_COOLDOWN_MS: u64 = 250;

/// True while Petrel itself is injecting backspaces/Ctrl+V so our own listener ignores synthetic keys.
static INJECTING: AtomicBool = AtomicBool::new(false);
/// Bumped after any expansion or popup close so the key buffer immediately resets to a clean word boundary.
static RESET_GEN: AtomicU64 = AtomicU64::new(0);
/// Monotonic id for each trigger popup opening, preventing duplicate completion pastes.
static NEXT_SEQ: AtomicU64 = AtomicU64::new(1);
/// Last popup `seq` already pasted or dismissed.
static CONSUMED_SEQ: AtomicU64 = AtomicU64::new(0);
/// Epoch ms of the most recent injected paste.
static LAST_PASTE_MS: AtomicU64 = AtomicU64::new(0);

fn bump_reset_gen() {
    RESET_GEN.fetch_add(1, Ordering::SeqCst);
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

/// Claims a global paste slot; returns `false` if another paste already fired within `PASTE_COOLDOWN_MS`.
fn claim_paste_slot() -> bool {
    let now = now_ms();
    let prev = LAST_PASTE_MS.load(Ordering::SeqCst);
    if now.saturating_sub(prev) < PASTE_COOLDOWN_MS {
        return false;
    }
    LAST_PASTE_MS.compare_exchange(prev, now, Ordering::SeqCst, Ordering::SeqCst).is_ok()
}

struct InjectGuard;

impl InjectGuard {
    fn acquire() -> Self {
        INJECTING.store(true, Ordering::SeqCst);
        Self
    }
}

impl Drop for InjectGuard {
    fn drop(&mut self) {
        // Brief cooldown so trailing events already queued in evdev/Win32 are discarded.
        std::thread::sleep(Duration::from_millis(40));
        INJECTING.store(false, Ordering::SeqCst);
        bump_reset_gen();
    }
}

#[derive(Clone, Debug, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TriggerStatus {
    pub enabled: bool,
    pub active: bool,
    pub count: usize,
    pub hint: Option<String>,
    pub setup_command: Option<String>,
}

/// One selectable option in the compact cursor-anchored trigger popup.
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TriggerPopupItem {
    pub note_id: i64,
    pub path: String,
    pub title: String,
    pub version: Option<String>,
    pub body: String,
}

/// Data handed to the compact trigger popup when a multi-version or blanked global `;trigger` fires.
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TriggerPopupPayload {
    pub seq: u64,
    pub trigger: String,
    pub items: Vec<TriggerPopupItem>,
    pub shift: bool,
    pub app: Option<String>,
}

/// Where and how large the compact trigger popup should open.
#[derive(Clone, Copy, Debug)]
pub struct PopupPlacement {
    pub pos: Option<(i32, i32)>,
    pub width: u32,
    pub height: u32,
}

impl Default for PopupPlacement {
    fn default() -> Self {
        Self { pos: None, width: 360, height: 240 }
    }
}

/// Managed state for the global trigger expander.
pub struct State {
    entries: Arc<RwLock<Vec<TriggerEntry>>>,
    inner: Mutex<Inner>,
    popup: Mutex<Option<TriggerPopupPayload>>,
    placement: Mutex<PopupPlacement>,
}

struct Inner {
    enabled: bool,
    active: bool,
    hint: Option<String>,
    setup_command: Option<String>,
    stop: Option<platform::StopHandle>,
}

impl Default for State {
    fn default() -> Self {
        Self {
            entries: Arc::new(RwLock::new(Vec::new())),
            inner: Mutex::new(Inner {
                enabled: true,
                active: false,
                hint: None,
                setup_command: None,
                stop: None,
            }),
            popup: Mutex::new(None),
            placement: Mutex::new(PopupPlacement::default()),
        }
    }
}

/// Abstract keystroke fed into `KeyBuffer` by the platform listener.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KeyEvent {
    Char(char),
    Space,
    Backspace,
    Reset,
}

/// Result when a `;trigger` + Space boundary is observed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Fired {
    pub trigger: String,
    /// Number of characters to erase with Backspace (`;` + trigger chars + trailing space).
    pub chars_to_erase: usize,
}

/// Pure rolling key buffer: detects `;trigger` + Space at a word boundary, never persists anything.
pub struct KeyBuffer {
    at_boundary: bool,
    armed: bool,
    typed: String,
    last_at: Option<Instant>,
}

impl Default for KeyBuffer {
    fn default() -> Self {
        Self { at_boundary: true, armed: false, typed: String::new(), last_at: None }
    }
}

fn is_boundary_char(c: char) -> bool {
    c.is_whitespace() || matches!(c, '(' | '[' | '{' | '"' | '\'')
}

impl KeyBuffer {
    pub fn reset(&mut self) {
        self.at_boundary = true;
        self.armed = false;
        self.typed.clear();
    }

    pub fn push(&mut self, ev: KeyEvent, now: Instant) -> Option<Fired> {
        if let Some(prev) = self.last_at {
            if now.saturating_duration_since(prev) > IDLE_RESET {
                self.reset();
            }
        }
        self.last_at = Some(now);

        match ev {
            KeyEvent::Reset => {
                self.reset();
                None
            }
            KeyEvent::Backspace => {
                if self.armed {
                    if self.typed.pop().is_none() {
                        // Backspaced the `;` itself; back at a boundary.
                        self.armed = false;
                        self.at_boundary = true;
                    }
                } else {
                    // Backspacing to clear a word/field leaves us ready for a fresh `;trigger`.
                    self.at_boundary = true;
                }
                None
            }
            KeyEvent::Space => {
                if self.armed && !self.typed.is_empty() {
                    let trigger = std::mem::take(&mut self.typed);
                    let chars_to_erase = trigger.chars().count() + 2;
                    self.armed = false;
                    self.at_boundary = true;
                    Some(Fired { trigger, chars_to_erase })
                } else {
                    self.reset();
                    None
                }
            }
            KeyEvent::Char(';') => {
                if self.at_boundary {
                    self.armed = true;
                    self.typed.clear();
                    self.at_boundary = false;
                } else {
                    self.armed = false;
                    self.typed.clear();
                    self.at_boundary = false;
                }
                None
            }
            KeyEvent::Char(c) => {
                if self.armed {
                    if (c.is_alphanumeric() || c == '_' || c == '-') && self.typed.chars().count() < 24 {
                        self.typed.push(c);
                    } else {
                        self.armed = false;
                        self.typed.clear();
                        self.at_boundary = is_boundary_char(c);
                    }
                } else {
                    self.at_boundary = is_boundary_char(c);
                }
                None
            }
        }
    }
}

/// Initializes the trigger index and starts the system-wide listener if enabled in settings.
pub fn init(app: &AppHandle) {
    refresh(app);
    let enabled = app
        .state::<AppState>()
        .store
        .lock()
        .ok()
        .and_then(|s| s.setting(SETTING_KEY).ok().flatten())
        .is_none_or(|v| v != "0");
    apply_enabled(app, enabled);
}

/// Rebuilds the in-memory trigger index from the store (non-blocking, off the caller thread).
pub fn refresh(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let Some(state) = app.try_state::<AppState>() else { return };
        let Some(exp) = app.try_state::<State>() else { return };
        let list = {
            let Ok(store) = state.store.lock() else { return };
            triggers::index(&store).unwrap_or_default()
        };
        if let Ok(mut guard) = exp.entries.write() {
            *guard = list;
        };
    });
}

/// Turns system-wide trigger expansion on or off and persists the preference.
pub fn set_enabled(app: &AppHandle, on: bool) -> Result<TriggerStatus, String> {
    {
        let state = app.state::<AppState>();
        let store = state.store.lock().map_err(|_| "store lock poisoned".to_string())?;
        store.set_setting(SETTING_KEY, if on { "1" } else { "0" }).map_err(|e| format!("{e:#}"))?;
    }
    apply_enabled(app, on);
    Ok(status(app))
}

/// Current status of system-wide trigger expansion, for Settings.
pub fn status(app: &AppHandle) -> TriggerStatus {
    let Some(exp) = app.try_state::<State>() else {
        return TriggerStatus::default();
    };
    let count = exp.entries.read().map(|es| es.iter().filter(|e| e.explicit).count()).unwrap_or(0);
    let Ok(inner) = exp.inner.lock() else {
        return TriggerStatus::default();
    };
    TriggerStatus {
        enabled: inner.enabled,
        active: inner.active,
        count,
        hint: inner.hint.clone(),
        setup_command: inner.setup_command.clone(),
    }
}

fn apply_enabled(app: &AppHandle, on: bool) {
    let Some(exp) = app.try_state::<State>() else { return };
    let Ok(mut inner) = exp.inner.lock() else { return };
    if let Some(stop) = inner.stop.take() {
        stop.stop();
    }
    inner.enabled = on;
    inner.active = false;
    inner.hint = None;
    inner.setup_command = None;
    if !on {
        return;
    }
    let entries = Arc::clone(&exp.entries);
    match platform::start(app.clone(), entries) {
        Ok(started) => {
            inner.active = true;
            inner.hint = started.hint;
            inner.setup_command = started.setup_command;
            inner.stop = Some(started.stop);
        }
        Err(err) => {
            log::warn!("global triggers inactive: {}", err.hint);
            inner.active = false;
            inner.hint = Some(err.hint);
            inner.setup_command = err.setup_command;
        }
    }
}

/// Fast in-process check: true when any of Petrel's own windows currently holds keyboard focus.
fn any_petrel_window_focused(app: &AppHandle) -> bool {
    app.webview_windows().values().any(|w| w.is_focused().unwrap_or(false))
}

/// True when any of Petrel's own windows currently holds keyboard focus (with OS fallback).
fn petrel_focused(app: &AppHandle) -> bool {
    any_petrel_window_focused(app) || platform::front_is_petrel()
}

/// Called by the platform worker thread whenever `KeyBuffer` emits a `Fired` trigger.
fn handle_fired(app: &AppHandle, entries: &Arc<RwLock<Vec<TriggerEntry>>>, fired: Fired) {
    let Some(state) = app.try_state::<AppState>() else { return };
    if state.hotkey.lock().map(|h| h.paused).unwrap_or(false) {
        return;
    }
    if petrel_focused(app) {
        return;
    }
    let matched: Vec<TriggerEntry> = {
        let Ok(guard) = entries.read() else { return };
        triggers::resolve_exact(&guard, &fired.trigger).into_iter().cloned().collect()
    };
    if matched.is_empty() {
        return;
    }

    // Single unique match with no interactive blanks: erase `;trigger ` and paste directly in place.
    if matched.len() == 1 && !triggers::has_interactive_blanks(&matched[0].body) {
        if !claim_paste_slot() {
            return;
        }
        let entry = &matched[0];
        let _guard = InjectGuard::acquire();
        let prev_clip = read_clipboard(app);
        let expanded = triggers::fill_auto(&entry.body, prev_clip.as_deref().unwrap_or(""));
        if let Err(e) = write_clipboard(app, &expanded) {
            log::warn!("global trigger clipboard write failed: {e}");
            return;
        }
        let shift = platform::front_is_terminal();
        if let Err(e) = platform::erase_and_paste(fired.chars_to_erase, shift) {
            log::warn!("global trigger paste failed: {e}");
            return;
        }
        if let Ok(mut store) = state.store.lock() {
            let _ = store.record_copy(entry.note_id, platform::front_app().as_deref());
        }
        if let Some(prev) = prev_clip {
            let app_clone = app.clone();
            let sent_text = expanded;
            std::thread::spawn(move || {
                std::thread::sleep(RESTORE_DELAY);
                if read_clipboard(&app_clone).as_deref() == Some(sent_text.as_str()) {
                    let _ = write_clipboard(&app_clone, &prev);
                }
            });
        }
        return;
    }

    // Multiple `##` versions or interactive `{{blanks}}`: compute cursor position while the target app still has
    // focus, erase `;trigger `, and open the compact trigger popup right next to the cursor.
    let shift = platform::front_is_terminal();
    let app_name = platform::front_app();
    let any_blanks = matched.iter().any(|e| triggers::has_interactive_blanks(&e.body));
    let (width, height) = popup_dimensions(matched.len(), any_blanks);
    let pos = platform::cursor_popup_pos(width, height);
    let seq = NEXT_SEQ.fetch_add(1, Ordering::SeqCst);
    let payload = TriggerPopupPayload {
        seq,
        trigger: fired.trigger.clone(),
        items: matched
            .into_iter()
            .map(|e| TriggerPopupItem {
                note_id: e.note_id,
                path: e.path,
                title: e.title,
                version: e.version,
                body: e.body,
            })
            .collect(),
        shift,
        app: app_name,
    };
    if let Some(exp) = app.try_state::<State>() {
        if let Ok(mut slot) = exp.popup.lock() {
            *slot = Some(payload.clone());
        }
        if let Ok(mut place) = exp.placement.lock() {
            *place = PopupPlacement { pos, width, height };
        }
    }
    {
        let _guard = InjectGuard::acquire();
        if let Err(e) = platform::erase_only(fired.chars_to_erase) {
            log::warn!("global trigger erase failed: {e}");
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        crate::open_trigger_popup(&handle, payload);
    });
}

fn popup_dimensions(count: usize, any_blanks: bool) -> (u32, u32) {
    if any_blanks {
        let h = if count > 1 { 240 } else { 196 };
        (356, h)
    } else {
        // Minimal option list: slim top line + ~42px per row + compact padding, no footer bar.
        let rows = count.clamp(2, 7) as u32;
        (300, (34 + rows * 42 + 8).clamp(112, 360))
    }
}

/// Returns the current payload for the compact trigger popup.
pub fn popup_payload(app: &AppHandle) -> Option<TriggerPopupPayload> {
    app.try_state::<State>()?.popup.lock().ok()?.clone()
}

/// Returns the computed cursor placement and size for the compact trigger popup.
pub fn popup_placement(app: &AppHandle) -> PopupPlacement {
    app.try_state::<State>().and_then(|s| s.placement.lock().ok().map(|p| *p)).unwrap_or_default()
}

/// Updates the trigger popup's exact measured content size (and resizes immediately if already on screen).
pub fn resize_popup(app: &AppHandle, width: u32, height: u32) {
    let w = width.clamp(240, 420);
    let h = height.clamp(76, 380);
    if let Some(exp) = app.try_state::<State>() {
        if let Ok(mut place) = exp.placement.lock() {
            place.width = w;
            place.height = h;
        }
    }
    if let Some(win) = app.get_webview_window("trigger") {
        if win.is_visible().unwrap_or(false) {
            let _ = win.set_size(tauri::LogicalSize::new(w as f64, h as f64));
            crate::arrange(&win);
        }
    }
}

/// Clears any pending popup payload, hides the trigger popup window, and resets the key buffer.
pub fn dismiss_popup(app: &AppHandle) {
    if let Some(exp) = app.try_state::<State>() {
        if let Ok(mut slot) = exp.popup.lock() {
            *slot = None;
        }
    }
    crate::warm::hide(app, "trigger");
    bump_reset_gen();
}

/// Hides the compact trigger popup, waits briefly for the previous app to regain focus, pastes `text` directly
/// into it, records the copy, and restores the user's previous clipboard. Guarded by a one-shot `seq` token
/// and paste cooldown so a single selection can never paste twice.
pub async fn complete_popup(
    app: AppHandle,
    seq: u64,
    text: String,
    note_id: i64,
    shift: bool,
    front_app: Option<String>,
) -> Result<(), String> {
    if seq == 0 || CONSUMED_SEQ.swap(seq, Ordering::SeqCst) == seq {
        return Ok(());
    }
    if let Some(exp) = app.try_state::<State>() {
        if let Ok(mut slot) = exp.popup.lock() {
            *slot = None;
        }
    }
    crate::warm::hide(&app, "trigger");
    if !claim_paste_slot() {
        bump_reset_gen();
        return Ok(());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = InjectGuard::acquire();
        let prev_clip = read_clipboard(&app);
        write_clipboard(&app, &text)?;
        // Let the window manager restore focus to the app where `;trigger ` was typed.
        std::thread::sleep(Duration::from_millis(140));
        platform::paste_only(shift)?;
        if let Some(state) = app.try_state::<AppState>() {
            if let Ok(mut store) = state.store.lock() {
                let _ = store.record_copy(note_id, front_app.as_deref());
            }
        }
        if let Some(prev) = prev_clip {
            let app_clone = app.clone();
            let sent_text = text;
            std::thread::spawn(move || {
                std::thread::sleep(RESTORE_DELAY);
                if read_clipboard(&app_clone).as_deref() == Some(sent_text.as_str()) {
                    let _ = write_clipboard(&app_clone, &prev);
                }
            });
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn read_clipboard(app: &AppHandle) -> Option<String> {
    let state = app.state::<AppState>();
    let mut slot = state.clipboard.lock().ok()?;
    if slot.is_none() {
        *slot = arboard::Clipboard::new().ok();
    }
    slot.as_mut()?.get_text().ok()
}

fn write_clipboard(app: &AppHandle, text: &str) -> Result<(), String> {
    let state = app.state::<AppState>();
    let mut slot = state.clipboard.lock().map_err(|_| "clipboard lock poisoned".to_string())?;
    if slot.is_none() {
        *slot = Some(arboard::Clipboard::new().map_err(|e| format!("no clipboard: {e}"))?);
    }
    let cb = slot.as_mut().expect("just set");
    cb.set_text(text).map_err(|e| {
        *slot = None;
        format!("clipboard: {e}")
    })
}

struct Started {
    stop: platform::StopHandle,
    hint: Option<String>,
    setup_command: Option<String>,
}

struct StartError {
    hint: String,
    setup_command: Option<String>,
}

// ============================================================================================================
// Windows implementation: WH_KEYBOARD_LL + ToUnicodeEx + SendInput
// ============================================================================================================
#[cfg(windows)]
mod platform {
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::{mpsc, Arc, Mutex, OnceLock, RwLock};
    use std::time::{Duration, Instant};

    use petrel_core::triggers::TriggerEntry;
    use tauri::AppHandle;
    use windows::Win32::Foundation::{LPARAM, LRESULT, POINT, WPARAM};
    use windows::Win32::Graphics::Gdi::{
        ClientToScreen, GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, GetKeyboardLayout, GetKeyboardState, SendInput, ToUnicodeEx, INPUT, INPUT_0,
        INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP, VIRTUAL_KEY, VK_BACK, VK_CAPITAL,
        VK_CONTROL, VK_DELETE, VK_DOWN, VK_END, VK_ESCAPE, VK_HOME, VK_LEFT, VK_LWIN, VK_MENU, VK_NEXT,
        VK_PRIOR, VK_RETURN, VK_RIGHT, VK_RWIN, VK_SHIFT, VK_SPACE, VK_TAB, VK_UP,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, DispatchMessageW, GetCursorPos, GetForegroundWindow, GetGUIThreadInfo, GetMessageW,
        GetWindowThreadProcessId, PostThreadMessageW, SetWindowsHookExW, TranslateMessage,
        UnhookWindowsHookEx, GUITHREADINFO, KBDLLHOOKSTRUCT, LLKHF_INJECTED, MSG, WH_KEYBOARD_LL, WM_KEYDOWN,
        WM_QUIT, WM_SYSKEYDOWN,
    };

    use super::{
        handle_fired, petrel_focused, KeyBuffer, KeyEvent, StartError, Started, INJECTING, RESET_GEN,
    };

    static HOOK_TX: OnceLock<Mutex<Option<mpsc::Sender<KeyEvent>>>> = OnceLock::new();

    pub struct StopHandle {
        thread_id: Arc<AtomicU32>,
    }

    impl StopHandle {
        pub fn stop(self) {
            let tid = self.thread_id.load(Ordering::SeqCst);
            if tid != 0 {
                unsafe {
                    let _ = PostThreadMessageW(tid, WM_QUIT, WPARAM(0), LPARAM(0));
                }
            }
            if let Some(slot) = HOOK_TX.get() {
                if let Ok(mut tx) = slot.lock() {
                    *tx = None;
                }
            }
        }
    }

    pub fn start(app: AppHandle, entries: Arc<RwLock<Vec<TriggerEntry>>>) -> Result<Started, StartError> {
        let (tx, rx) = mpsc::channel::<KeyEvent>();
        let slot = HOOK_TX.get_or_init(|| Mutex::new(None));
        if let Ok(mut guard) = slot.lock() {
            *guard = Some(tx);
        }

        // Worker thread processes buffered key events off the Win32 hook callback.
        std::thread::spawn(move || {
            let mut buf = KeyBuffer::default();
            let mut last_gen = RESET_GEN.load(Ordering::SeqCst);
            let mut last_hwnd: isize = 0;
            while let Ok(ev) = rx.recv() {
                let gen = RESET_GEN.load(Ordering::SeqCst);
                if gen != last_gen {
                    last_gen = gen;
                    buf.reset();
                }
                if petrel_focused(&app) {
                    buf.reset();
                    continue;
                }
                let hwnd = unsafe { GetForegroundWindow().0 as isize };
                if hwnd != last_hwnd {
                    last_hwnd = hwnd;
                    buf.reset();
                }
                if let Some(fired) = buf.push(ev, Instant::now()) {
                    handle_fired(&app, &entries, fired);
                    last_gen = RESET_GEN.load(Ordering::SeqCst);
                    buf.reset();
                }
            }
        });

        let tid_cell = Arc::new(AtomicU32::new(0));
        let tid_out = Arc::clone(&tid_cell);
        let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();

        std::thread::spawn(move || unsafe {
            tid_cell.store(GetCurrentThreadId(), Ordering::SeqCst);
            let hook = match SetWindowsHookExW(WH_KEYBOARD_LL, Some(hook_proc), None, 0) {
                Ok(h) => h,
                Err(e) => {
                    let _ = ready_tx.send(Err(format!("Windows keyboard hook failed: {e}")));
                    return;
                }
            };
            let _ = ready_tx.send(Ok(()));
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            let _ = UnhookWindowsHookEx(hook);
        });

        match ready_rx.recv_timeout(Duration::from_secs(2)) {
            Ok(Ok(())) => Ok(Started {
                stop: StopHandle { thread_id: tid_out },
                hint: Some("Type ;trigger + Space in any app to expand.".into()),
                setup_command: None,
            }),
            Ok(Err(e)) => Err(StartError { hint: e, setup_command: None }),
            Err(_) => {
                Err(StartError { hint: "Keyboard hook did not start in time.".into(), setup_command: None })
            }
        }
    }

    unsafe extern "system" fn hook_proc(code: i32, w_param: WPARAM, l_param: LPARAM) -> LRESULT {
        if code >= 0 && !INJECTING.load(Ordering::Relaxed) {
            let msg = w_param.0 as u32;
            if msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN {
                let kb = &*(l_param.0 as *const KBDLLHOOKSTRUCT);
                if (kb.flags.0 & LLKHF_INJECTED.0) == 0 {
                    if let Some(ev) = translate_vk(kb.vkCode, kb.scanCode) {
                        if let Some(slot) = HOOK_TX.get() {
                            if let Ok(guard) = slot.lock() {
                                if let Some(tx) = guard.as_ref() {
                                    let _ = tx.send(ev);
                                }
                            }
                        }
                    }
                }
            }
        }
        CallNextHookEx(None, code, w_param, l_param)
    }

    unsafe fn key_down(vk: VIRTUAL_KEY) -> bool {
        (GetAsyncKeyState(vk.0 as i32) as u16 & 0x8000) != 0
    }

    unsafe fn translate_vk(vk: u32, scan: u32) -> Option<KeyEvent> {
        let v = VIRTUAL_KEY(vk as u16);
        if matches!(v, VK_SHIFT | VK_CONTROL | VK_MENU | VK_LWIN | VK_RWIN | VK_CAPITAL) {
            return None;
        }
        let ctrl = key_down(VK_CONTROL);
        let alt = key_down(VK_MENU);
        let win = key_down(VK_LWIN) || key_down(VK_RWIN);
        // Ctrl+Alt is AltGr on European layouts (types characters); lone Ctrl, lone Alt, or Win are shortcuts.
        if win || (ctrl ^ alt) {
            return Some(KeyEvent::Reset);
        }
        if v == VK_SPACE {
            return Some(KeyEvent::Space);
        }
        if v == VK_BACK {
            return Some(KeyEvent::Backspace);
        }
        if matches!(
            v,
            VK_RETURN
                | VK_ESCAPE
                | VK_TAB
                | VK_LEFT
                | VK_RIGHT
                | VK_UP
                | VK_DOWN
                | VK_HOME
                | VK_END
                | VK_PRIOR
                | VK_NEXT
                | VK_DELETE
        ) {
            return Some(KeyEvent::Reset);
        }

        let mut state = [0u8; 256];
        let _ = GetKeyboardState(&mut state);
        if key_down(VK_SHIFT) {
            state[VK_SHIFT.0 as usize] = 0x80;
        }
        if ctrl {
            state[VK_CONTROL.0 as usize] = 0x80;
        }
        if alt {
            state[VK_MENU.0 as usize] = 0x80;
        }
        let hwnd = GetForegroundWindow();
        let tid = if hwnd.is_invalid() { 0 } else { GetWindowThreadProcessId(hwnd, None) };
        let hkl = GetKeyboardLayout(tid);
        let mut buf = [0u16; 8];
        // Flag 4 preserves dead-key state on Windows 10+.
        let n = ToUnicodeEx(vk, scan, &state, &mut buf, 4, Some(hkl));
        if n == 1 {
            char::from_u32(buf[0] as u32).map(KeyEvent::Char)
        } else {
            None
        }
    }

    pub fn front_is_petrel() -> bool {
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd.is_invalid() {
                return false;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            pid == std::process::id()
        }
    }

    pub fn front_is_terminal() -> bool {
        false
    }

    pub fn front_app() -> Option<String> {
        None
    }

    fn key_input(vk: VIRTUAL_KEY, up: bool) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: vk,
                    wScan: 0,
                    dwFlags: if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) },
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        }
    }

    pub fn erase_only(count: usize) -> Result<(), String> {
        let mut keys = Vec::with_capacity(count * 2);
        for _ in 0..count {
            keys.push(key_input(VK_BACK, false));
            keys.push(key_input(VK_BACK, true));
        }
        let sent = unsafe { SendInput(&keys, std::mem::size_of::<INPUT>() as i32) };
        if sent as usize == keys.len() {
            Ok(())
        } else {
            Err("Windows did not take the Backspace keys.".into())
        }
    }

    /// Finds the screen position right beside the text caret (when exposed by Win32) or the mouse cursor,
    /// clamped inside the active monitor's work area.
    pub fn cursor_popup_pos(w: u32, h: u32) -> Option<(i32, i32)> {
        unsafe {
            let mut anchor: Option<POINT> = None;
            let hwnd = GetForegroundWindow();
            if !hwnd.is_invalid() {
                let tid = GetWindowThreadProcessId(hwnd, None);
                let mut gui = GUITHREADINFO {
                    cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
                    ..Default::default()
                };
                if GetGUIThreadInfo(tid, &mut gui).is_ok()
                    && !gui.hwndCaret.is_invalid()
                    && (gui.rcCaret.right > gui.rcCaret.left || gui.rcCaret.bottom > gui.rcCaret.top)
                {
                    let mut pt = POINT { x: gui.rcCaret.left, y: gui.rcCaret.bottom };
                    if ClientToScreen(gui.hwndCaret, &mut pt).as_bool() {
                        anchor = Some(pt);
                    }
                }
            }
            let pt = match anchor {
                Some(p) => p,
                None => {
                    let mut p = POINT::default();
                    GetCursorPos(&mut p).ok()?;
                    p
                }
            };
            let mon = MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST);
            let mut mi =
                MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
            if GetMonitorInfoW(mon, &mut mi).as_bool() {
                let r = mi.rcWork;
                Some(crate::hypr::place_near_cursor(
                    (pt.x, pt.y),
                    (w as i32, h as i32),
                    (r.left, r.top, r.right - r.left, r.bottom - r.top),
                ))
            } else {
                Some((pt.x + 10, pt.y + 18))
            }
        }
    }

    pub fn paste_only(_shift: bool) -> Result<(), String> {
        let v = VIRTUAL_KEY(b'V' as u16);
        let keys = [
            key_input(VK_CONTROL, false),
            key_input(v, false),
            key_input(v, true),
            key_input(VK_CONTROL, true),
        ];
        let sent = unsafe { SendInput(&keys, std::mem::size_of::<INPUT>() as i32) };
        if sent as usize == keys.len() {
            Ok(())
        } else {
            Err("Windows did not take Ctrl+V.".into())
        }
    }

    pub fn erase_and_paste(count: usize, shift: bool) -> Result<(), String> {
        erase_only(count)?;
        std::thread::sleep(Duration::from_millis(25));
        paste_only(shift)
    }
}

// ============================================================================================================
// Linux implementation: evdev (/dev/input/event*) + layout detection + wtype (Wayland) / xdotool (X11)
// ============================================================================================================
#[cfg(target_os = "linux")]
mod platform {
    use std::fs::{File, OpenOptions};
    use std::io::Read;
    use std::os::unix::fs::OpenOptionsExt;
    use std::os::unix::io::{AsRawFd, FromRawFd, RawFd};
    use std::path::PathBuf;
    use std::process::Command;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, RwLock};
    use std::time::{Duration, Instant};

    use petrel_core::triggers::TriggerEntry;
    use tauri::AppHandle;

    use super::{
        any_petrel_window_focused, handle_fired, KeyBuffer, KeyEvent, StartError, Started, INJECTING,
        RESET_GEN,
    };

    const EV_KEY: u16 = 0x01;
    const KEY_ESC: u16 = 1;
    const KEY_1: u16 = 2;
    const KEY_0: u16 = 11;
    const KEY_MINUS: u16 = 12;
    const KEY_EQUAL: u16 = 13;
    const KEY_BACKSPACE: u16 = 14;
    const KEY_TAB: u16 = 15;
    const KEY_Q: u16 = 16;
    const KEY_W: u16 = 17;
    const KEY_E: u16 = 18;
    const KEY_R: u16 = 19;
    const KEY_T: u16 = 20;
    const KEY_Y: u16 = 21;
    const KEY_U: u16 = 22;
    const KEY_I: u16 = 23;
    const KEY_O: u16 = 24;
    const KEY_P: u16 = 25;
    const KEY_LEFTBRACE: u16 = 26;
    const KEY_RIGHTBRACE: u16 = 27;
    const KEY_ENTER: u16 = 28;
    const KEY_LEFTCTRL: u16 = 29;
    const KEY_A: u16 = 30;
    const KEY_S: u16 = 31;
    const KEY_D: u16 = 32;
    const KEY_F: u16 = 33;
    const KEY_G: u16 = 34;
    const KEY_H: u16 = 35;
    const KEY_J: u16 = 36;
    const KEY_K: u16 = 37;
    const KEY_L: u16 = 38;
    const KEY_SEMICOLON: u16 = 39;
    const KEY_APOSTROPHE: u16 = 40;
    const KEY_GRAVE: u16 = 41;
    const KEY_LEFTSHIFT: u16 = 42;
    const KEY_BACKSLASH: u16 = 43;
    const KEY_Z: u16 = 44;
    const KEY_X: u16 = 45;
    const KEY_C: u16 = 46;
    const KEY_V: u16 = 47;
    const KEY_B: u16 = 48;
    const KEY_N: u16 = 49;
    const KEY_M: u16 = 50;
    const KEY_COMMA: u16 = 51;
    const KEY_DOT: u16 = 52;
    const KEY_SLASH: u16 = 53;
    const KEY_RIGHTSHIFT: u16 = 54;
    const KEY_LEFTALT: u16 = 56;
    const KEY_SPACE: u16 = 57;
    const KEY_CAPSLOCK: u16 = 58;
    const KEY_KPENTER: u16 = 96;
    const KEY_RIGHTCTRL: u16 = 97;
    const KEY_RIGHTALT: u16 = 100;
    const KEY_HOME: u16 = 102;
    const KEY_UP: u16 = 103;
    const KEY_PAGEUP: u16 = 104;
    const KEY_LEFT: u16 = 105;
    const KEY_RIGHT: u16 = 106;
    const KEY_END: u16 = 107;
    const KEY_DOWN: u16 = 108;
    const KEY_PAGEDOWN: u16 = 109;
    const KEY_DELETE: u16 = 111;
    const KEY_LEFTMETA: u16 = 125;
    const KEY_RIGHTMETA: u16 = 126;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct InputEvent {
        tv_sec: libc::time_t,
        tv_usec: libc::suseconds_t,
        kind: u16,
        code: u16,
        value: i32,
    }

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub(super) enum Layout {
        Qwerty,
        /// Bosnian, Croatian, German, Slovenian, Serbian, Czech, Slovak, Hungarian.
        Qwertz,
        /// French, Belgian.
        Azerty,
    }

    #[derive(Default)]
    pub(super) struct Mods {
        pub shift: bool,
        pub ctrl: bool,
        pub alt: bool,
        pub altgr: bool,
        pub meta: bool,
        pub caps: bool,
    }

    pub struct StopHandle {
        running: Arc<AtomicBool>,
        wake_fd: RawFd,
    }

    impl StopHandle {
        pub fn stop(self) {
            self.running.store(false, Ordering::SeqCst);
            let byte = 1u8;
            unsafe {
                let _ = libc::write(self.wake_fd, &byte as *const u8 as *const libc::c_void, 1);
                libc::close(self.wake_fd);
            }
        }
    }

    fn eviocgbit(ev: u32, len: u32) -> libc::Ioctl {
        // Linux _IOC(_IOC_READ=2, 'E'=0x45, 0x20 + ev, len)
        (((2u32) << 30) | ((len) << 16) | ((b'E' as u32) << 8) | (0x20 + ev)) as libc::Ioctl
    }

    fn bit_set(bits: &[u8], bit: usize) -> bool {
        bits.get(bit / 8).is_some_and(|b| (b & (1 << (bit % 8))) != 0)
    }

    fn is_keyboard_fd(fd: RawFd) -> bool {
        let mut ev_bits = [0u8; 8];
        let r1 = unsafe { libc::ioctl(fd, eviocgbit(0, ev_bits.len() as u32), ev_bits.as_mut_ptr()) };
        if r1 < 0 || !bit_set(&ev_bits, EV_KEY as usize) {
            return false;
        }
        let mut key_bits = [0u8; 96];
        let r2 = unsafe {
            libc::ioctl(fd, eviocgbit(EV_KEY as u32, key_bits.len() as u32), key_bits.as_mut_ptr())
        };
        if r2 < 0 {
            return false;
        }
        bit_set(&key_bits, KEY_A as usize)
            && bit_set(&key_bits, KEY_SPACE as usize)
            && bit_set(&key_bits, KEY_BACKSPACE as usize)
    }

    fn open_keyboards() -> (Vec<File>, bool) {
        let mut files = Vec::new();
        let mut denied = false;
        let Ok(entries) = std::fs::read_dir("/dev/input") else {
            return (files, false);
        };
        let mut paths: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("event")))
            .collect();
        paths.sort();
        for p in paths {
            match OpenOptions::new().read(true).custom_flags(libc::O_NONBLOCK).open(&p) {
                Ok(f) => {
                    if is_keyboard_fd(f.as_raw_fd()) {
                        files.push(f);
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
                    denied = true;
                }
                Err(_) => {}
            }
        }
        (files, denied)
    }

    fn has_tool(name: &str) -> bool {
        std::env::var_os("PATH")
            .map(|paths| std::env::split_paths(&paths).any(|dir| dir.join(name).is_file()))
            .unwrap_or(false)
    }

    pub(super) fn layout_from_name(name: &str) -> Option<Layout> {
        let low = name.to_lowercase();
        if low.is_empty() {
            return None;
        }
        for kw in [
            "bosnian",
            "croatian",
            "german",
            "slovenian",
            "serbian",
            "czech",
            "slovak",
            "hungarian",
            "swiss",
            "austrian",
            "qwertz",
        ] {
            if low.contains(kw) {
                return Some(Layout::Qwertz);
            }
        }
        for code in ["ba", "hr", "de", "si", "rs", "cz", "sk", "hu", "ch", "at"] {
            if low == code
                || low.starts_with(&format!("{code},"))
                || low.starts_with(&format!("{code}-"))
                || low.starts_with(&format!("{code}_"))
            {
                return Some(Layout::Qwertz);
            }
        }
        for kw in ["french", "belgian", "azerty"] {
            if low.contains(kw) {
                return Some(Layout::Azerty);
            }
        }
        for code in ["fr", "be"] {
            if low == code
                || low.starts_with(&format!("{code},"))
                || low.starts_with(&format!("{code}-"))
                || low.starts_with(&format!("{code}_"))
            {
                return Some(Layout::Azerty);
            }
        }
        if low.contains("english")
            || low == "us"
            || low == "gb"
            || low.starts_with("us,")
            || low.starts_with("gb,")
        {
            return Some(Layout::Qwerty);
        }
        None
    }

    fn detect_layout() -> Layout {
        // 1. Hyprland reports the exact active keyboard layout live.
        if std::env::var_os("HYPRLAND_INSTANCE_SIGNATURE").is_some() {
            if let Ok(out) = Command::new("hyprctl").args(["devices", "-j"]).output() {
                if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&out.stdout) {
                    if let Some(kbs) = v["keyboards"].as_array() {
                        if let Some(main_kb) =
                            kbs.iter().find(|k| k["main"].as_bool() == Some(true)).or_else(|| kbs.first())
                        {
                            if let Some(km) = main_kb["active_keymap"].as_str().and_then(layout_from_name) {
                                return km;
                            }
                        }
                    }
                }
            }
        }
        // 2. XKB_DEFAULT_LAYOUT environment variable (Wayland compositors).
        if let Ok(val) = std::env::var("XKB_DEFAULT_LAYOUT") {
            if let Some(l) = layout_from_name(&val) {
                return l;
            }
        }
        // 3. X11 setxkbmap.
        if std::env::var_os("WAYLAND_DISPLAY").is_none() {
            if let Ok(out) = Command::new("setxkbmap").arg("-query").output() {
                let text = String::from_utf8_lossy(&out.stdout);
                for line in text.lines() {
                    if let Some(val) = line.strip_prefix("layout:") {
                        if let Some(l) = layout_from_name(val.trim()) {
                            return l;
                        }
                    }
                }
            }
        }
        // 4. System console keymap fallback.
        if let Ok(text) = std::fs::read_to_string("/etc/vconsole.conf") {
            for line in text.lines() {
                if let Some(val) = line.strip_prefix("KEYMAP=") {
                    if let Some(l) = layout_from_name(val.trim().trim_matches('"')) {
                        return l;
                    }
                }
            }
        }
        Layout::Qwerty
    }

    /// Updates modifier state if `code` is a modifier key; returns `true` when consumed.
    fn update_mod(code: u16, value: i32, mods: &mut Mods) -> bool {
        let down = value != 0;
        match code {
            KEY_LEFTSHIFT | KEY_RIGHTSHIFT => {
                mods.shift = down;
                true
            }
            KEY_LEFTCTRL | KEY_RIGHTCTRL => {
                mods.ctrl = down;
                true
            }
            KEY_LEFTALT => {
                mods.alt = down;
                true
            }
            KEY_RIGHTALT => {
                mods.altgr = down;
                true
            }
            KEY_LEFTMETA | KEY_RIGHTMETA => {
                mods.meta = down;
                true
            }
            KEY_CAPSLOCK => {
                if value == 1 {
                    mods.caps = !mods.caps;
                }
                true
            }
            _ => false,
        }
    }

    pub(super) fn translate_evdev(
        code: u16,
        value: i32,
        mods: &mut Mods,
        layout: Layout,
    ) -> Option<KeyEvent> {
        if update_mod(code, value, mods) {
            return None;
        }
        // Only act on initial press (1), plus repeat (2) for Backspace.
        if value == 0 || (value == 2 && code != KEY_BACKSPACE) {
            return None;
        }
        if mods.ctrl || mods.alt || mods.meta {
            return Some(KeyEvent::Reset);
        }
        if code == KEY_SPACE {
            return Some(KeyEvent::Space);
        }
        if code == KEY_BACKSPACE {
            return Some(KeyEvent::Backspace);
        }
        if matches!(
            code,
            KEY_ENTER
                | KEY_KPENTER
                | KEY_ESC
                | KEY_TAB
                | KEY_LEFT
                | KEY_RIGHT
                | KEY_UP
                | KEY_DOWN
                | KEY_HOME
                | KEY_END
                | KEY_PAGEUP
                | KEY_PAGEDOWN
                | KEY_DELETE
        ) {
            return Some(KeyEvent::Reset);
        }

        let upper = mods.shift ^ mods.caps;
        let letter = |c: char| KeyEvent::Char(if upper { c.to_ascii_uppercase() } else { c });

        // Layout-specific keys: `;`, `-`, `_`, `y`/`z`, `a`/`q`, `w`/`z`, `m`.
        match layout {
            Layout::Qwerty => match code {
                KEY_SEMICOLON => return Some(KeyEvent::Char(if mods.shift { ':' } else { ';' })),
                KEY_MINUS => return Some(KeyEvent::Char(if mods.shift { '_' } else { '-' })),
                KEY_Y => return Some(letter('y')),
                KEY_Z => return Some(letter('z')),
                KEY_Q => return Some(letter('q')),
                KEY_A => return Some(letter('a')),
                KEY_W => return Some(letter('w')),
                KEY_M => return Some(letter('m')),
                KEY_COMMA => return Some(KeyEvent::Char(if mods.shift { '<' } else { ',' })),
                KEY_DOT => return Some(KeyEvent::Char(if mods.shift { '>' } else { '.' })),
                KEY_SLASH => return Some(KeyEvent::Char(if mods.shift { '?' } else { '/' })),
                _ => {}
            },
            Layout::Qwertz => match code {
                KEY_COMMA => return Some(KeyEvent::Char(if mods.shift { ';' } else { ',' })),
                KEY_DOT => return Some(KeyEvent::Char(if mods.shift { ':' } else { '.' })),
                KEY_SLASH => return Some(KeyEvent::Char(if mods.shift { '_' } else { '-' })),
                KEY_Y => return Some(letter('z')),
                KEY_Z => return Some(letter('y')),
                KEY_Q => return Some(letter('q')),
                KEY_A => return Some(letter('a')),
                KEY_W => return Some(letter('w')),
                KEY_M => return Some(letter('m')),
                KEY_SEMICOLON => return Some(KeyEvent::Char(if upper { 'Č' } else { 'č' })),
                _ => {}
            },
            Layout::Azerty => match code {
                KEY_COMMA => return Some(KeyEvent::Char(if mods.shift { '?' } else { ',' })),
                KEY_DOT => return Some(KeyEvent::Char(if mods.shift { '.' } else { ';' })),
                KEY_Q => return Some(letter('a')),
                KEY_A => return Some(letter('q')),
                KEY_W => return Some(letter('z')),
                KEY_Z => return Some(letter('w')),
                KEY_SEMICOLON => return Some(letter('m')),
                KEY_Y => return Some(letter('y')),
                KEY_M => return Some(KeyEvent::Char(if mods.shift { '?' } else { ',' })),
                KEY_SLASH => return Some(KeyEvent::Char(if mods.shift { '§' } else { '!' })),
                KEY_MINUS => return Some(KeyEvent::Char(if mods.shift { '°' } else { ')' })),
                _ => {}
            },
        }

        // Common keys across layouts.
        match code {
            KEY_E => Some(letter('e')),
            KEY_R => Some(letter('r')),
            KEY_T => Some(letter('t')),
            KEY_U => Some(letter('u')),
            KEY_I => Some(letter('i')),
            KEY_O => Some(letter('o')),
            KEY_P => Some(letter('p')),
            KEY_S => Some(letter('s')),
            KEY_D => Some(letter('d')),
            KEY_F => Some(letter('f')),
            KEY_G => Some(letter('g')),
            KEY_H => Some(letter('h')),
            KEY_J => Some(letter('j')),
            KEY_K => Some(letter('k')),
            KEY_L => Some(letter('l')),
            KEY_X => Some(letter('x')),
            KEY_C => Some(letter('c')),
            KEY_V => Some(letter('v')),
            KEY_B => Some(letter('b')),
            KEY_N => Some(letter('n')),
            KEY_1..=KEY_0 => {
                let d = if code == KEY_0 { '0' } else { (b'1' + (code - KEY_1) as u8) as char };
                if layout == Layout::Azerty && !mods.shift {
                    return match code {
                        7 => Some(KeyEvent::Char('-')), // KEY_6
                        9 => Some(KeyEvent::Char('_')), // KEY_8
                        _ => Some(KeyEvent::Char(' ')),
                    };
                }
                if !mods.shift {
                    Some(KeyEvent::Char(d))
                } else if (code == 10 && layout == Layout::Qwerty) || (code == 9 && layout == Layout::Qwertz)
                {
                    // `(` is Shift+9 on QWERTY, Shift+8 on QWERTZ
                    Some(KeyEvent::Char('('))
                } else {
                    Some(KeyEvent::Char('!'))
                }
            }
            KEY_EQUAL | KEY_LEFTBRACE | KEY_RIGHTBRACE | KEY_APOSTROPHE | KEY_GRAVE | KEY_BACKSLASH => {
                Some(KeyEvent::Char('!'))
            }
            _ => None,
        }
    }

    pub fn start(app: AppHandle, entries: Arc<RwLock<Vec<TriggerEntry>>>) -> Result<Started, StartError> {
        let (kbs, denied) = open_keyboards();
        if kbs.is_empty() {
            let hint = if denied {
                "Linux needs read access to keyboard input (/dev/input). Add yourself to the input group, then log out and back in."
            } else {
                "No readable keyboard device found under /dev/input."
            };
            return Err(StartError {
                hint: hint.into(),
                setup_command: denied.then(|| "sudo usermod -aG input $USER".into()),
            });
        }

        let wayland = std::env::var_os("WAYLAND_DISPLAY").is_some();
        let paste_tool = if wayland { "wtype" } else { "xdotool" };
        let missing_tool = !has_tool(paste_tool);
        let hint = if missing_tool {
            Some(format!(
                "Listening for triggers, but pasting into other apps needs `{paste_tool}` installed."
            ))
        } else {
            Some("Type ;trigger + Space in any app to expand.".into())
        };

        let mut pipe_fds = [0 as RawFd; 2];
        if unsafe { libc::pipe(pipe_fds.as_mut_ptr()) } != 0 {
            return Err(StartError {
                hint: "Could not start input listener pipe.".into(),
                setup_command: None,
            });
        }
        unsafe {
            libc::fcntl(pipe_fds[0], libc::F_SETFL, libc::O_NONBLOCK);
            libc::fcntl(pipe_fds[1], libc::F_SETFL, libc::O_NONBLOCK);
        }
        let read_pipe = unsafe { File::from_raw_fd(pipe_fds[0]) };
        let wake_fd = pipe_fds[1];
        let running = Arc::new(AtomicBool::new(true));
        let run_flag = Arc::clone(&running);

        std::thread::spawn(move || {
            let mut files = kbs;
            let mut mods = Mods::default();
            let mut buf = KeyBuffer::default();
            let mut layout = detect_layout();
            let mut last_scan = Instant::now();
            let mut last_gen = RESET_GEN.load(Ordering::SeqCst);
            let mut recent: [Option<(u16, i32, Instant)>; 4] = [None; 4];
            let mut recent_pos = 0usize;
            let mut ev_bytes = [0u8; std::mem::size_of::<InputEvent>()];

            while run_flag.load(Ordering::SeqCst) {
                // Periodically rescan devices (handles USB/Bluetooth keyboards) and refresh active layout.
                if last_scan.elapsed() > Duration::from_secs(10) {
                    let (fresh, _) = open_keyboards();
                    if !fresh.is_empty() {
                        files = fresh;
                    }
                    layout = detect_layout();
                    last_scan = Instant::now();
                }

                let mut pfds: Vec<libc::pollfd> = Vec::with_capacity(files.len() + 1);
                pfds.push(libc::pollfd { fd: read_pipe.as_raw_fd(), events: libc::POLLIN, revents: 0 });
                for f in &files {
                    pfds.push(libc::pollfd { fd: f.as_raw_fd(), events: libc::POLLIN, revents: 0 });
                }

                let rc = unsafe { libc::poll(pfds.as_mut_ptr(), pfds.len() as libc::nfds_t, 5000) };
                if rc <= 0 || !run_flag.load(Ordering::SeqCst) {
                    continue;
                }
                if (pfds[0].revents & libc::POLLIN) != 0 {
                    break;
                }

                let mut drop_dead = false;
                for (idx, pfd) in pfds.iter().skip(1).enumerate() {
                    if (pfd.revents & (libc::POLLERR | libc::POLLHUP | libc::POLLNVAL)) != 0 {
                        drop_dead = true;
                        continue;
                    }
                    if (pfd.revents & libc::POLLIN) == 0 {
                        continue;
                    }
                    loop {
                        match files[idx].read_exact(&mut ev_bytes) {
                            Ok(()) => {
                                let ev: InputEvent =
                                    unsafe { std::ptr::read(ev_bytes.as_ptr() as *const InputEvent) };
                                if ev.kind != EV_KEY {
                                    continue;
                                }
                                let now = Instant::now();
                                // Dedupe identical key events mirrored across multiple /dev/input nodes.
                                let dup = recent.iter().flatten().any(|&(lc, lv, lt)| {
                                    lc == ev.code
                                        && lv == ev.value
                                        && now.saturating_duration_since(lt) < Duration::from_millis(8)
                                });
                                if dup {
                                    continue;
                                }
                                recent[recent_pos] = Some((ev.code, ev.value, now));
                                recent_pos = (recent_pos + 1) % recent.len();

                                // Always update modifier keys even while injecting so Shift/Ctrl never stick.
                                if update_mod(ev.code, ev.value, &mut mods) {
                                    continue;
                                }
                                if INJECTING.load(Ordering::Relaxed)
                                    || ev.value == 0
                                    || (ev.value == 2 && ev.code != KEY_BACKSPACE)
                                {
                                    continue;
                                }

                                let gen = RESET_GEN.load(Ordering::SeqCst);
                                if gen != last_gen {
                                    last_gen = gen;
                                    buf.reset();
                                }
                                if any_petrel_window_focused(&app) {
                                    buf.reset();
                                    continue;
                                }
                                if let Some(ke) = translate_evdev(ev.code, ev.value, &mut mods, layout) {
                                    if let Some(fired) = buf.push(ke, now) {
                                        handle_fired(&app, &entries, fired);
                                        last_gen = RESET_GEN.load(Ordering::SeqCst);
                                        buf.reset();
                                    }
                                }
                            }
                            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
                            Err(_) => {
                                drop_dead = true;
                                break;
                            }
                        }
                    }
                }
                if drop_dead {
                    let (fresh, _) = open_keyboards();
                    files = fresh;
                }
            }
            drop(read_pipe);
        });

        Ok(Started { stop: StopHandle { running, wake_fd }, hint, setup_command: None })
    }

    pub fn front_app() -> Option<String> {
        if std::env::var_os("HYPRLAND_INSTANCE_SIGNATURE").is_some() {
            let out = Command::new("hyprctl").args(["activewindow", "-j"]).output().ok()?;
            let v: serde_json::Value = serde_json::from_slice(&out.stdout).ok()?;
            let class = v["class"].as_str()?.trim();
            return (!class.is_empty()).then(|| class.to_string());
        }
        None
    }

    pub fn front_is_petrel() -> bool {
        if std::env::var_os("HYPRLAND_INSTANCE_SIGNATURE").is_some() {
            if let Ok(out) = Command::new("hyprctl").args(["activewindow", "-j"]).output() {
                if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&out.stdout) {
                    let class = v["class"].as_str().unwrap_or("");
                    if class.to_lowercase().contains("petrel")
                        || v["pid"].as_u64() == Some(std::process::id() as u64)
                    {
                        return true;
                    }
                }
            }
        } else if std::env::var_os("WAYLAND_DISPLAY").is_none() {
            if let Ok(out) = Command::new("xdotool").args(["getactivewindow", "getwindowpid"]).output() {
                let pid_str = String::from_utf8_lossy(&out.stdout);
                if pid_str.trim().parse::<u32>().ok() == Some(std::process::id()) {
                    return true;
                }
            }
        }
        false
    }

    pub fn front_is_terminal() -> bool {
        let Some(class) = front_app() else { return false };
        let low = class.to_lowercase();
        [
            "kitty",
            "alacritty",
            "ghostty",
            "foot",
            "wezterm",
            "konsole",
            "gnome-terminal",
            "xfce4-terminal",
            "tilix",
            "terminator",
            "xterm",
            "urxvt",
            "st-",
            "rio",
            "warp",
        ]
        .iter()
        .any(|t| low.contains(t))
    }

    pub fn erase_only(count: usize) -> Result<(), String> {
        if count == 0 {
            return Ok(());
        }
        let wayland = std::env::var_os("WAYLAND_DISPLAY").is_some();
        let status = if wayland {
            let mut c = Command::new("wtype");
            for _ in 0..count {
                c.args(["-k", "BackSpace"]);
            }
            c.status()
        } else {
            Command::new("xdotool")
                .args([
                    "key",
                    "--clearmodifiers",
                    "--repeat",
                    &count.to_string(),
                    "--delay",
                    "4",
                    "BackSpace",
                ])
                .status()
        };
        match status {
            Ok(s) if s.success() => Ok(()),
            Ok(_) => Err("Could not erase trigger keys.".into()),
            Err(_) => Err(format!(
                "Erasing trigger needs `{}` installed.",
                if wayland { "wtype" } else { "xdotool" }
            )),
        }
    }

    pub fn cursor_popup_pos(w: u32, h: u32) -> Option<(i32, i32)> {
        if let Some(pos) = crate::hypr::cursor_popup_pos(w, h) {
            return Some(pos);
        }
        // X11 fallback: ask xdotool for mouse pointer location.
        if std::env::var_os("WAYLAND_DISPLAY").is_none() {
            let out = Command::new("xdotool").args(["getmouselocation", "--shell"]).output().ok()?;
            let text = String::from_utf8_lossy(&out.stdout);
            let mut x = None;
            let mut y = None;
            for line in text.lines() {
                if let Some(v) = line.strip_prefix("X=") {
                    x = v.trim().parse::<i32>().ok();
                } else if let Some(v) = line.strip_prefix("Y=") {
                    y = v.trim().parse::<i32>().ok();
                }
            }
            if let (Some(cx), Some(cy)) = (x, y) {
                return Some((cx + 10, cy + 18));
            }
        }
        None
    }

    pub fn paste_only(shift: bool) -> Result<(), String> {
        let wayland = std::env::var_os("WAYLAND_DISPLAY").is_some();
        let status = if wayland {
            let mut c = Command::new("wtype");
            c.args(["-M", "ctrl"]);
            if shift {
                c.args(["-M", "shift"]);
            }
            c.args(["-k", "v"]);
            if shift {
                c.args(["-m", "shift"]);
            }
            c.args(["-m", "ctrl"]);
            c.status()
        } else {
            Command::new("xdotool")
                .args(["key", "--clearmodifiers", if shift { "ctrl+shift+v" } else { "ctrl+v" }])
                .status()
        };
        match status {
            Ok(s) if s.success() => Ok(()),
            Ok(_) => Err("Could not paste expanded trigger.".into()),
            Err(_) => {
                Err(format!("Pasting needs `{}` installed.", if wayland { "wtype" } else { "xdotool" }))
            }
        }
    }

    pub fn erase_and_paste(count: usize, shift: bool) -> Result<(), String> {
        erase_only(count)?;
        std::thread::sleep(Duration::from_millis(25));
        paste_only(shift)
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
mod platform {
    use super::{StartError, Started};
    use petrel_core::triggers::TriggerEntry;
    use std::sync::{Arc, RwLock};
    use tauri::AppHandle;

    pub struct StopHandle;
    impl StopHandle {
        pub fn stop(self) {}
    }
    pub fn start(_app: AppHandle, _entries: Arc<RwLock<Vec<TriggerEntry>>>) -> Result<Started, StartError> {
        Err(StartError {
            hint: "System-wide trigger expansion is available on Windows and Linux.".into(),
            setup_command: None,
        })
    }
    pub fn front_is_petrel() -> bool {
        false
    }
    pub fn front_is_terminal() -> bool {
        false
    }
    pub fn front_app() -> Option<String> {
        None
    }
    pub fn cursor_popup_pos(_w: u32, _h: u32) -> Option<(i32, i32)> {
        None
    }
    pub fn erase_only(_count: usize) -> Result<(), String> {
        Ok(())
    }
    pub fn paste_only(_shift: bool) -> Result<(), String> {
        Ok(())
    }
    pub fn erase_and_paste(_count: usize, _shift: bool) -> Result<(), String> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn type_str(buf: &mut KeyBuffer, s: &str, now: Instant) -> Option<Fired> {
        let mut fired = None;
        for c in s.chars() {
            let ev = if c == ' ' { KeyEvent::Space } else { KeyEvent::Char(c) };
            fired = buf.push(ev, now);
        }
        fired
    }

    #[test]
    fn key_buffer_fires_at_word_boundary_and_ignores_mid_word() {
        let now = Instant::now();
        let mut buf = KeyBuffer::default();
        assert_eq!(
            type_str(&mut buf, ";sig ", now),
            Some(Fired { trigger: "sig".into(), chars_to_erase: 5 })
        );
        // After space, we're at a boundary again.
        assert_eq!(
            type_str(&mut buf, "hello ;cal ", now),
            Some(Fired { trigger: "cal".into(), chars_to_erase: 5 })
        );
        // Mid-word semicolon (like CSS/HTML entity) does not arm.
        assert_eq!(type_str(&mut buf, "foo;sig ", now), None);
        // After `(` is a boundary.
        assert_eq!(
            type_str(&mut buf, "(;sigf ", now),
            Some(Fired { trigger: "sigf".into(), chars_to_erase: 6 })
        );
    }

    #[test]
    fn key_buffer_handles_backspace_and_reset() {
        let now = Instant::now();
        let mut buf = KeyBuffer::default();
        assert_eq!(type_str(&mut buf, ";sog", now), None);
        assert_eq!(buf.push(KeyEvent::Backspace, now), None);
        assert_eq!(buf.push(KeyEvent::Backspace, now), None);
        assert_eq!(type_str(&mut buf, "ig ", now), Some(Fired { trigger: "sig".into(), chars_to_erase: 5 }));
        // Backspacing regular text leaves us at a boundary so typing `;sig ` right after fires.
        assert_eq!(type_str(&mut buf, "abc", now), None);
        assert_eq!(buf.push(KeyEvent::Backspace, now), None);
        assert_eq!(
            type_str(&mut buf, ";sig ", now),
            Some(Fired { trigger: "sig".into(), chars_to_erase: 5 })
        );
        // Reset clears pending trigger.
        assert_eq!(type_str(&mut buf, ";sig", now), None);
        assert_eq!(buf.push(KeyEvent::Reset, now), None);
        assert_eq!(buf.push(KeyEvent::Space, now), None);
    }

    #[test]
    fn key_buffer_resets_after_idle_timeout() {
        let t0 = Instant::now();
        let mut buf = KeyBuffer::default();
        assert_eq!(type_str(&mut buf, ";sig", t0), None);
        let t1 = t0 + IDLE_RESET + Duration::from_secs(1);
        assert_eq!(buf.push(KeyEvent::Space, t1), None);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_layout_detection_and_qwertz_semicolon() {
        use platform::{layout_from_name, translate_evdev, Layout, Mods};
        assert_eq!(layout_from_name("Bosnian"), Some(Layout::Qwertz));
        assert_eq!(layout_from_name("Croatian"), Some(Layout::Qwertz));
        assert_eq!(layout_from_name("ba"), Some(Layout::Qwertz));
        assert_eq!(layout_from_name("English (US)"), Some(Layout::Qwerty));
        assert_eq!(layout_from_name("French"), Some(Layout::Azerty));

        // On Bosnian/Croatian QWERTZ, `;` is Shift + KEY_COMMA (51), and `-` is KEY_SLASH (53).
        let mut mods = Mods::default();
        assert_eq!(translate_evdev(42, 1, &mut mods, Layout::Qwertz), None); // Left Shift down
        assert_eq!(translate_evdev(51, 1, &mut mods, Layout::Qwertz), Some(KeyEvent::Char(';')));
        assert_eq!(translate_evdev(42, 0, &mut mods, Layout::Qwertz), None); // Left Shift up
        assert_eq!(translate_evdev(53, 1, &mut mods, Layout::Qwertz), Some(KeyEvent::Char('-')));
        assert_eq!(translate_evdev(21, 1, &mut mods, Layout::Qwertz), Some(KeyEvent::Char('z')));
        assert_eq!(translate_evdev(44, 1, &mut mods, Layout::Qwertz), Some(KeyEvent::Char('y')));
    }
}
