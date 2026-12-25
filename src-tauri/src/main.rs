#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ai;
mod calendar;
mod cli;
mod commands;
mod context;
mod desktop;
mod drive;
mod expand;
mod google;
mod hypr;
mod mcp;
mod notes;
mod paste;
mod sync;
mod tray;
mod warm;
mod watch;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use petrel_core::Store;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

pub struct AppState {
    /// Launched as `petrel --capture`, or `--hidden` at login: the main window stays hidden until something asks
    /// for it.
    pub stay_hidden: AtomicBool,
    pub store: Mutex<Store>,
    pub db_path: PathBuf,
    pub clipboard: Mutex<Option<arboard::Clipboard>>,
    /// The tray icon is up, so closing the last window keeps Petrel running (package 07).
    pub tray: AtomicBool,
    /// Quit was chosen: windows are saving and closing, and the last one to go ends the process.
    pub quitting: AtomicBool,
    /// The global capture hotkey.
    pub hotkey: Mutex<desktop::Hotkey>,
    /// The quick picker's hotkey.
    pub picker_hotkey: Mutex<desktop::Hotkey>,
    /// The window in front when a Quick Bar key was pressed, and its selection, on its way to the Quick Bar.
    pub capture_context: Mutex<Option<context::Pending>>,
    /// The Linux primary selection the last capture saw, so an old selection is not brought in twice.
    pub last_primary: Mutex<Option<String>>,
    /// The live folder (`watch.rs`); replaced when the folder changes.
    pub watcher: Mutex<Option<watch::Watcher>>,
}

/// Where the database lives: `PETREL_DB` if set; otherwise `<app data>/petrel.db`, or `<app data>/dev/petrel.db`
/// for a debug build so a development schema can never touch the installed Petrel's text (migrations only go
/// forward).
fn db_path(app: &tauri::App) -> anyhow::Result<PathBuf> {
    if let Some(p) = std::env::var_os("PETREL_DB") {
        return Ok(PathBuf::from(p));
    }
    let dir = app.path().app_data_dir()?;
    let path = if cfg!(debug_assertions) { dir.join("dev").join("petrel.db") } else { dir.join("petrel.db") };
    // `petrel --stdin` finds the database without starting Tauri; the two must never disagree.
    match cli::db_path() {
        Ok(p) if p == path => {}
        other => log::warn!("the command line would use {other:?}, the app uses {}", path.display()),
    }
    Ok(path)
}

fn wants_capture(args: &[String]) -> bool {
    args.iter().skip(1).any(|a| a == "--capture")
}

fn wants_picker(args: &[String]) -> bool {
    args.iter().skip(1).any(|a| a == "--picker")
}

/// Sizes and positions the compact trigger popup before `show()` so Windows and X11 open it right at the cursor
/// without a jump. On Wayland (Hyprland), `arrange()` places it through `hyprctl`.
pub fn prepare_before_show(w: &tauri::WebviewWindow) {
    if w.label() != "trigger" {
        return;
    }
    let place = expand::popup_placement(w.app_handle());
    let _ = w.set_size(tauri::LogicalSize::new(place.width as f64, place.height as f64));
    #[cfg(not(target_os = "linux"))]
    {
        if let Some((x, y)) = place.pos {
            let _ = w.set_position(tauri::PhysicalPosition::new(x, y));
        } else {
            let _ = w.center();
        }
    }
    #[cfg(target_os = "linux")]
    if std::env::var_os("WAYLAND_DISPLAY").is_none() {
        if let Some((x, y)) = place.pos {
            let _ = w.set_position(tauri::PhysicalPosition::new(x, y));
        } else {
            let _ = w.center();
        }
    }
}

/// The unified Quick Bar and compact trigger popup float on Hyprland (`hypr.rs`).
pub fn arrange(w: &tauri::WebviewWindow) {
    if w.label() == "quickbar" {
        hypr::arrange("Petrel quick bar", 680, 440);
    } else if w.label() == "trigger" {
        let place = expand::popup_placement(w.app_handle());
        hypr::arrange_at("Petrel trigger", place.width, place.height, place.pos);
    }
}

