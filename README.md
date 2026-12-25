# Petrel

**Quick notes and capture, as Markdown files in one folder. Minimal, keyboard-first, for Linux and Windows.**

Rust · Tauri 2 · SolidJS · SQLite (index only) · MIT

Petrel is a personal tool. You press a key, type, and it is saved as a `.md` file. Captures land in `inbox/`;
later you file them into a note or a collection. Collections are just folders (Notes, Prompts, Snippets, Songs,
…) and their notes are easy to find and copy, with `{{blanks}}` you fill in as you copy. Claude can tidy,
shorten, continue or explain your text and answer questions from your notes, but only when you ask.

- **Files are the truth.** Every note is a plain Markdown file in a folder you pick. The SQLite database is only an
  index and can be rebuilt. If a file changed in another app while you were editing, both texts are kept.
- **Sync with Google Drive, built in.** Settings › Sync keeps your folder and `My Drive/Petrel` the same on every
  computer you sign in on, Windows and Linux alike, with no sync app: a save goes up a couple of seconds later,
  changes come down every 30 seconds and when you come back to the window, and offline changes wait. A note changed
  on two computers is merged when the edits are in different places and keeps both texts when they clash; a note's
  history (`Ctrl H`) syncs too. Quit gives sync up to five seconds first, and Settings › Sync lists what it did lately. It needs a Google Cloud client of your
  own (Settings › Sync lists the three steps) and asks only for the files Petrel makes (`drive.file`).
- **Capture from anywhere.** `Ctrl Alt Space` (or a compositor keybind on Wayland), the tray,
  `petrel --new "text"`, `echo text | petrel --stdin`. Text selected in the app you were in comes along as a quote
  with where it came from. `@recipes`, `@today` or a day (`@fri`, `@nov20`) in a capture files it there,
  `@Groceries` adds it to that note (`#` stays a heading). Opened again within two minutes, the window adds to
  the last capture.
- **File it later, one card at a time.** Inbox review (`r` in the library): a number files a capture, the places
  you use most come first. Collections get a colour and a mark of their own (`t`).
- **A page for today.** `Ctrl D` opens `journal/YYYY-MM-DD.md`; `Alt ←` and `Alt →` go through the days. On
  today's page, Enter on an empty line starts the next entry with the time.
- **Pictures.** Paste or drop one into a note: it is saved next to the note in `attachments/` and moves with it.
- **Copy is the action.** `Ctrl K` has Copy, Copy as Markdown and Copy formatted. The quick picker
  (`Ctrl Shift Space`) finds a prompt or snippet from any app, fills its blanks and copies it; what you used in that app
  comes first. Blanks can fill themselves (`{{clipboard}}`, `{{today}}`, `{{selection}}`), offer choices
  (`{{tone: formal / casual}}`) and remember your last answers. `## headings` in a prompt or snippet are versions of it.
  Put a `;trigger` line at the top of any copyable note (or inside each `## version`): typing `;trigger` + `Space`
  auto-expands a single match — inside Petrel and system-wide in other apps (Settings › Keys; on Linux needs
  `input` group access plus `wtype` on Wayland or `xdotool` on X11) — and opens a compact popup next to your cursor
  when multiple versions or `{{blanks}}` need your choice.
