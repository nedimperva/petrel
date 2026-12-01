//! Hyprland (Omarchy) tiles every new window, and its window-rule syntax changed between releases, so a rule in
//! the README is not enough. When the capture window, picker, or trigger popup is shown under Hyprland, Petrel
//! asks it directly (`hyprctl`) to float the window, size it, place it (centred or next to the cursor) and pin it,
//! so it shows on every workspace and stays above the tiled windows. Nothing happens anywhere else, or if
//! `hyprctl` is missing.

/// Arranges the window with this title, centred, once it is mapped. Runs in the background; failures are logged.
pub fn arrange(title: &'static str, width: u32, height: u32) {
    arrange_at(title, width, height, None);
}

/// Arranges the window with this title, optionally placing it at `(x, y)` (logical screen coordinates) instead of
/// centring it. Used by the compact global trigger popup to open next to the cursor.
pub fn arrange_at(title: &'static str, width: u32, height: u32, pos: Option<(i32, i32)>) {
    #[cfg(target_os = "linux")]
    {
        if std::env::var_os("HYPRLAND_INSTANCE_SIGNATURE").is_none() {
            return;
        }
        std::thread::spawn(move || {
            if let Err(e) = linux::arrange(title, width, height, pos) {
                log::warn!("arranging {title} on Hyprland: {e:#}");
            }
        });
    }
    #[cfg(not(target_os = "linux"))]
    let _ = (title, width, height, pos);
}

/// Clamps a `(cx, cy)` cursor anchor inside `(mon_x, mon_y, mon_w, mon_h)` so a `w × h` popup stays fully visible,
/// opening slightly below-right of the cursor and flipping above/left when near a screen edge.
#[cfg_attr(not(any(target_os = "linux", windows, test)), allow(dead_code))]
pub fn place_near_cursor(cursor: (i32, i32), size: (i32, i32), work: (i32, i32, i32, i32)) -> (i32, i32) {
    let (cx, cy) = cursor;
    let (w, h) = size;
    let (mon_x, mon_y, mon_w, mon_h) = work;
    let pad = 8;
    let right = mon_x + mon_w - pad;
    let bottom = mon_y + mon_h - pad;
    let mut x = cx + 10;
    let mut y = cy + 18;
    if x + w > right {
        x = (cx - w - 10).max(mon_x + pad);
    }
    if y + h > bottom {
        y = (cy - h - 12).max(mon_y + pad);
    }
    (x.clamp(mon_x + pad, (right - w).max(mon_x + pad)), y.clamp(mon_y + pad, (bottom - h).max(mon_y + pad)))
}

/// Queries Hyprland for the cursor position and clamps a `w × h` popup to the focused monitor's logical bounds.
#[cfg(target_os = "linux")]
pub fn cursor_popup_pos(w: u32, h: u32) -> Option<(i32, i32)> {
    linux::cursor_popup_pos(w, h)
}