/// Shows the main window and brings it to the front.
pub fn show_main(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// A release build on Windows is a window program with no console: printing from a terminal goes nowhere unless
/// it joins the terminal it was started from. A pipe (`petrel find x | more`, Claude's MCP pipes) needs nothing.
fn attach_console() {
    #[cfg(all(windows, not(debug_assertions)))]
    unsafe {
        use windows::Win32::System::Console::{AttachConsole, ATTACH_PARENT_PROCESS};
        let _ = AttachConsole(ATTACH_PARENT_PROCESS);
    }
}

/// Handles `--new TEXT`, `--stdin`, `--help` and the terminal commands without a window. `None` means start the app.
fn run_cli() -> Option<i32> {
    let args: Vec<String> = std::env::args().collect();
    let command = match cli::parse(&args) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("petrel: {e:#}\n\n{}", cli::HELP);
            return Some(2);
        }
    };
    if !matches!(command, cli::Command::App | cli::Command::Mcp) {
        attach_console();
    }
    let (text, tags) = match command {
        cli::Command::App => return None,
        cli::Command::Help => {
            println!("{}", cli::HELP);
            return Some(0);
        }
        cli::Command::Write { text, tags } => (text, tags),
        cli::Command::Mcp => {
            // stdout is the protocol: anything else goes to stderr, which Claude keeps as the server's log.
            return Some(match mcp::serve() {
                Ok(()) => 0,
                Err(e) => {
                    eprintln!("petrel mcp: {e:#}");
                    1
                }
            });
        }
        other => {
            return Some(match cli::run(other) {
                Ok(out) => {
                    println!("{out}");
                    0
                }
                Err(e) => {
                    eprintln!("petrel: {e:#}");
                    1
                }
            });
        }
    };
    let saved = (|| {
        let text = match text {
            Some(t) => t,
            None => cli::read_stdin()?,
        };
        cli::write_capture(&cli::db_path()?, &text, &tags)
    })();
    match saved {
        Ok(path) => {
            println!("{path}");
            Some(0)
        }
        Err(e) => {
            eprintln!("petrel: {e:#}");
            Some(1)
        }
    }
}

/// Opens the unified Quick Bar in capture mode, or switches/focuses it if already open.
pub fn open_capture(app: &tauri::AppHandle) {
    remember_context(app);
    match warm::open(app, "quickbar", "capture") {
        warm::Open::Focus(w) => {
            let _ = w.show();
            let _ = w.set_focus();
            arrange(&w);
        }
        warm::Open::Started | warm::Open::Loading => {}
        warm::Open::Build => build_quickbar(app),
    }
}

/// Opens the unified Quick Bar in copy mode, or switches/focuses it if already open.
pub fn open_picker(app: &tauri::AppHandle) {
    remember_context(app);
    match warm::open(app, "quickbar", "copy") {
        warm::Open::Focus(w) => {
            let _ = w.show();
            let _ = w.set_focus();
            arrange(&w);
        }
        warm::Open::Started | warm::Open::Loading => {}
        warm::Open::Build => build_quickbar(app),
    }
}

/// Opens the compact cursor-anchored trigger popup for multi-version or blanked global `;triggers`.
/// Unlike the Quick Bar, this tiny window stays mounted (never reloads on hide) so re-opening is instant and
/// never drops triggers during a reload window.
pub fn open_trigger_popup(app: &tauri::AppHandle, payload: expand::TriggerPopupPayload) {
    use tauri::Emitter;
    if app.get_webview_window("trigger").is_none() {
        build_trigger_popup(app);
        return;
    }
    let _ = app.emit_to("trigger", "petrel-trigger-open", payload);
}