- **Two notes at once.** `Ctrl \` opens a second note beside the one you write in; `Ctrl Tab` goes back to the
  last one. A note with headings shows them in the margin.
- **The folder is live.** A note changed by sync or another app reloads where you were; a note changed in two places waits
  in the inbox and shows on the page what differs. Pasted web pages come in as clean Markdown.
- **AI on request.** `Ctrl J` on a note: tidy, shorten, make a list, continue, or a custom ask. The change is
  shown on the page, old words struck through, until you keep or drop it; a version is taken first. Your own prompts (the Prompts
  collection) are on `Ctrl J` too. `Ctrl K` then a question asks your notes, and `Tab` asks again. The week is a page:
  what you wrote, what is still open, and a few sentences on it when you ask. Needs an
  Anthropic API key in Settings, kept in the OS keyring.
- **Never loses text.** Autosave, versions (`Ctrl H`, kept in the folder as `.history/`), deleted notes go to `.trash/` in the folder, undo with `z`. `Ctrl K` › Trash shows what is there, puts a note back where it was, and empties only what is older than thirty days.

## Keys

| Where | Keys |
|---|---|
| Anywhere | `Ctrl K` search, commands or ask (`in:travel`, `is:pinned`, `when:today`, `when:week`, `has:link`, `has:picture`, `has:task`; a plain "today" or "pinned" is offered as a filter, Tab takes it) · `Ctrl P` find a note · `Ctrl N` new note · `Ctrl D` today's page · `Ctrl L` library · `Ctrl 0` the sidebar · `Ctrl Tab` the note before (hold `Ctrl` for the last few) · `Ctrl Shift Enter` a note beside · `Ctrl ,` settings |
| Settings | `Ctrl ,` or the sliders at the foot of the sidebar: General, Writing, Look, Capture, Keys (click a shortcut, press the new keys; on Omarchy the capture and picker show the `bind` line to copy), AI, About |
| Shortcuts | `Ctrl /`, or `?` when not typing: every shortcut on this computer |
| Sidebar | click a collection to open its list in the sidebar's place, `Esc` or `‹` goes back · `F2` or a double-click renames it · right-click or `⋯`: colour and mark, pages or to copy, a collection inside, show in the folder, the trash · `+` beside Collections makes one |
| Ctrl K | the last row asks your notes · an answer: `Tab` ask again · `Ctrl Enter` save the exchange · "Open tasks in every note": `x` tick · `Enter` open · `Esc` in a panel goes back to Ctrl K |
| Today's page | opens on a new line with the time · `Alt ←` `Alt →` other days · `Enter` on an empty line stamps the time · the week is in the margin and in `Ctrl K` |
| A note | headings, links and related notes in the right margin · `Ctrl J` or `/` on an empty line: the AI menu (`↑` `↓` choose, type to find your prompts or to ask) · `Ctrl Shift C` copy as Markdown · `Ctrl H` history (`↑` `↓` earlier texts, `Enter` brings one back) · `Ctrl M` move it · `[[` link · `Alt Enter` follow it · `Shift Enter` open it beside, to read until you click in it · `Esc` close the note beside |
| Library | a list beside the item, always open · `↑` `↓` or `j` `k` move · `Enter` copy (in the inbox: file) · `c` copy · `e` edit · `p` pin · `t` look, and pages or things to copy · `/` filter · `m` move, `d` delete, `r` one at a time in the inbox · `z` undo · `Esc` back to the page you came from |
| Inbox review | `1`–`6` file · `/` somewhere else · `Space` keep for later · `e` edit · `d` delete · `s` suggest a home · `z` undo · `Esc` stop |
| An opened card | `Enter` copy (fill the blanks first) · `Tab` next blank · `Alt ←` `Alt →` other versions · `↑` earlier answers · `1`–`9` pick a choice · `e` edit · in the inbox: `m` move · `s` suggest a home · `1`–`3` pick one · `d` delete |
| To settle (in the inbox) | `↑` `↓` the note now or the other one · `Enter` keep the one shown · `b` keep both · `Esc` later |
| Capture window | `@topic`, `@today`, `@fri`, `@nov20` or `@Note` says where it goes · `Ctrl D` today's page or the inbox · `Ctrl Tab` to Copy · `Esc` done (an empty capture is dropped) · `Ctrl Enter` done, or a new capture when adding to the last one |
| Quick picker | type to find (things to copy; matching notes after them) · `Enter` paste into the app you came from, or look in your notes when there is nothing to copy (`Shift Enter` into a terminal; on Linux it needs `wtype`, or `xdotool` on X11) · `Ctrl Enter` only copy · with no app known, `Enter` copies · `Alt ←` `Alt →` other versions · `Tab` next blank · `Ctrl O` open in Petrel |

The design: [docs/design/petrel.md](docs/design/petrel.md). Notes rules: [docs/design/notes.md](docs/design/notes.md).
Command line: [docs/cli.md](docs/cli.md).

## Building from source

Linux (Arch, including Omarchy):

```
sudo pacman -S --needed base-devel rustup nodejs npm webkit2gtk-4.1 librsvg libayatana-appindicator libsecret gnome-keyring
rustup default stable
```

Linux (Debian/Ubuntu):

```
sudo apt install build-essential curl wget file pkg-config libwebkit2gtk-4.1-dev librsvg2-dev
curl https://sh.rustup.rs -sSf | sh
```

Windows: Rust from [rustup.rs](https://rustup.rs) (MSVC toolchain) and the Visual Studio Build Tools with
"Desktop development with C++". Windows 11 has the WebView2 runtime already.

Then, on any system:

```
npm install
npm run tauri dev       # the app, with hot reload for the UI
npm run tauri build     # an installer: .msi/.exe on Windows, .deb/.rpm/.AppImage on Linux

cargo test --workspace                                        # all tests
cargo run --release -p petrel-core --example notes_bench      # the speed table on 5,000 generated notes
scripts/kill-test.sh                                          # type, kill -9, see what survived
```

To work on the UI alone, `npm run dev` and open [http://localhost:1420](http://localhost:1420): without Tauri the
UI runs against a fake in-memory store.

Debug builds keep their database at `<app data>/dev/petrel.db`, apart from an installed Petrel's. On Wayland,
Petrel sets `WEBKIT_DISABLE_DMABUF_RENDERER=1` itself (set it to `0` to opt out). On Hyprland the window class is
`petrel`; to float it: `windowrulev2 = float, class:^(petrel)$`.

`petrel --capture` opens the small capture window (or focuses it), `petrel --picker` the quick picker; a second
launch hands the flag to the running Petrel. Bind them in Hyprland:

```
bind = SUPER, N, exec, petrel --capture
bind = SUPER, V, exec, petrel --picker
```

On Wayland no app can grab a key for itself, so `Ctrl Shift Space` does nothing until it is bound as above
(`bind = CTRL SHIFT, SPACE, exec, petrel --picker` if you want that key). If the picker still tiles, Petrel's log
(`~/.local/share/io.github.nedimperva.petrel/petrel.log`) has a `hyprctl` line with what Hyprland answered.

On Hyprland (Omarchy) Petrel floats the Quick Bar, sizes it, centres it and pins it to every workspace
itself, through `hyprctl`, each time it opens, so no window rule is needed. If you want rules anyway: every Petrel
window shares the app id, so match by title. Hyprland before 0.48:

```
windowrulev2 = float, title:^(Petrel quick bar)$
windowrulev2 = center, title:^(Petrel quick bar)$
windowrulev2 = pin, title:^(Petrel quick bar)$
```

From 0.48 `windowrulev2` is gone and `windowrule` takes the same arguments (`windowrule = float, title:^(Petrel
quick bar)$`, and the same for `center` and `pin`). Hyprland 0.53 changed rules to `match:` fields with
effects (`windowrule = match:title ^(Petrel quick bar)$, float on, center on, pin on`); check the Hyprland
wiki for the version you run.

`Esc` or `Ctrl Enter` saves and closes it; `@recipes`, `@today`, `@fri` or `@Groceries` says where it goes, and so
does the place in its bar. The capture window stays on top.
Opened again within two minutes, it adds to the last capture; `Ctrl Enter` makes the new text its own.
In `npm run dev` the capture window is [http://localhost:1420/?capture](http://localhost:1420/?capture).

Petrel keeps running in the tray: closing the window hides it, and the tray menu has Quick Bar · Capture, Quick Bar · Copy, Show,
Pause hotkeys and Quit. On Linux the tray needs `libayatana-appindicator` and a tray host (Waybar's `tray` module on Omarchy); without
one, closing the window quits as before. On Windows a left click on the icon shows the window.

`Ctrl Alt Space` opens the capture window and `Ctrl Shift Space` the quick picker from any app on Windows and X11 (change
them or turn them off in Settings, `Ctrl ,`; pause them from the tray). On Wayland apps can't grab keys, so bind
`petrel --capture` and `petrel --picker` in the compositor as above. In `npm run dev` the picker is
[http://localhost:1420/?picker](http://localhost:1420/?picker). Settings also has "Start at login", which starts Petrel hidden in the tray.

Text from the command line goes straight to `inbox/` without a window ([docs/cli.md](docs/cli.md)):

```
petrel --new "call the bank" --tag errand
git log -1 | petrel --stdin --tag git
```

## Releases and updates

Installers are on the [releases page](https://github.com/nedimperva/petrel/releases): the `-setup.exe` for
Windows, the `.AppImage` or `.deb` for Linux. Petrel looks for a new version at start and every six hours and shows
a notice; it installs only when you press Install and restart (Settings › General turns the looking off). The
AppImage and the Windows install update themselves; a `.deb` is updated by installing the new one.

To make a release:

```sh
node scripts/version.mjs 0.2.0          # tauri.conf.json, package.json, Cargo.toml
git commit -am "Petrel 0.2.0"
git tag v0.2.0 && git push && git push origin v0.2.0
```

`.github/workflows/release.yml` builds both, signs the update files with the key in the repo secrets
(`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`; the public half is in `tauri.conf.json`) and
publishes the release with `latest.json`. Keep the private key safe: without it no installed Petrel will accept an
update.

## Project layout

```
crates/petrel-core/      the engine (Rust, no UI)
  src/notes.rs           the notes folder: scan, index, save with conflict copies, move, merge, trash, versions
  src/links.rs           [[links]] and backlinks
  src/store.rs           SQLite schema, migrations with backup, settings, the old drafts tables
  examples/notes_bench.rs  timings on a folder of 5,000 notes
src-tauri/               the desktop shell and CLI: commands, windows (main, capture, picker), tray, hotkeys, AI
src/                     the UI (SolidJS): title bar, card library, the writing page, command bar, picker
```

## License

[MIT](LICENSE) © Nedim Perva.