/// The Lua dispatches for one window, given what Hyprland says about it. Omarchy runs Hyprland 0.56, which takes
/// `hl.dsp.*` expressions and rejects the old `setfloating`/`resizewindowpixel` syntax. Floating comes first:
/// Hyprland refuses to pin a tiled window. `pin` is sent only when the window is not pinned yet.
#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
fn commands(
    address: &str,
    floating: bool,
    pinned: bool,
    width: u32,
    height: u32,
    pos: Option<(i32, i32)>,
) -> Vec<String> {
    let window = format!("address:{address}");
    let mut out = Vec::new();
    if !floating {
        out.push(format!(r#"hl.dsp.window.float({{ action = "on", window = "{window}" }})"#));
    }
    out.push(format!(
        r#"hl.dsp.window.resize({{ x = {width}, y = {height}, relative = false, window = "{window}" }})"#
    ));
    if let Some((x, y)) = pos {
        out.push(format!(
            r#"hl.dsp.window.move({{ x = {x}, y = {y}, relative = false, window = "{window}" }})"#
        ));
        // Only the trigger popup is placed at a position. It opens centred on the window being typed in, away from
        // the mouse, so with `follow_mouse` the first nudge of the mouse would focus another window and the popup
        // would close on blur. It keeps the focus while it is on screen; Hyprland drops the rule when it hides.
        out.push(format!(
            r#"hl.dsp.window.set_prop({{ prop = "stay_focused", value = "1", window = "{window}" }})"#
        ));
    } else {
        out.push(format!(r#"hl.dsp.window.center({{ window = "{window}" }})"#));
    }
    out.push(format!(r#"hl.dsp.focus({{ window = "{window}" }})"#));
    if !pinned {
        out.push(format!(r#"hl.dsp.window.pin({{ action = "on", window = "{window}" }})"#));
    }
    out
}

#[cfg(target_os = "linux")]
mod linux {
    use std::process::Command;
    use std::time::Duration;

    use anyhow::{bail, Context, Result};
    use serde_json::Value;

    /// Where the trigger popup opens. Wayland apps do not say where their text caret is (AT-SPI gave nothing from
    /// Chromium and zeros from GTK on Omarchy, 2026-12-01), and the mouse is often far from the text, so the popup
    /// opens centred on the window being typed in, and at the mouse only when no window has focus.
    pub fn cursor_popup_pos(w: u32, h: u32) -> Option<(i32, i32)> {
        std::env::var_os("HYPRLAND_INSTANCE_SIGNATURE")?;
        let (w, h) = (w as i32, h as i32);
        let active = Command::new("hyprctl")
            .args(["activewindow", "-j"])
            .output()
            .ok()
            .and_then(|o| serde_json::from_slice::<Value>(&o.stdout).ok())
            .and_then(|v| {
                let at = v["at"].as_array()?;
                let size = v["size"].as_array()?;
                Some((
                    at[0].as_i64()? as i32,
                    at[1].as_i64()? as i32,
                    size[0].as_i64()? as i32,
                    size[1].as_i64()? as i32,
                ))
            })
            .filter(|&(_, _, aw, ah)| aw > 0 && ah > 0);
        let (cx, cy) = match active {
            // `place_near_cursor` opens below-right of its anchor, so this anchor centres the popup on the window.
            Some((ax, ay, aw, ah)) => (ax + aw / 2 - w / 2 - 10, ay + ah / 2 - h / 2 - 18),
            None => {
                let cur_out = Command::new("hyprctl").args(["cursorpos", "-j"]).output().ok()?;
                let cur: Value = serde_json::from_slice(&cur_out.stdout).ok()?;
                (cur["x"].as_i64()? as i32, cur["y"].as_i64()? as i32)
            }
        };

        let mon_out = Command::new("hyprctl").args(["monitors", "-j"]).output().ok()?;
        let mons: Value = serde_json::from_slice(&mon_out.stdout).ok()?;
        let list = mons.as_array()?;
        let m = list.iter().find(|m| m["focused"].as_bool() == Some(true)).or_else(|| list.first())?;
        let mx = m["x"].as_i64().unwrap_or(0) as i32;
        let my = m["y"].as_i64().unwrap_or(0) as i32;
        let scale = m["scale"].as_f64().filter(|&s| s > 0.1).unwrap_or(1.0);
        let mw = (m["width"].as_f64().unwrap_or(1920.0) / scale).round() as i32;
        let mh = (m["height"].as_f64().unwrap_or(1080.0) / scale).round() as i32;
        Some(super::place_near_cursor((cx, cy), (w, h), (mx, my, mw, mh)))
    }

    fn dispatch(cmd: &str) -> Result<String> {
        let out = Command::new("hyprctl").args(["dispatch", cmd]).output()?;
        let said = String::from_utf8_lossy(&out.stdout).trim().replace('\n', " ");
        log::info!("hyprctl dispatch {cmd} -> {said}");
        if !out.status.success() || said.contains("error") {
            bail!("hyprctl dispatch {cmd} said {}: {said}", out.status);
        }
        Ok(said)
    }

    pub fn arrange(title: &str, width: u32, height: u32, pos: Option<(i32, i32)>) -> Result<()> {
        let me = u64::from(std::process::id());
        // The window is mapped a moment after Tauri shows it; a first webview can take a few seconds.
        for _ in 0..100 {
            let out = Command::new("hyprctl").args(["clients", "-j"]).output().context("running hyprctl")?;
            let clients: Value = serde_json::from_slice(&out.stdout).context("reading hyprctl clients")?;
            let list = clients.as_array().cloned().unwrap_or_default();
            // Ours by pid when Hyprland says so; by title alone otherwise (some setups report the webview's pid).
            // The webview may retitle the window from the page: the title it opened with counts too.
            let named = |c: &&Value| c["title"] == title || c["initialTitle"] == title;
            let found = list
                .iter()
                .find(|c| named(c) && c["pid"].as_u64() == Some(me))
                .or_else(|| list.iter().find(named));
            if let Some(c) = found {
                let address = c["address"].as_str().context("a client without an address")?;
                let cmds = super::commands(
                    address,
                    c["floating"].as_bool().unwrap_or(false),
                    c["pinned"].as_bool().unwrap_or(false),
                    width,
                    height,
                    pos,
                );
                for cmd in &cmds {
                    if let Err(e) = dispatch(cmd) {
                        // If a Hyprland version rejects `window.move`, fall back to centring so the popup stays usable.
                        if cmd.contains("window.move(") {
                            log::warn!("{e:#}; falling back to center");
                            let fallback =
                                format!(r#"hl.dsp.window.center({{ window = "address:{address}" }})"#);
                            dispatch(&fallback)?;
                        } else {
                            return Err(e);
                        }
                    }
                }
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        bail!("no window called {title} appeared in hyprctl clients within 5 s")
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn floats_then_pins_only_once() {
        let c = super::commands("0xabc", false, false, 620, 440, None);
        assert!(c[0].starts_with(r#"hl.dsp.window.float({ action = "on", window = "address:0xabc" })"#));
        assert!(c.contains(
            &r#"hl.dsp.window.resize({ x = 620, y = 440, relative = false, window = "address:0xabc" })"#
                .to_string()
        ));
        assert!(c.last().unwrap().starts_with(r#"hl.dsp.window.pin({ action = "on""#));
        let again = super::commands("0xabc", true, true, 620, 440, None);
        assert!(!again.iter().any(|c| c.contains("float(") || c.contains("pin(")));
    }

    #[test]
    fn moves_to_cursor_when_position_given() {
        let c = super::commands("0xabc", false, false, 360, 240, Some((420, 310)));
        assert!(c.contains(
            &r#"hl.dsp.window.move({ x = 420, y = 310, relative = false, window = "address:0xabc" })"#
                .to_string()
        ));
        assert!(!c.iter().any(|x| x.contains("window.center(")));
        assert!(c.iter().any(|x| x.contains(r#"prop = "stay_focused", value = "1""#)));
    }

    #[test]
    fn place_near_cursor_flips_at_screen_edges() {
        assert_eq!(super::place_near_cursor((100, 100), (360, 240), (0, 0, 1920, 1080)), (110, 118));
        // Near bottom-right corner: flips left and up inside monitor bounds.
        assert_eq!(super::place_near_cursor((1850, 1000), (360, 240), (0, 0, 1920, 1080)), (1480, 748));
    }
}