fn build_quickbar(app: &tauri::AppHandle) {
    let built = WebviewWindowBuilder::new(app, "quickbar", WebviewUrl::App("index.html".into()))
        .title("Petrel quick bar")
        .inner_size(680.0, 440.0)
        .min_inner_size(440.0, 260.0)
        // No frame: dragged by its empty space (data-tauri-drag-region in the UI).
        .decorations(false)
        .center()
        .always_on_top(true)
        .visible(false)
        .initialization_script("window.__PETREL_QUICKBAR__ = true;")
        .build();
    if let Err(e) = built {
        log::error!("cannot open the quick bar: {e}");
    }
}

fn build_trigger_popup(app: &tauri::AppHandle) {
    let built = WebviewWindowBuilder::new(app, "trigger", WebviewUrl::App("index.html".into()))
        .title("Petrel trigger")
        .inner_size(300.0, 160.0)
        .decorations(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .visible(false)
        .initialization_script("window.__PETREL_TRIGGER__ = true;")
        .build();
    if let Err(e) = built {
        log::error!("cannot open the trigger popup: {e}");
    }
}

/// Makes the Quick Bar and compact trigger popup hidden shortly after start, so the first press is instant.
/// Only with a tray: without one Petrel quits when its windows close, and nothing would be waiting.
fn prewarm(app: &tauri::AppHandle) {
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(3));
        let h = handle.clone();
        let _ = handle.run_on_main_thread(move || {
            if h.get_webview_window("quickbar").is_none() {
                build_quickbar(&h);
            }
            if h.get_webview_window("trigger").is_none() {
                build_trigger_popup(&h);
            }
        });
    });
}

/// Starts reading the window in front, once per hotkey, for both tabs of the Quick Bar: its app and title always
/// (the picker ranks by app), its selection unless Settings turned that off. It must run before the Quick Bar
/// takes the focus: after that the other app's selection is out of reach.
fn remember_context(app: &tauri::AppHandle) {
    let Some(state) = app.try_state::<AppState>() else { return };
    let selection = state
        .store
        .lock()
        .ok()
        .and_then(|s| s.setting("ui.capture_selection").ok().flatten())
        .is_none_or(|v| v != "0");
    let last = state.last_primary.lock().ok().and_then(|l| l.clone());
    let rx = if selection { context::start(last) } else { context::start_app_only() };
    if let Ok(mut slot) = state.capture_context.lock() {
        *slot = Some(rx);
    };
}

const SWEEP_EVERY: std::time::Duration = std::time::Duration::from_secs(24 * 60 * 60);

fn sweep(store: &mut Store) {
    match store.sweep() {
        Ok(r) if r.versions_thinned > 0 => {
            log::info!("sweep: {r:?}")
        }
        Ok(_) => {}
        Err(e) => log::warn!("sweep failed: {e:#}"),
    }
}

/// Drafts were the old capture store. Their text is written out as files once (Inbox drafts to `inbox/`, the
/// rest to `drafts/`), and the drafts table is left as it was, so nothing is lost if the export is wrong.
fn export_drafts(store: &mut Store, db: &std::path::Path) {
    let default = notes::default_root(db);
    let exported = store.notes_root_or(&default).and_then(|root| {
        std::fs::create_dir_all(&root)?;
        store.export_drafts_once()
    });
    match exported {
        Ok(0) => {}
        Ok(n) => log::info!("exported {n} drafts to the notes folder"),
        Err(e) => log::warn!("exporting drafts: {e:#}"),
    }
}

/// Log to stderr and to `<app data>/petrel.log` (truncated when it passes 5 MB; rotation comes later).
fn init_logging(app: &tauri::App) {
    let mut builder = env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info"));
    if let Ok(dir) = app.path().app_data_dir() {
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join("petrel.log");
        let too_big = std::fs::metadata(&path).map(|m| m.len() > 5 * 1024 * 1024).unwrap_or(false);
        let file = std::fs::OpenOptions::new()
            .create(true)
            .append(!too_big)
            .write(true)
            .truncate(too_big)
            .open(&path);
        if let Ok(file) = file {
            builder.target(env_logger::Target::Pipe(Box::new(Tee(file))));
        }
    }
    let _ = builder.try_init();
}

