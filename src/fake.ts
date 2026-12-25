// The store without the engine, for `npm run dev` in a browser: an in-memory folder with a few notes, captures
// and collections, and an AI that answers from a script. The real rules (files, conflicts, front matter, links)
// are in crates/petrel-core/src/notes.rs and its tests; this is enough to work on the screens.

import type { AiLive, AiSuggestion, Api, Note, NoteSummary, NoteVersion, OpenTask, SyncStatus, TopicFace, UndoToken } from "./api";
import { parseLinks } from "./notes/parse";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export function fakeApi(): Api {
  const notes = new Map<number, Note>();
  const versions = new Map<number, { v: NoteVersion; text: string; note: number }>();
  const undos = new Map<string, () => void>();
  const copies: Record<string, number> = {};
  const copiesIn: Record<string, Record<string, number>> = {};
  // Empty collections made in the browser, which have no note to show them yet.
  const folders = new Set<string>();
  // The UI settings, in memory; `?keep` in the capture window pretends the last capture was a minute ago.
  const ui: Record<string, string> = location.search.includes("keep") ? { "ui.capture.last": `1:${Date.now() - 60_000}` } : {};
  let nextId = 1;
  let nextVersion = 1;
  let aiKey: string | null = "fake";
  const desktop = {
    hotkey: "Ctrl+Alt+Space" as string | null,
    hotkeyDefault: "Ctrl+Alt+Space",
    hotkeyActive: true,
    hotkeyPaused: false,
    hotkeyError: null,
    pickerHotkey: "Ctrl+Shift+Space" as string | null,
    pickerHotkeyDefault: "Ctrl+Shift+Space",
    pickerHotkeyActive: true,
    pickerHotkeyError: null,
    hotkeySupported: true,
    autostart: false,
    autostartError: null,
  };
  const lower = (s: string) => s.trim().toLowerCase();
  /** `.trash/`: two things, one older than a month, so the panel has something to show. */
  const trash = new Map<string, { n: Note; at: number }>();
  const pathOf = (folder: string, title: string) => (folder ? `${folder}/${title}.md` : `${title}.md`);
  const wait = <T>(v: T, ms = 0) => new Promise<T>((r) => setTimeout(() => r(v), ms));
  const templates = new Map<string, string>([["Journal", ""]]);
  let aiModels: [string, string] = ["claude-opus-5-5", "claude-haiku-5-5"];
  const aiStopped = new Set<string>();
  /** Sends a reply a few words at a time, as the real one streams. */
  const fakeStream = async (text: string, live?: AiLive) => {
    if (!live) return wait(text, 900);
    let soFar = "";
    for (const w of text.split(/(?<=\s)/)) {
      await wait(null, 40);
      if (aiStopped.has(live.id)) throw "stopped";
      soFar += w;
      live.onText(soFar);
    }
    return text;
  };
  const fakeUsage = (inChars: number, outChars: number) => ({
    model: aiModels[0],
    inputTokens: Math.round(inChars / 4) + 300,
    outputTokens: Math.round(outChars / 4),
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  });
  const sync: SyncStatus = { configured: false, clientId: "", signedIn: false, account: "", on: false, state: "off", message: null, lastAt: null, last: null };
  // `?calendar` in the address starts with today's calendar on.
  let calendarOn = typeof location !== "undefined" && location.search.includes("calendar");
  // `?synced` in the address starts signed in to Drive, to try the sync screens.
  if (typeof location !== "undefined" && location.search.includes("synced"))
    Object.assign(sync, { configured: true, signedIn: true, on: true, account: "you@example.com", state: "idle", lastAt: Date.now(), last: "2 files received" });

  const scratch: Record<number, string> = { 1: "0601 234 567, the plumber\n", 3: "- eggs\n- coffee\n- lemons\n" };
  const add = (folder: string, title: string, body: string, tags: string[] = [], age = 0, pinned = false): Note => {
    const t = Date.now() - age;
    const n: Note = {
      id: nextId++,
      path: pathOf(folder, title),
      folder,
      title,
      body,
      tags,
      pinned,
      hash: crypto.randomUUID(),
      createdAt: t,
      modifiedAt: t,
      versionCount: 0,
    };
    notes.set(n.id, n);
    return n;
  };

  function dayOf(age: number) {
    const d = new Date(Date.now() - age);
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  const stamp = (age: number) => {
    const d = new Date(Date.now() - age);
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  };

  add("inbox", stamp(12 * MIN), "Ask Amra if the Tern release can move to the 20th, the AUR package still needs the new icon.", [], 12 * MIN);
  add("inbox", stamp(2 * HOUR), "Book idea: a field guide to seabirds of the Adriatic, one bird per page, drawn in ink.", [], 2 * HOUR);
  add("inbox", stamp(DAY), "Call the bank about the card before Friday", [], DAY);

  add("", "Tern release", "The Linux beta is out. Next is the Windows build.\n\n## Open questions\n\n- Do we ship the AUR package the same day?\n- [[Petrel ideas]] has the icon notes.\n", ["tern"], 3 * HOUR, true);
  add("", "Petrel ideas", "Petrel should feel like paper: one folder of Markdown, synced by Drive.\n\nCapture first, file later. AI only when I ask.\n\nSee [[Tern release]] for the shared release checklist.\n", ["petrel"], 5 * HOUR);
  add("", "Reading list", "- *The Peregrine*, J. A. Baker\n- *H is for Hawk*\n- *The Seabird's Cry*, Adam Nicolson\n", ["books"], 2 * DAY);
  add("", "Garden", "Tomatoes need full sun and deep water twice a week. Basil next to them keeps the pests away.\n\nPlant garlic in October.\n", [], 6 * DAY);
  add("", "Week plan", "## Monday\n\n- [x] Tern changelog\n- [ ] Petrel inbox screen\n\n## Tuesday\n\n- [ ] Dentist 14:00\n", [], 30 * MIN);

  add("Prompts", "Code review", "Review this {{language}} code for bugs, unclear names and missing tests. Be direct and list the worst problem first.\n\n{{code}}\n", ["ai"], 4 * DAY);
  add("Prompts", "Explain like a colleague", "Explain {{topic}} to me as a senior colleague would over coffee: the idea first, then one example, then the trap people fall into.\n", ["ai"], 9 * DAY);
  add(
    "Prompts",
    "Commit message",
    "## Short\nWrite a one-line commit message for this diff:\n\n{{clipboard}}\n\n## Long\nWrite a commit message in the {{style: conventional / plain / gitmoji}} style, dated {{today}}, for:\n\n{{clipboard}}\n",
    ["ai"],
    2 * DAY,
  );
  add("", "Tern release (conflict 2026-11-11 2114)", "The Linux beta is out. Next is the macOS build.\n\n## Open questions\n\n- Do we ship the AUR package the same day?\n", [], 2 * HOUR);
  add("Prompts", "Release notes", "Write release notes for {{product}} {{version}} from these commits. Group them as New, Fixed and Changed. Plain words, no marketing.\n\n{{commits}}\n", ["ai"], 12 * DAY);
  add("Prompts", "Translate to Bosnian", "Translate this into natural Bosnian, keeping the tone:\n\n{{text}}\n", ["ai"], 20 * DAY);
  add("Snippets", "Email sign-off", ";sig\nThanks, and talk soon,\nNedim\n", [], 30 * DAY);
  add("Snippets", "Meeting link", ";meet\nHere is the link for {{day}}: https://meet.example.com/{{room}}\n", [], 14 * DAY);
  add("Snippets", "git undo last commit", "git reset --soft HEAD~1\n", ["git"], 40 * DAY);
  add("Songs", "Kad ja pođoh", "Capo 2\n\nAm        Dm\nKad ja pođoh na Bembašu\nE7            Am\nna Bembašu na vodu\n", [], 60 * DAY);
  add("Songs", "Wish you were here", "Intro: Em G Em G Em A Em A G\n\nC         D/F#\nSo, so you think you can tell\n", [], 90 * DAY);
  add("journal", dayOf(DAY), "08:40 Slow start. First cold morning, coffee on the balcony.\n\n17:05\n- [x] Call the dentist\n- [ ] Send the Mostar dates to Lejla\n", [], DAY);
  add("journal", dayOf(0), "08:12 Want to finish the shelf plan this week.\n", [], 40 * MIN);
  for (const [title, body, days] of [["Old shopping list", "- milk\n- bread\n", 45], ["Draft reply to Amra", "Thanks, the 20th works.\n", 2]] as const) {
    const n = add("", title, body, [], days * 864e5);
    notes.delete(n.id);
    trash.set(`20261001-0900${days} ${title}.md`, { n, at: Date.now() - days * 864e5 });
  }
  const faces: Record<string, TopicFace> = { Prompts: { color: "plum", mark: "spark" }, Songs: { color: "rose", mark: "music" } };
  const pictures = new Map<string, Uint8Array>();
  copies["Prompts/Code review.md"] = 14;
  copies["Prompts/Release notes.md"] = 6;
  copies["Snippets/Email sign-off.md"] = 22;

  const summary = (n: Note): NoteSummary => ({
    id: n.id,
    path: n.path,
    folder: n.folder,
    title: n.title,
    // As the engine makes it (notes.rs body_preview): lines kept, list and heading marks made plain.
    preview: n.body
      .split("\n")
      .map((l) => l.trim().replace(/^#+\s*/, "").replace(/^[-*] \[ \] /, "☐ ").replace(/^[-*] \[[xX]\] /, "☑ ").replace(/^[-*] /, "• "))
      .filter(Boolean)
      .slice(0, 6)
      .join("\n")
      .slice(0, 280),
    tags: n.tags,
    pinned: n.pinned,
    modifiedAt: n.modifiedAt,
  });
  const newest = (a: Note, b: Note) => Number(b.pinned) - Number(a.pinned) || b.modifiedAt - a.modifiedAt;
  const get = (id: number) => {
    const n = notes.get(id);
    if (!n) throw new Error(`note ${id} is not in the notes folder`);
    return n;
  };
  const freeTitle = (folder: string, title: string, except?: number) => {
    let name = title;
    let i = 2;
    while ([...notes.values()].some((n) => n.id !== except && n.path === pathOf(folder, name))) name = `${title} ${i++}`;
    return name;
  };
  const snapshot = (n: Note, reason: string) => {
    if (!n.body) return;
    const v = { id: nextVersion++, reason, createdAt: Date.now(), length: n.body.length };
    versions.set(v.id, { v, text: n.body, note: n.id });
    n.versionCount++;
  };
  // Earlier texts of one note, so its history has days to show.
  const tern = [...notes.values()].find((n) => n.title === "Tern release");
  if (tern)
    for (const [age, reason, text] of [
      [100 * MIN, "ai", tern.body.replace("same day?", "same day? Ask Amra.")],
      [DAY, "edit", tern.body.replace("Windows build", "Windows build, then the AUR package")],
      [DAY + HOUR, "edit", "The Linux beta is nearly out.\n\n## Open questions\n\n- Do we ship the AUR package the same day?\n"],
      [3 * DAY, "before_append", "The Linux beta is nearly out.\n"],
    ] as const) {
      const v = { id: nextVersion++, reason, createdAt: Date.now() - age, length: text.length };
      versions.set(v.id, { v, text, note: tern.id });
      tern.versionCount++;
    }
  const token = (undo: () => void): UndoToken => {
    const t = `note-${crypto.randomUUID()}`;
    undos.set(t, undo);
    return { token: t, count: 1 };
  };
  const words = (s: string) => lower(s).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2);
  const about = (q: string, limit: number) => {
    const ws = words(q);
    return [...notes.values()]
      .map((n) => ({ n, s: ws.filter((w) => lower(n.title + " " + n.body).includes(w)).length }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, limit)
      .map((x) => x.n);
  };

  const self: Api = {
    appInfo: () => wait({ version: "dev", dbPath: "(browser, nothing saved)", debug: true, exePath: "C:\\Program Files\\Petrel\\petrel.exe" }),
    rescueText: () => wait("(nowhere)"),
    closeWindow: () => wait(undefined),
    showWindow: () => wait(undefined),
    closeCapture: () => wait(undefined).then(() => console.info("capture closed")),
    openCapture: () => wait(undefined).then(() => void window.open("/?capture", "_blank", "width=560,height=320")),
    openPicker: () => wait(undefined).then(() => void window.open("/?picker", "_blank", "width=620,height=440")),
    closePicker: () => wait(undefined).then(() => console.info("picker closed")),
    pasteIntoFront: (shift) => wait(undefined).then(() => console.info(shift ? "pasted with Ctrl Shift V" : "pasted")),
    // Sync in the browser: a pretend Google account, so Settings › Sync and the sidebar can be worked on.
    syncStatus: () => wait({ ...sync }),
    syncLog: () =>
      wait([
        { at: Date.now() - 60e3, what: "merged", path: "Tern release.md" },
        { at: Date.now() - 60e3, what: "received", path: "journal/2026-11-16.md" },
        { at: Date.now() - 3600e3, what: "sent", path: "Prompts/Code review.md" },
        { at: Date.now() - 3600e3, what: "to the trash here", path: "inbox/milk.md" },
      ]),
    syncSetup: (clientId) => wait(Object.assign(sync, { clientId, configured: true })).then((x) => ({ ...x })),
    syncSignIn: () => wait(Object.assign(sync, { signedIn: true, on: true, account: "you@example.com", state: "idle", lastAt: Date.now(), last: "12 files sent" }), 600).then((x) => ({ ...x })),
    syncSignOut: () => wait(Object.assign(sync, { signedIn: false, on: false, account: "", state: "off" })).then((x) => ({ ...x })),
    syncSetOn: (on) => wait(Object.assign(sync, { on, state: on ? "idle" : "off" })).then((x) => ({ ...x })),
    syncNow: () => wait(undefined).then(() => void (sync.lastAt = Date.now())),
    onSync: () => wait(undefined),
    calendarStatus: () => wait({ on: calendarOn }),
    calendarSetOn: (on) => wait((calendarOn = on, { on }), on ? 600 : 0),
    calendarDay: () =>
      wait(
        calendarOn
          ? [
              { start: "", end: "", title: "Lejla's birthday" },
              { start: "10:00", end: "10:30", title: "Tern release sync" },
              { start: "14:30", end: "15:30", title: "Dentist" },
            ]
          : [],
      ),
    // In the browser a page is opened when it is asked for, so it starts at once.
    windowReady: () => wait(location.search.includes("capture") ? "capture" : "copy"),
    onOpenWindow: () => wait(undefined),
    onQuickBarMode: () => wait(undefined),
    showNoteInMain: () => wait(undefined),
    findInMain: async (query) => console.info(`Ctrl K in the main window: ${query}`),
    copyText: async (text, html) => {
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        console.info(`copied${html ? " (formatted)" : ""}:`, text);
      }
    },
    desktopSettings: () => wait({ ...desktop }),
    uiSettings: () => wait({ ...ui }),
    setUiSetting: async (k, v) => void (ui[k] = v),
    setHotkey: async (which, hotkey) => {
      if (which === "capture") desktop.hotkey = hotkey;
      else desktop.pickerHotkey = hotkey;
      return { ...desktop };
    },
    setAutostart: async (on) => ({ ...Object.assign(desktop, { autostart: on }) }),
    triggerStatus: () =>
      wait({
        enabled: ui["ui.global_triggers"] !== "0",
        active: ui["ui.global_triggers"] !== "0",
        count: 3,
        hint: "Type ;trigger + Space in any app to expand.",
        setupCommand: null,
      }),
    setGlobalTriggers: async (on) => {
      ui["ui.global_triggers"] = on ? "1" : "0";
      return {
        enabled: on,
        active: on,
        count: 3,
        hint: on ? "Type ;trigger + Space in any app to expand." : null,
        setupCommand: null,
      };
    },
    triggerPopupPayload: () =>
      wait(
        location.search.includes("trigger=blanks")
          ? {
              seq: 1,
              trigger: "reply",
              items: [
                {
                  noteId: 1,
                  path: "Snippets/Reply.md",
                  title: "Quick reply",
                  version: null,
                  body: "Hi {{name}},\n\nThanks for reaching out — I'll follow up {{when|tomorrow}}.\n\nBest,\nNedim",
                },
              ],
              shift: false,
              app: "Chrome",
            }
          : {
              seq: 1,
              trigger: "sig",
              items: [
                {
                  noteId: 2,
                  path: "Snippets/Email sign-off.md",
                  title: "Email sign-off",
                  version: "Formal",
                  body: "Best regards,\nNedim Perva",
                },
                {
                  noteId: 2,
                  path: "Snippets/Email sign-off.md",
                  title: "Email sign-off",
                  version: "Casual",
                  body: "Cheers,\nNedim",
                },
              ],
              shift: false,
              app: "Chrome",
            },
      ),
    onTriggerPopup: () => wait(undefined),
    closeTriggerPopup: () => wait(undefined).then(() => console.info("trigger popup closed")),
    resizeTriggerPopup: () => wait(undefined),
    completeTriggerPopup: (_seq, text) => wait(undefined).then(() => console.info("trigger popup pasted:", text)),
    pickFolder: () => wait("/home/nedim/Google Drive/Petrel"),
    listen: () => wait(undefined),

    notesInfo: () => wait({ root: "~/Google Drive/Petrel" }),
    setNotesRoot: (root) => wait({ added: 0, changed: 0, removed: 0, skipped: 0, root, paths: [] }),
    scanNotes: () => wait({ added: 0, changed: 0, removed: 0, skipped: 0, root: "~/Google Drive/Petrel", paths: [] }),
    scratchPage: async (n) => scratch[n] ?? "",
    saveScratchPage: async (n, text) => void (scratch[n] = text),
    listNotes: async (q) =>
      [...notes.values()]
        .filter((n) => q.folder == null || n.folder === q.folder)
        .filter((n) => q.pinned == null || n.pinned === q.pinned)
        .sort(newest)
        .slice(0, q.limit ?? 500)
        .map(summary),
    findNotes: async (text, limit) =>
      [...notes.values()]
        .filter((n) => lower(n.title).includes(lower(text)))
        .sort(newest)
        .slice(0, limit)
        .map(summary),
    searchNotes: async (text, limit) => {
      const ws = words(text);
      return [...notes.values()]
        .filter((n) => ws.length > 0 && ws.every((w) => lower(n.title + " " + n.body).includes(w)))
        .sort(newest)
        .slice(0, limit)
        .map(summary);
    },
    noteFolders: async () => {
      const count = new Map<string, number>();
      for (const n of notes.values()) count.set(n.folder, (count.get(n.folder) ?? 0) + 1);
      for (const f of folders) if (!count.has(f)) count.set(f, 0);
      return [...count.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .filter(([path]) => path !== "")
        .map(([path, c]) => ({ path, name: path.split("/").pop() || "Notes", depth: path.split("/").length - 1, count: c }));
    },
    collectionTemplate: async (folder) => templates.get(folder.split("/")[0]) ?? "",
    setCollectionTemplate: async (top, text) => void (text.trim() ? templates.set(top, text) : templates.delete(top)),
    sidebarCounts: async () => {
      const all = [...notes.values()];
      return {
        folders: await self.noteFolders(),
        loose: all.filter((n) => n.folder === "").length,
        inbox: all.filter((n) => n.folder === "inbox").length,
        tasks: (await self.openTasks()).length,
      };
    },
    peekNotes: async (ids) => ids.filter((id) => notes.has(id)).map((id) => ({ ...get(id) })),
    openNote: async (id) => ({ ...get(id) }),
    peekNote: async (id) => ({ ...get(id) }),
    createNote: async (folder, title, body, tags) => ({ ...add(folder, freeTitle(folder, title), body, tags) }),
    captureNote: async (body) => ({ ...add("inbox", freeTitle("inbox", stamp(0)), body) }),
    saveNote: async (id, body) => {
      const n = get(id);
      if (Date.now() - n.modifiedAt > 5 * MIN) snapshot(n, "edit");
      n.body = body;
      n.modifiedAt = Date.now();
      n.hash = crypto.randomUUID();
      return { hash: n.hash, modifiedAt: n.modifiedAt, conflict: null };
    },
    renameNote: async (id, title) => {
      const n = get(id);
      const before = { title: n.title, path: n.path };
      n.title = freeTitle(n.folder, title, id);
      n.path = pathOf(n.folder, n.title);
      return { note: { ...n }, token: token(() => Object.assign(n, before)), relinked: 0 };
    },
    moveNote: async (id, folder, title) => {
      const n = get(id);
      const before = { title: n.title, path: n.path, folder: n.folder };
      n.folder = folder;
      n.title = freeTitle(folder, title || n.title, id);
      n.path = pathOf(folder, n.title);
      return { note: { ...n }, token: token(() => Object.assign(n, before)), relinked: 0 };
    },
    mergeNote: async (from, into) => {
      if (from === into) throw new Error("a note cannot be merged into itself");
      const a = get(from);
      const b = get(into);
      const before = b.body;
      snapshot(b, "merge");
      b.body = `${b.body.trimEnd()}\n\n_${new Date().toLocaleString()}_\n\n${a.body}`;
      b.modifiedAt = Date.now();
      notes.delete(from);
      return {
        note: { ...b },
        token: token(() => {
          b.body = before;
          notes.set(a.id, a);
        }),
        relinked: 0,
      };
    },
    pinNote: async (id, pinned) => ({ ...Object.assign(get(id), { pinned }) }),
    setNoteTags: async (id, tags) => ({ ...Object.assign(get(id), { tags }) }),
    trashNote: async (id) => {
      const n = get(id);
      notes.delete(id);
      const name = `${new Date().toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-")} ${n.title}.md`;
      trash.set(name, { n, at: Date.now() });
      return token(() => (trash.delete(name), notes.set(n.id, n)));
    },
    trashItems: async () =>
      [...trash.entries()]
        .map(([name, t]) => ({ name, title: t.n.title, from: t.n.path, at: t.at, folder: false, start: t.n.folder === "inbox" ? t.n.body.slice(0, 240) : "" }))
        .sort((a, b) => b.at - a.at),
    trashPeek: async (name) => trash.get(name)?.n.body.slice(0, 4000) ?? "",
    trashRestore: async (name) => {
      const t = trash.get(name);
      if (!t) throw new Error(`${name} is no longer in the trash`);
      trash.delete(name);
      notes.set(t.n.id, t.n);
      return t.n.id;
    },
    trashEmpty: async (days) => {
      let n = 0;
      for (const [name, t] of trash) if (t.at < Date.now() - days * 864e5) (trash.delete(name), n++);
      return n;
    },
    undo: async (t) => {
      const u = undos.get(t);
      if (!u) throw new Error("nothing to undo: that change is too old or was already undone");
      undos.delete(t);
      u();
      return 1;
    },
    noteVersions: async (id) =>
      [...versions.values()].filter((v) => v.note === id).map((v) => v.v).sort((a, b) => b.createdAt - a.createdAt),
    noteVersionText: async (vid) => versions.get(vid)?.text ?? "",
    restoreNoteVersion: async (id, vid) => {
      const n = get(id);
      snapshot(n, "restore");
      n.body = versions.get(vid)?.text ?? n.body;
      n.hash = crypto.randomUUID();
      return { ...n };
    },
    recordCopy: async (id, app) => {
      const p = get(id).path;
      copies[p] = (copies[p] ?? 0) + 1;
      if (app) (copiesIn[app] ??= {})[p] = (copiesIn[app][p] ?? 0) + 1;
      return copies[p];
    },
    copyCounts: async () => ({ ...copies }),
    copyCountsIn: async (app) => ({ ...(copiesIn[app] ?? {}) }),
    readClipboard: async () => "text from the clipboard",
    openTasks: async () => {
      const out: OpenTask[] = [];
      for (const n of [...notes.values()].sort(newest)) {
        let fence = false;
        n.body.split("\n").forEach((l, line) => {
          if (/^\s*(```|~~~)/.test(l)) fence = !fence;
          const m = /^\s*(?:[-*+]|\d+[.)]) \[ \] (.+)$/.exec(l);
          if (m && !fence) out.push({ noteId: n.id, title: n.title, folder: n.folder, modifiedAt: n.modifiedAt, line, text: m[1].trim() });
        });
      }
      return out;
    },
    tickTask: async (id, line, text) => {
      const n = get(id);
      const lines = n.body.split("\n");
      if (!lines[line]?.includes(`[ ] ${text}`)) throw new Error(`that task changed in ${n.title}; open the note to tick it`);
      const before = n.body;
      lines[line] = lines[line].replace("[ ]", "[x]");
      n.body = lines.join("\n");
      n.modifiedAt = Date.now();
      return token(() => (n.body = before));
    },
    takeTask: async (id, line, text) => {
      const n = get(id);
      const lines = n.body.split("\n");
      if (!lines[line]?.includes(`[ ] ${text}`)) throw new Error(`that task changed in ${n.title}; open the note to move it`);
      const before = n.body;
      lines.splice(line, 1);
      n.body = lines.join("\n");
      n.modifiedAt = Date.now();
      return token(() => (n.body = before));
    },
    conflicts: async () =>
      [...notes.values()].flatMap((c) => {
        const m = /^(.+) \(conflict \d{4}-\d{2}-\d{2} \d{4}( \d+)?\)$/.exec(c.title);
        const o = m && [...notes.values()].find((x) => x.folder === c.folder && x.title === m[1]);
        return o ? [{ original: o.id, copy: c.id, title: o.title, folder: o.folder, copiedAt: c.modifiedAt }] : [];
      }),
    createFolder: async (folder) => {
      folders.add(folder);
      return folder;
    },
    renameFolder: async (folder, name) => {
      const to = folder.includes("/") ? `${folder.slice(0, folder.lastIndexOf("/"))}/${name}` : name;
      for (const n of notes.values())
        if (n.folder === folder || n.folder.startsWith(`${folder}/`)) {
          n.folder = to + n.folder.slice(folder.length);
          n.path = pathOf(n.folder, n.title);
        }
      folders.delete(folder);
      return to;
    },
    trashFolder: async (folder) => {
      let k = 0;
      for (const n of [...notes.values()])
        if (n.folder === folder || n.folder.startsWith(`${folder}/`)) {
          notes.delete(n.id);
          k++;
        }
      folders.delete(folder);
      return k;
    },
    revealFolder: async () => {},
    settleConflict: async (original, copy, keep) => {
      const o = get(original);
      const c = get(copy);
      const before = o.body;
      if (keep === "both") {
        const old = c.title;
        c.title = `${o.title} (other)`;
        return token(() => (c.title = old));
      }
      if (keep === "right") o.body = c.body;
      notes.delete(copy);
      return token(() => {
        o.body = before;
        notes.set(c.id, c);
      });
    },
    linkTargets: async (text, limit) =>
      [...notes.values()]
        .filter((n) => n.folder !== "inbox" && lower(n.title).includes(lower(text)))
        .slice(0, limit)
        .map((n) => ({ kind: "note" as const, id: n.id, title: n.title, folder: n.folder, uuid: null, modifiedAt: n.modifiedAt })),
    resolveLink: async (inner) => {
      const t = lower(inner.split("|")[0]);
      const n = [...notes.values()].find((x) => lower(x.title) === t);
      return n ? { kind: "note", id: n.id } : { kind: "missing", title: inner, folder: null, draft: false };
    },
    backlinks: async (id) => {
      const me = get(id);
      const linked = [...notes.values()]
        .filter((n) => n.id !== id && parseLinks(n.body).some((l) => lower(l.title ?? "") === lower(me.title)))
        .map((n) => ({
          kind: "note" as const,
          id: n.id,
          title: n.title,
          line: n.body.split("\n").find((l) => l.includes("[[")) ?? "",
        }));
      return { linked, mentioned: [] };
    },

    dayNote: async (date) => {
      const n = [...notes.values()].find((x) => x.folder === "journal" && x.title === date);
      return n ? { ...n } : null;
    },
    fileIntoDay: async (id, date) => {
      const a = get(id);
      let b = [...notes.values()].find((x) => x.folder === "journal" && x.title === date);
      const made = !b;
      b ??= add("journal", date, "");
      const day = b;
      const before = day.body;
      const t = new Date();
      const time = `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
      const text = a.body.trim();
      const glue = day.body.trimEnd() ? `${day.body.trimEnd()}\n\n` : "";
      day.body = /^[>\-*#!|`]/.test(text) ? `${glue}${time}\n${text}\n\n_from capture_\n` : `${glue}${time} ${text}  \n_from capture_\n`;
      day.modifiedAt = Date.now();
      notes.delete(id);
      return {
        note: { ...day },
        token: token(() => {
          day.body = before;
          notes.set(a.id, a);
          if (made) notes.delete(day.id);
        }),
        relinked: 0,
      };
    },
    notesBetween: async (from, to) =>
      [...notes.values()].filter((n) => n.modifiedAt >= from && n.modifiedAt < to).sort((a, b) => b.modifiedAt - a.modifiedAt).map((n) => ({ ...n })),
    notesHaving: async (what) =>
      [...notes.values()]
        .filter((n) => (what === "link" ? /\[\[.+\]\]/ : what === "picture" ? /!\[[^\]]*\]\([^)]+\)/ : /^\s*[-*+] \[ \] /m).test(n.body))
        .sort((a, b) => b.modifiedAt - a.modifiedAt)
        .map((n) => n.id),
    topicFaces: async () => ({ ...faces }),
    setTopicFace: async (top, face) => {
      faces[top] = { ...face };
      return { ...face };
    },
    saveAttachment: async (folder, name, bytes) => {
      let link = `attachments/${name.replace(/[^A-Za-z0-9._-]+/g, "-")}`;
      for (let i = 2; pictures.has(`${folder}/${link}`); i++) link = link.replace(/(-\d+)?(\.\w+)$/, `-${i}$2`);
      pictures.set(`${folder}/${link}`, bytes);
      return link;
    },
    attachment: async (folder, link) => {
      const b = pictures.get(`${folder}/${link}`);
      if (!b) throw new Error(`no picture ${link}`);
      return b;
    },
    captureContext: async () =>
      location.search.includes("quote")
        ? {
            text: "A long, cold proof gives the bread a deeper, slightly sour taste.",
            app: "Firefox",
            title: "The Bread Book, chapter 3",
            link: "https://breadbook.example/chapter-3",
          }
        : location.search.includes("picker")
          ? { text: "the selected words", app: "Code", title: "main.rs", link: null }
          : { text: null, app: null, title: null, link: null },

    aiStatus: async () => ({ ready: aiKey !== null, model: aiModels[0], fastModel: aiModels[1], error: null }),
    setAiKey: async (key) => {
      aiKey = key;
      return { ready: key !== null, model: aiModels[0], fastModel: aiModels[1], error: null };
    },
    setAiModels: async (model, fast) => {
      aiModels = [model || "claude-opus-5-5", fast || "claude-haiku-5-5"];
      return { ready: aiKey !== null, model: aiModels[0], fastModel: aiModels[1], error: null };
    },
    aiCancel: async (id) => {
      aiStopped.add(id);
    },
    aiWrite: async ({ task, text }, live) => {
      const t = text.trim();
      const out: Record<string, string> = {
        tidy: t
          .replace(/[^\S\n]+\n/g, "\n")
          .replace(/^(\w)/, (c) => c.toUpperCase())
          // A loose last line joins the one before it.
          .replace(/\.\n([A-Z])([^\n]*)$/, (_, a, rest) => `, and ${a.toLowerCase()}${rest}`),
        shorten: t.split(/(?<=[.!?])\s/)[0],
        list: t.split(/(?<=[.!?,])\s+/).map((s) => `- ${s.replace(/[.,]$/, "")}`).join("\n"),
        checklist: t.split(/(?<=[.!?,])\s+/).map((s) => `- [ ] ${s.replace(/[.,]$/, "")}`).join("\n"),
        custom: t.toUpperCase(),
        explain: "This is a quick note to yourself: it says what to do and why it matters now.",
        continue: "\n\nThe next step is to write it down properly, one short paragraph at a time.",
        summarize: "In short: the note lists what is left before the release and who to ask.",
        title: "Release checklist",
        prompt: `Done as the prompt asks:\n\n${t}`,
      };
      const reply = await fakeStream(out[task] ?? t, live);
      return { text: reply, usage: fakeUsage(text.length, reply.length) };
    },
    aiAsk: async (q, _earlier, ids, live, within) => {
      const found = ids?.length ? ids.map(get) : within ? [...about(q, 50).filter((n) => within.includes(n.id)), ...within.map(get)].filter((n, i, a) => a.indexOf(n) === i).slice(0, 3) : about(q, 3);
      const answer = found.length
        ? `From your notes: **${found[0].title}** is the closest. ${found[0].body.replace(/^#.*\n/, "").trim().split("\n")[0]}`
        : "Nothing in your notes seems to be about that.";
      await fakeStream(answer, live);
      return wait(
        {
          usage: fakeUsage(4000, answer.length),
          answer: found.length
            ? `From your notes: **${found[0].title}** is the closest. ${found[0].body.replace(/^#.*\n/, "").trim().split("\n")[0]}`
            : "Nothing in your notes seems to be about that.",
          sources: found.map((n) => ({ id: n.id, title: n.title, folder: n.folder, preview: n.body.slice(0, 160) })),
          read: found.map((n) => n.id),
        },
        1200,
      );
    },
    aiSuggestHome: async (id) => {
      const me = get(id);
      const near = about(me.body, 6).filter((n) => n.id !== id && n.folder !== "inbox");
      const s: AiSuggestion[] = near.slice(0, 2).map((n) => ({ kind: "merge" as const, noteId: n.id, folder: n.folder, title: n.title, why: "same topic" }));
      s.push({ kind: "move", noteId: null, folder: "Ideas", title: me.body.split(/[.:\n]/)[0].slice(0, 40), why: "a new idea of its own" });
      return wait(s.slice(0, 3), 900);
    },
    aiWeek: async () =>
      wait(
        "Most of the week went to the trip: the flights are booked and [[Tern release]] moved on too. You came back to [[Garden]] twice, which says spring is on your mind.",
        1200,
      ),
    aiRelated: async (id) => {
      const me = get(id);
      return wait(
        about(me.title + " " + me.body, 6)
          .filter((n) => n.id !== id)
          .slice(0, 4)
          .map((n) => ({ id: n.id, title: n.title, folder: n.folder, why: "shares the topic" })),
        900,
      );
    },
    similarNotes: async (id) => {
      const me = get(id);
      return about(me.title + " " + me.body, 8)
        .filter((n) => n.id !== id)
        .slice(0, 4)
        .map(summary);
    },
  };
  return self;
}
