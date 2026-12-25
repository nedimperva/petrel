# Petrel: notes for agent sessions

Petrel is a personal, local-first, keyboard-first notes and quick-capture app for Linux and Windows. Notes are
Markdown files in one folder; a Rust engine (`crates/petrel-core`) indexes them in SQLite, a Tauri 2 shell
(`src-tauri`) adds windows, tray, hotkeys and AI, and a SolidJS UI (`src`) draws it. The README covers setup and
keys; `docs/design/petrel.md` is the design; this file covers state and decisions that aren't visible from the code.

## Where things stand (2026-12-25)

- **Fifteen to polish (owner said "implement all" 2026-12-25, canvas
  https://claude.ai/artifact/CpNjxCTy43DzwLLT4CaK7m), branch `claude/project-thread-a8jla0`, one commit per batch:**
  summary in `docs/design/petrel.md` › Fifteen to polish. `src/versions/` shows every change on the page (it replaced
  `aiPreview.ts` and the history panel; `library/Settle.tsx` is a page that uses it), the week is
  `src/journal/Week.tsx`, blanks' state is `src/collection/blankState.ts`, a list's second line is
  `src/library/rowLine.ts`. There is no `<kbd>` and no `Kbd`/`KeyHints` left. The note beside is read until it is clicked.
  A page's handle is undefined once the page is gone (`ref` in `NotePage`), or the title bar names the last note's place.
  About 120 rules in `library.css` are left from the old grid library and unused. JS is 336 kB gz, every chunk together.
  Tried in a browser against the fake store (light, dark, 820 and 600 px wide) and in the real Linux window under Xvfb
  with `xdotool` (filing, settling, history, trash, the week, two pages, a restart, the Quick Bar bringing up the main
  window; without a window manager the keys go to the window under the pointer). Not tried: Windows, the trigger popup
  in another app, paste, a real AI key.

- **Calmer screens (owner said yes to rows 1 and 2, then to the rest, 2026-12-22, canvas
  https://claude.ai/artifact/QfMMkq7SP5SRFUZtESZ3Sd), branch `calmer-screens`:** all nine rows; summary in
  `docs/design/petrel.md` › Calmer screens. One column on the left (`src/Rail.tsx`; an open list takes the places'
  room, `Esc` or `‹` back) and a text column that never moves (`--col-left` in `base.css`). The inspector drawer is
  the margin, `.note-about`. One small menu, `.menu.mini`, for Ctrl J, Move, "Copy as…" and the capture's places. In
  the Quick Bar **`Enter` pastes and `Ctrl Enter` copies** (swapped from before). `learned.ts` and the key lines are
  gone. A `<Show>` whose child reads the value while closing must be `keyed` (Move stayed open without it). Tried in a
  browser against the fake store; not on Windows, so the paste into a real app is not tried.

- **One workspace and one Quick Bar (owner's own commit 313f004, 2026-11-28) plus polish (board
  https://claude.ai/artifact/T4XL2QdHgvQyuYqTvTQJFL), same branch:** the capture window and the picker are one
  window, label `quickbar` (`src/QuickBar.tsx`, tabs Copy and Capture); the library, reader and review were folded
  into `src/library/WorkspaceList.tsx` beside the stage (`Sheet.tsx` for a card or a capture). Copy shows only
  things to copy (owner, 2026-11-28: pages are found with Ctrl K). Styles for the Quick Bar target `.quickbar` and
  `.qb-capture`; the old `.capture` and `.picker` window rules are gone. Capture has no foot (option C of
  https://claude.ai/artifact/TNrBSfwSByT3dckb1RXWZV). Motion is feedback only; open, close and key actions are
  instant (rules together in `windows.css`, hover behind a fine-pointer media query). Summary in `docs/design/petrel.md` › Polish
  for one workspace. Tried in a browser against the fake store; not on Windows.

- **Ten to make better (owner picked all ten 2026-11-27, board https://claude.ai/artifact/BuHpTWwQPmR31DSssJWMmL),
  branch `claude/project-thread-w42ypd`:** summary in `docs/design/petrel.md` › Ten to make better. Conflict copies
  are dropped from every note list in `api()` (`notes/conflict.ts`); a copy is reached through Ctrl K's "to settle"
  mark or the library's settle card. Day pages are named with `listName` in lists. Tried in a browser against the
  fake store; not tried on Windows.

- **The 17 November list (owner picked 2026-11-19, list https://claude.ai/artifact/PJA2vRcgFnSSPGLYob8tVy), branch
  `claude/project-thread-uvzutg`, one commit per batch:** items 1–11, 13–21, 24, 26–28, 35, 42–44, 46; summary in
  `docs/design/petrel.md` › The 17 November list. The drafts engine is gone (only `export_drafts_once` reads the
  old tables). Styles live in `src/styles/` by window: shared ones in `main.tsx`, main-window ones in `App.tsx`;
  a rule the capture window or picker needs must be in a shared file. `petrel mcp` and the terminal commands go
  through `petrel_core::outside` and its `Scope`. Calendar needs the Calendar API on in the owner's Google project
  and a new sign-in. Not tried: Claude Desktop against a real install, the calendar against Google, the picker's
  prompt run with a real key, the AUR package build.

- **Review picks (owner asked 2026-11-16, list https://claude.ai/artifact/DwnzLPdrfqZobjj2mWSTwV), branch
  `claude/project-thread-gquwlx`, PR #14, one commit per batch:** items 1–11, 14–21, 23, 25–29, 35, 37, 45–50 and
  52–56; summary in `docs/design/petrel.md` › The review picks. New places: `src/editor/marks.ts` (quiet Markdown,
  code, tables), `src/editor/findBar.ts`, `notes/fold.rs` and `notes/passages.rs`, `notes/trash.rs`, `merge.rs`
  (three-way line merge used by sync, bases in `<data dir>/sync-<hash>.base/`), `src-tauri/src/paste.rs`,
  `src/ai/usage.ts` (prices per million tokens, update when they change), `src/ai/asks.ts` (`ui.asks`),
  `src/palette/Trash.tsx`. The sync log is `<data dir>/sync-<hash>.log.json`. Tried in a browser against the fake
  store (`?synced` starts it signed in) and the Windows build type-checks (`cargo check --target
  x86_64-pc-windows-gnu`); not tried: paste into a real app, the last sync on Quit, a merge against real Drive.

- **Polish and Drive sync (owner asked 2026-11-14, page https://claude.ai/artifact/HTT8hZAXAQUPnkBXeDwzJW), branch
  `claude/project-thread-8gux00`:** all 12 polish items: the capture window and the picker are warm (`src-tauri/src/
  warm.rs`, `src/warm.ts`: made once, hidden on Esc, the page reloads itself to wait), each window loads only its
  own screens, Ctrl K opens on notes, every key label comes from `keyLabel` in `src/keys.ts`, cards share
  `src/library/CardText.tsx`, a new collection from `@` takes Enter twice. Google Drive sync, built in: the engine
  is `crates/petrel-core/src/sync.rs` (three-way per file against the last synced md5, state in
  `<data dir>/sync-<hash>.json`, conflicts as `Title (conflict …)` copies), Drive is `src-tauri/src/drive.rs`
  (`drive.file` scope, `My Drive/Petrel`, changes.list page token), sign-in `src-tauri/src/google.rs` (loopback +
  PKCE; refresh token and client secret in the keyring), the loop `src-tauri/src/sync.rs`, UI
  `src/settings/SyncSection.tsx` and the sidebar foot. Note versions are also files in `<folder>/.history/<stem>/`
  (`notes/history.rs`) so Ctrl H syncs. The owner makes his own Google Cloud client. Tried against a stand-in Drive
  (`src-tauri/tests/fake_drive.py`), not yet against Google.

- **Coherence pass (owner asked 2026-11-11), branch `claude/project-thread-4an9hg`, PR to `main`:** the model and
  the key grammar are at the top of `docs/design/petrel.md` (write, find, copy; three kinds of screen; one meaning
  per key). Collections are pages or things to copy (`copy: yes|no` in `.petrel`, `toCopy` in
  `src/library/faces.ts`); the library's cards and the picker show only things to copy. `@` is the only capture
  routing sign. Ctrl J and `/` open one AI menu. Review is a mode of the library (`reviewing`), the week and history
  are panels like Ctrl K, Esc from a panel goes back to Ctrl K, conflicts are inbox cards. (The key
  line `KeyHints` is gone since.) On Hyprland `src-tauri/src/hypr.rs` floats, sizes, centres and pins the capture
  window and the picker through `hyprctl` (not tried on Linux).
- **Settings and keys (owner asked 2026-11-12), same branch:** Settings is a screen of its own with categories
  (`src/settings/Settings.tsx`); every shortcut is in `src/keys.ts` with Windows and Linux defaults, changeable in
  Settings › Keys for this computer only (`ui.keys`; on Wayland the global ones show a Hyprland `bind` line to copy);
  `Ctrl /` or `?` shows them all (`src/Shortcuts.tsx`). The margin shows only what the note has (headings, links out, links in);
  a new page is only the page (owner, 2026-11-14). hypr.rs also matches a window by `initialTitle`.
- **The next look (owner approved 2026-11-11, canvas https://claude.ai/artifact/6YTYsvgRztVuzNvHvFP2GS, margin
  wider than drawn), same branch:** the sidebar (`src/Sidebar.tsx`: collections made, renamed, trashed through
  `Store::create_folder`/`rename_folder`/`trash_folder` in `crates/petrel-core/src/notes/folders.rs`), the right
  margin (`.note-margin`, a container query on `.page`), Ctrl L as a list and an inline `Sheet`, a quieter AI menu
  that scrolls, today's page opening on a timed new line. The picker's hotkey is `Ctrl Shift Space` (Ctrl Alt V
  was AltGr V, `@` on the owner's Bosnian keyboard); the note beside is `Ctrl Shift Enter`.

- **What next (owner asked 2026-11-13, canvas https://claude.ai/artifact/KJds8Ht5hwaME1ikvB9MzN), on `main`, not
  pushed until he has tried them:** a quiet page (`src/note/quiet.ts`, `ui.quiet`: chrome fades while typing until
  the mouse moves) and `Ctrl M` to move any note (library `m` too); Ctrl K previews the highlighted note, and answers
  cite notes inline (`cite` in `ai.rs` turns `[n]` into `[[Title]]`); the capture window shows where an `@word` will
  file it and the quote is a card; review counts and Claude's three homes on 1–3; the picker fills in beside the
  text and says where a card was used last (`ui.used`, `src/collection/lastUsed.ts`); today's page has the times in
  the gutter and tasks still open from earlier days in the margin; Settings › Look shows each paper as a small page.

- **Redesign implemented (owner decisions 2026-11-09/10, canvas https://claude.ai/artifact/2iMBXDeW8F2UVV1tLguc7g),
  on a PR based on the notes PR (#9).** No actions, no drafts UI, no `petrel://` links, no `petrel run`: those
  modules were deleted (`action.rs`, `host.rs`, `template.rs`, `store_actions.rs`, `src/actions/`, `src/list/`,
  the deep-link plugin). Captures are notes in `inbox/` (`capture_note`); collections are top-level folders; copy
  with `{{blanks}}`; quick picker window (`Ctrl Alt V`, `petrel --picker`, `src/Picker.tsx`); AI in
  `src-tauri/src/ai.rs` (Messages API over `ureq`, key in the keyring) with the rewrite preview in
  `src/note/aiPreview.ts` (now `src/versions/`). Old drafts are exported once to `inbox/` and `drafts/` at start
  (`export_drafts_once`).
- **Second look (2026-11-11, owner rejected the first one as not minimal enough):** frameless windows with
  Petrel's own title bar on Windows (`src/TitleBar.tsx`; Linux gets the WM frame back in `main.rs` setup);
  the app opens on a writing page in `inbox/` (or the last note if left under 10 min ago, setting `last.note`);
  no Home, Inbox or Collection pages; the library is cards on `Ctrl L` (`src/library/`: shelf, collection
  grid, `Sheet.tsx` for an opened card with blank fields). Tern's colours in `tokens.css`.
- **Next ideas (owner picks 2026-11-11, canvas https://claude.ai/artifact/Sw6CPjnpGXY6Vz9LnVCQ5d), branch
  `next-ideas`:** capture routing (`#topic`, `#today`, `>Note`, `src/inbox/route.ts`), the selection as a quote
  (`src-tauri/src/context.rs`: UI Automation on Windows, primary selection + hyprctl on Linux), pictures in
  `<folder>/attachments/` carried on move and merge, inbox review (`src/inbox/Review.tsx`), collection looks in
  `<top>/.petrel`, `p` pins, Ctrl K filters, today's page (`journal/`, `src/journal/`), Linen and clock paper, a
  writing font, the petrel, an optional typing sound, the week on Ctrl J (`ai_week`). Left out by the owner: one line
  from a terminal, the greeting page. Not tried: the selection quote and the browser address in a real window on
  either OS. The owner chose to keep this work on `main` (no PR), 2026-11-11.
- **Twenty more (owner picks 2026-11-11, page https://claude.ai/artifact/Kan675aYKsn9pvSgDMGRqq), on `main`:**
  1, 2, 4–12, 14, 16–19 built; 3, 13, 15, 20 left out. Capture for a day (`dayWord`), keep going
  (`ui.capture.last`), clean paste (`src/editor/paste.ts`), headings in the margin (`src/note/outline.ts`), a note
  beside (`src/note/Beside.tsx`, `Ctrl \`), Back (`Ctrl Tab`, `ui.recent`), paragraph focus (`ui.focus`), blanks
  that fill themselves, choose and remember (`src/blanks.ts`, `src/collection/blankState.ts`, `ui.blanks`),
  versions on one card (`src/collection/versions.ts`, `ui.versions`), picker counts per app (`copied_in.` settings,
  `picker_context`), your prompts on Ctrl J (AI task `prompt`), ask again (`ai_ask` with `earlier` and `notes`),
  the live folder (`src-tauri/src/watch.rs`, `Store::scan_paths`, event `petrel-folder`), settle a conflict
  (`Store::conflicts`/`settle_conflict`, `src/library/Settle.tsx`), open tasks (`Store::open_tasks`/`tick_task`,
  `src/palette/Tasks.tsx`). Engine submodules live in `crates/petrel-core/src/notes/`. Tried in a browser against
  the fake store; not tried: the watcher with Drive for desktop, `Ctrl \` on a Bosnian keyboard (it also matches
  the physical Backslash key), the picker's app ranking and `{{selection}}` in a real window.
- Resources read under App's `<Suspense>` suspend the whole page (focus leaves the editor): new screens use signals.
- Tried headless: the debug build boots under `xvfb-run -a dbus-run-session` (capture, `--new`, `--stdin` and the
  picker work); the UI was driven with Playwright against the fake store (`src/fake.ts`). Not tried: a real
  window on Windows (title bar dragging, window buttons, frameless capture), AI with a real key.
- The drafts tables (schema up to v4) stay in the database so old data can be exported; nothing new writes them.
- Open owner questions: light or dark by default (both exist, system default), whether the warm look is right,
  a local model.

## Design decisions to keep

- **Files are the truth.** The UI never treats SQLite as the source; it can be rebuilt from the folder. Atomic
  writes, conflict copies when the file changed on disk, `.trash/` instead of deletes, a version before risk.
  Rules in `docs/design/notes.md`.
- **AI runs only when the owner asks.** No background calls, no suggestions he did not press a key for. A
  rewrite is shown beside the old text and changes nothing until Keep; a version (`ai`) is taken first.
- **AI calls go from Rust, never the webview.** Key in the keyring (service `petrel`, user
  `anthropic-api-key`); debug builds may read `ANTHROPIC_API_KEY`. Never log or store the key elsewhere.
- **Copy is the only action.** Plain, Markdown, formatted (HTML). Blanks are `{{name}}`, `{{name|default}}`, `\{{`.
- **Local-first, no service.** No account, no telemetry. Sync is the folder (Google Drive or similar).
- **Debug builds use `<data dir>/dev/petrel.db`** and `<data dir>/dev/notes`, never the installed ones.
- **Markdown never becomes trusted HTML in the app.** Answers are escaped before formatting (`answerHtml`).

## Linux / Omarchy notes

Same as Tern's: Arch packages (`webkit2gtk-4.1 libayatana-appindicator librsvg gnome-keyring libsecret`),
`WEBKIT_DISABLE_DMABUF_RENDERER=1` default on Linux, Hyprland tiles new windows (float rule for `petrel-capture`
documented in the README), global shortcuts are the compositor's job on Wayland (`bind = SUPER, N, exec, petrel
--capture`, the same for `--picker`), a keyring must be running for the AI key.

## Conventions

- Rust: `anyhow::Result` in the engine; commands return `Result<T, String>`; serde `camelCase` on the wire; store
  methods synchronous behind a `Mutex`, `spawn_blocking` when slow.
- UI: SolidJS signals, no state library; keyboard handling in `App.tsx`; tokens only; JS bundle budget 300 kB gz
  including CodeMirror (225 kB on 2026-11-10, 270 kB on 2026-11-11 after the twenty more, 276 kB with the fake store; on 2026-11-19 every JS chunk together is 331 kB gz at level 9, main was 320 kB by the same count).
- Comments explain why, not what. Short, plain sentences in docs and UI text.
- Every PR that changes what someone using the app sees adds a line to `CHANGELOG.md` under `## Unreleased` (a release moves it under `## X.Y.Z`), in the user's
  words. The Changelog check fails without one; write `Changelog: none` on its own line in the PR description when
  nobody will notice the change.

## Roadmap

`docs/design/petrel.md` is the current design. `docs/PLAN.md`, `docs/sprints/` and `docs/design/actions.md` are
the old Drafts-shaped plan, kept for history. Work on a branch and open a PR to `main`; `main` must always build.
