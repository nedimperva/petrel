# Changelog

Release notes for Petrel. The release workflow takes a version's notes from its section here; a tag without a
section fails. Keep entries short and in the user's language: what changed for them, not which file moved.

## Unreleased

- If a note cannot be saved, Petrel keeps it open rather than discarding unwritten text when you switch pages.\n  Retry once the problem is resolved. Splitting a capture also keeps both parts when saving fails.
- On Linux, a security update to the library Petrel uses to talk to the desktop (zbus 5.19.2). Another program on your
  computer could make a running Petrel deaf to `petrel --capture` and `petrel --picker` until you restarted it, or make
  it use up memory.

## 0.7.1

- A security update to how Petrel reads JSON (serde_json 1.0.157). Nothing else changes.

## 0.7.0

- The page stays still: the text is one width and starts in one place, and lists, the margin and the reading view no
  longer move or narrow it. New windows open wide enough for the margin beside the text.
- A collection, the inbox or the open tasks opens in the sidebar's place; Esc or ‹ goes back.
- In the Quick Bar, Enter now pastes into the app you came from and Ctrl Enter only copies (the other way round from
  before). Shift Enter pastes into a terminal. When Petrel can't tell which app is in front, Enter copies. A refused
  paste brings the bar back with the reason.
- Ctrl K opens on your last six notes; commands come up as you type.
- Calmer screens: Today, the inbox, things to copy, Ctrl K, the Quick Bar, the Ctrl J and Move menus and Settings lose
  their boxes, icons and key lines. Ctrl J, Move, "Copy as…" and the capture's places share one small menu. Today's
  margin no longer shows history or related notes (history is still on Ctrl H). Ctrl / still lists every key.
- Key hints no longer stand at the foot of the screens, and the setting in Settings › Keys that brought them back is
  gone with them.
- Fixed: Move closes after a pick or Esc, undoing a move shows the old place again, a note opened from a list no
  longer takes the list's keys, and Esc with notes selected only clears the selection.
- Esc from a list, the inbox or the open tasks puts back the page you came from, with the cursor where you left it. A
  page you picked in a list with a click or Enter stays. An empty page only comes from Ctrl N.
- What you open while writing comes up at full strength: History, the margin and a list are no longer faded with the rest.
- Reading (Ctrl E) is the same page in the same place: every line break stays, Today keeps its times, and the foot says
  Reading. In a song the chords sit over their words, while you write too.
- Filing a capture says where it went, in the capture's own words, above the filing line; the place is a link.
- Ctrl K opens a prompt or snippet as its card and a capture with its filing line, the way their lists do. Ctrl Enter
  copies one without opening it, and its blanks look like blanks in the preview.
- In Ctrl K the names that start with what you typed come first, notes and commands together. Notes that only have the
  word inside come under their own heading. Commands have short names and say what they do on the right.
- An answer in Ctrl K keeps the panel's shape: the notes it used are rows for ↑ ↓ and Enter, and Tab asks again in the
  same field.
- What changed is shown on the page itself, as you read it: words that go are struck through, words that come are green.
  Claude's rewrite, History (Ctrl H) and a note changed in two places all look this way. Enter keeps or brings back, Esc
  leaves it, and where there are several texts they are listed in the margin for ↑ ↓.
- A note changed in two places opens like any other from the inbox, and by itself after the last capture. b keeps both.
- When Claude has nothing to change, it says so instead of offering the same text.
- The week is a page in the journal, opened from Today's margin or Ctrl K. What you wrote is one sentence whose words open
  their lists, open tasks tick where they stand, and Claude looks back only when you press Enter.
- The margin beside a note stays open or closed as you left it, also after a restart. Closing History shows it again.
- A day is written one way everywhere: Friday 25 December as a title, Fri 25 Dec in a list.
- The lists for `@`, `[[` and `;` look like the other small menus, and say names and days instead of codes.
- When the Quick Bar has nothing to copy for the words you typed, Enter looks for them in your notes, or they become a
  capture.
- A `;trigger` is shown beside its snippet in the list, on its card and in the Quick Bar, so you learn it while using it.
  The popup for a trigger with several texts looks like a small Quick Bar.
- Snippets that are words, like a sign-off, look like words. Only code is set as code.
- `Ctrl /` shows every shortcut on one screen, in four columns with short names.
- In Settings › Keys you click a line and press the new keys. A changed one says what it was and can be put back.
- The trash looks like Ctrl K: the note on the right as you would read it, when each one was deleted, and one line of
  things to do. `Enter` puts it back and opens it. A capture is listed by its words, not by the time it was made.
- Two notes side by side are two pages of the same size with a thin line between. The one you were in does not move.
  The other is read until you click in it, and `Ctrl .` or `Ctrl H` puts it away to show the margin.
- A note's line in a list says its open tasks, or its first words without marks and chords. A pin is a small mark, and
  the circle that picks a row is beside its age.
- Find and replace is a line of the page with buttons for Next, Replace and Replace all. A prompt with blanks run on a
  note is filled in in its own text, as on its card.
- Fixed: selected text can be read on dark paper while you write, the title bar names the right collection for a note
  opened from the week, and Open tasks no longer counts a note changed in two places twice.

## 0.6.0

- Type `;trigger` and Space in any app to paste a snippet or prompt from any collection you copy from. A note with
  `## versions` or blanks to fill opens a small popup instead; on Linux it opens in the middle of the window you
  are typing in. Linux needs you in the `input` group.