/// Writes to a file and to stderr.
struct Tee(std::fs::File);

impl std::io::Write for Tee {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let _ = std::io::stderr().write_all(buf);
        self.0.write(buf)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.0.flush()
    }
}

fn main() {
    if let Some(code) = run_cli() {
        std::process::exit(code);
    }

    // WebKitGTK's DMA-BUF renderer leaves the window blank or crashes on some Wayland setups (NVIDIA among
    // them). Off unless the user says otherwise. Same as Tern.
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            // A second launch focuses the running one or opens capture or the picker. `--new TEXT` and `--stdin`
            // never get here: they write the capture and exit before Tauri starts.
            if wants_picker(&args) {
                return open_picker(app);
            }
            if wants_capture(&args) {
                return open_capture(app);
            }
            // Start at login while Petrel already runs: it is already where it should be.
            if desktop::wants_hidden(&args) {
                return;
            }
            show_main(app);
        }))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| desktop::on_shortcut(app, shortcut, event.state))
                .build(),
        )
        .plugin(tauri_plugin_autostart::Builder::new().arg(desktop::HIDDEN_ARG).build())
        .plugin(tauri_plugin_opener::init())
        // The notes folder picker in Settings.
        .plugin(tauri_plugin_dialog::init())
        // Updates come from the GitHub releases (latest.json), signed with the key in tauri.conf.json; the UI
        // asks before installing (src/updates.ts).
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            init_logging(app);
            let path = db_path(app)?;
            let mut store = Store::open(&path).map_err(|e| {
                log::error!("cannot open {}: {e:#}", path.display());
                e
            })?;
            export_drafts(&mut store, &path);
            log::info!("Petrel {} · {}", env!("CARGO_PKG_VERSION"), path.display());
            let args: Vec<String> = std::env::args().collect();
            let capture = wants_capture(&args);
            let picker = wants_picker(&args);
            app.manage(AppState {
                stay_hidden: AtomicBool::new(capture || picker),
                store: Mutex::new(store),
                db_path: path,
                clipboard: Mutex::new(None),
                tray: AtomicBool::new(false),
                quitting: AtomicBool::new(false),
                hotkey: Mutex::new(desktop::Hotkey::default()),
                picker_hotkey: Mutex::new(desktop::Hotkey::default()),
                capture_context: Mutex::new(None),
                last_primary: Mutex::new(None),
                watcher: Mutex::new(None),
            });
            app.manage(warm::State::default());
            app.manage(sync::state());
            app.manage(expand::State::default());
            // Without a tray (no StatusNotifier host on Linux, say), closing the window quits, as before.
            // The Linux tray loads libayatana-appindicator at run time and panics if it is missing.
            match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| tray::build(app))) {
                Ok(Ok(())) => app.state::<AppState>().tray.store(true, Ordering::SeqCst),
                Ok(Err(e)) => log::warn!("no tray icon, closing the window will quit: {e:#}"),
                Err(_) => log::warn!(
                    "no tray icon (is libayatana-appindicator installed?); closing the window will quit"
                ),
            }
            if desktop::start_hidden(app.handle(), &args) {
                app.state::<AppState>().stay_hidden.store(true, Ordering::SeqCst);
                log::info!("started hidden in the tray");
            }
            desktop::init(app.handle());
            expand::init(app.handle());
            let root = {
                let state = app.state::<AppState>();
                let default = notes::default_root(&state.db_path);
                let mut store = state.store.lock().map_err(|_| anyhow::anyhow!("store lock poisoned"))?;
                store.notes_root_or(&default)
            };
            match root {
                Ok(r) => {
                    let _ = std::fs::create_dir_all(&r);
                    watch::start(app.handle(), &r);
                }
                Err(e) => log::warn!("no notes folder to watch: {e:#}"),
            }
            // Petrel's own title bar is for Windows, as in Tern. On Linux the window manager frames the main
            // window (Hyprland draws no frame at all), and the UI leaves the window buttons out.
            #[cfg(target_os = "linux")]
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.set_decorations(true);
            }
            // Housekeeping a minute after start, off the way of the first window (it thins note histories in the
            // folder too), then daily: Petrel can stay open for weeks.
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let mut wait = std::time::Duration::from_secs(60);
                loop {
                    std::thread::sleep(wait);
                    wait = SWEEP_EVERY;
                    let state = handle.state::<AppState>();
                    let Ok(mut store) = state.store.lock() else { return };
                    sweep(&mut store);
                }
            });
            if app.state::<AppState>().tray.load(Ordering::SeqCst) {
                prewarm(app.handle());
            }
            sync::start(app.handle());
            if capture {
                open_capture(app.handle());
            }
            if picker {
                open_picker(app.handle());
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            commands::rescue_text,
            commands::close_window,
            commands::show_window,
            commands::close_capture,
            commands::open_capture_window,
            commands::capture_context,
            commands::open_picker_window,
            commands::close_picker,
            paste::paste_into_front,
            warm::window_ready,
            sync::sync_status,
            calendar::calendar_status,
            calendar::calendar_set_on,
            calendar::calendar_day,
            sync::sync_log,
            sync::sync_setup,
            sync::sync_sign_in,
            sync::sync_sign_out,
            sync::sync_set_on,
            sync::sync_now,
            commands::show_note_in_main,
            commands::find_in_main,
            commands::copy_text,
            commands::desktop_settings,
            commands::ui_settings,
            commands::set_ui_setting,
            commands::set_hotkey,
            commands::set_autostart,
            commands::trigger_status,
            commands::set_global_triggers,
            commands::trigger_popup_payload,
            commands::close_trigger_popup,
            commands::resize_trigger_popup,
            commands::complete_trigger_popup,
            notes::notes_info,
            notes::set_notes_root,
            notes::scan_notes,
            notes::list_notes,
            notes::scratch_page,
            notes::save_scratch_page,
            notes::find_notes,
            notes::search_notes,
            notes::note_folders,
            notes::sidebar_counts,
            notes::collection_template,
            notes::take_task,
            notes::set_collection_template,
            notes::peek_notes,
            notes::similar_notes,
            notes::trash_items,
            notes::trash_peek,
            notes::trash_restore,
            notes::trash_empty,
            notes::open_note,
            notes::peek_note,
            notes::create_note,
            notes::save_note,
            notes::rename_note,
            notes::pin_note,
            notes::set_note_tags,
            notes::trash_note,
            notes::capture_note,
            notes::move_note,
            notes::merge_note,
            notes::undo_note,
            notes::note_versions,
            notes::note_version_text,
            notes::restore_note_version,
            notes::record_copy,
            notes::copy_counts,
            notes::copy_counts_in,
            notes::open_tasks,
            notes::tick_task,
            notes::conflicts,
            notes::create_folder,
            notes::rename_folder,
            notes::trash_folder,
            notes::reveal_folder,
            notes::settle_conflict,
            commands::read_clipboard,
            notes::link_targets,
            notes::resolve_link,
            notes::backlinks,
            notes::link_mention,
            notes::day_note,
            notes::file_into_day,
            notes::notes_between,
            notes::notes_having,
            notes::topic_faces,
            notes::set_topic_face,
            notes::save_attachment,
            notes::attachment,
            ai::ai_status,
            ai::set_ai_key,
            ai::ai_write,
            ai::ai_ask,
            ai::ai_suggest_home,
            ai::ai_related,
            ai::ai_week,
            ai::ai_cancel,
            ai::set_ai_models,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Petrel")
        .run(|app, event| {
            // The last window closed: keep running in the tray unless Quit was chosen. `app.exit` (a code) passes.
            if let tauri::RunEvent::ExitRequested { code: None, api, .. } = event {
                let Some(state) = app.try_state::<AppState>() else { return };
                if state.tray.load(Ordering::SeqCst) && !state.quitting.load(Ordering::SeqCst) {
                    api.prevent_exit();
                }
            }
        });
}