## 0.5.0

- A note changed in two places shows up once: its conflict copy no longer appears in Ctrl K, the capture's @ list,
  Move or Open tasks. Ctrl K marks the note "to settle", with a link that settles it there.
- Days read as days in lists: Today, Yesterday, Mon 23 Nov, instead of 2026-11-23.
- The Ctrl K preview keeps headings, lists and tasks as the page shows them.
- The picker's list says each collection once, counts the blanks of the version it would copy, and its search
  hint fits. Filling blanks is quieter: fields as lines, the keys in one line.
- History on a note without versions is a small note; Ctrl J on an empty page offers to ask your notes.
- The capture window says where words go ("Goes to Inbox") and lists scratch pages by number once they have words.
- The library's inbox shows captures you can read; Ctrl J has no number column; section labels are no longer in
  capitals.
- One Quick Bar for capture and copy (Ctrl Tab between them). Copy lists only things to copy, under their
  collection's name; a click picks a row and never copies, Enter, a double click or Copy does, and the bar stays a
  moment to say so. Versions are words by the title; the selection you came from is one quiet line.
- Nothing slides or fades when it opens or closes, or when a key does something; only feedback moves, briefly.
- Capture has no foot: one top bar says where it goes (a pill with a short numbered list), shows the scratch pages
  as dots, the save state and ? for the keys. The selection is a card again with an × to drop it, and is read once
  per key.
- The inbox's filing tray stays at the foot of the page: numbered places, and Claude's picks (s) take the first
  slots instead of adding a row. Claude no longer suggests a conflict copy.
- A thing to copy is one card with Copy in its foot; lists say "2 versions" and "1 blank".
- One row is lit in the sidebar; Open tasks names itself in the title bar and shows the task's line.
- Today's date is on one line; the margin says "Still open" and links to today's captures.

## 0.4.0

- Fixed: Ctrl / no longer turns a line into a comment, empty time lines no longer pile up on today's page, related
  notes skip conflict copies, the Ctrl K preview shows text instead of Markdown, a loose match no longer runs a
  command, and notes whose names differ only in case (or are Windows device names) are marked.
- Writing: softer blank lines, warmer paper and a Night look, typewriter scrolling that keeps the line still, a
  fade between notes, a reading view on Ctrl E (songs show their chords above the words).
- Today's page: quiet entry headers with live timestamps (starting a fresh entry when you return after a break or on
  Ctrl Enter), a simple month calendar chooser in the right margin, the day's tally, and today's events from Google
  Calendar.
- Quick picker: fuller type-aware previews, visible captured selection, collection scope pills, clickable versions
  and linked blanks, and Ctrl J to run a prompt on the text selected in the app you came from.
- Library: clearer distinction between Pages and To copy items, richer previews (tasks, code, pictures, tables, and
  blanks), a Cards / Split view toggle, Space for Quick Peek, and multi-select with batch move, copy, and delete.
- Key hints you have used often leave the key line; first steps on a new folder; a calmer sidebar with pinned
  notes under Today; a sync dot on the tray, and a note if the last sync before Quit did not finish.
- Snippets as you type: `;sig` puts in a snippet from the Snippets collection, its blanks as fields.
- The capture window has five scratch pages on Ctrl 1 to 5; Ctrl Enter makes one a capture.
- Pictures take a width (drag the right edge) and a caption.
- Petrel in Claude Desktop and Claude Code (Settings › Claude apps), and from a terminal: `petrel find`, `read`,
  `add`, `copy`.
- An AUR package, `petrel-bin`.

## 0.3.0

- Faster: Petrel starts quicker, screens are lighter, sync and AI answer sooner.
- Finding: Bosnian letters match without their marks (c finds č and ć), best matches come first, small typos are
  forgiven.
- Writing: Markdown marks stay out of sight off the line you are on (quotes, bullets, rules, links, pictures too);
  code blocks and tables look like themselves; a pasted link takes the selected words; templates; task days;
  Ctrl + and Ctrl - size the text.
- The picker can paste for you. AI reads the part of a long note that matters, can ask within a filter or one
  note, shows similar notes and what an answer cost, and remembers your asks.
- Sync merges edits that do not touch each other instead of making a conflict copy, syncs one last time on Quit,
  and Settings › Sync shows what it did lately.
- The trash, opened from Ctrl K: look at what went, put it back, empty what is older than a month.
- Narrow windows fit: today's times stay whole, the margin waits at the right as a line per heading and opens on
  hover, the key hints keep to one line.
- Enter and Esc work again on an AI suggestion once it is done.

## 0.2.0

- Google Drive sync, built in: sign in from Settings › Sync, notes go to `My Drive/Petrel`, file by file, with a
  conflict copy when both sides changed. The sidebar foot shows how sync is doing.
- Each note's history lives in the folder, so versions sync too.
- The capture window and the picker open at once: they stay ready in the background.
- Quick capture is a quiet bar with an "Adding to" line; Ctrl D sends the new words to today's page, and
  Settings › Capture sets how long the window keeps adding to the last capture.
- Today's page shows its tasks.
- Ctrl K opens on notes; every key label matches the key list; `Ctrl /` shows all the shortcuts.
- A quieter margin, lighter Markdown marks, one type scale, a search line in the picker.
- Cards show blanks one way; Settings has a title bar; `@` forgives typos.
- On Hyprland the capture window and the picker float and stay on top.

## 0.1.0

- First release with installers for Windows and Linux, and updates from inside the app.
