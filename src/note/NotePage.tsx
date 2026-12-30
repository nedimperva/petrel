// The writing page: a note's title and text in Literata and one quiet line below (where it lives, words, saved).
// What links here, and related notes when asked, sit under the text. AI only when asked: `Ctrl J` on a selection, `/` on an empty
// line; under the built-in tasks Ctrl J lists the Prompts collection, and a prompt runs on the selection (or the
// whole note) and is shown beside the text like Tidy. Saves go through the note saver (300 ms, conflict copies), exactly as before the redesign. A day's page
// (`journal/YYYY-MM-DD.md`) has the date for a title, the month beside it, and the time at the start of each entry.
// Pasted pictures are saved next to the note and shown under their line.

import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { aiLive, api, errText, type AiRelated, type AiTask, type Backlinks, type Note, type NoteSummary, type NoteVersion } from "../api";
import { blanks, fill, todayText } from "../blanks";
import FillBlanks from "../collection/FillBlanks";
import { lastVersions } from "../collection/blankState";
import { copyBody } from "../collection/snippetText";
import { lastFirst, versionsOf } from "../collection/versions";
import { toggleTask } from "../editor/commands";
import { createEditor, type EditorHandle } from "../editor/editor";
import { cleanPaste } from "../editor/paste";
import { pictureExtensions } from "../editor/pictures";
import { clock, dropBareStamps, isDayNote, JOURNAL, listName, shouldStartFreshEntry, today } from "../journal/days";
import { dayExtensions, refreshBareTail } from "../journal/stamps";
import { faces } from "../library/Mark";
import { linkExtensions } from "../notes/links";
import { forgetSnippets, snippetAutoExpand, snippetCompletions, warmSnippets } from "../editor/snippets";
import { parseLinks } from "../notes/parse";
import { createNoteSaver, flushBeforeLeaving, type NoteSaver, type SaveState } from "../notes/saver";
import { prefs } from "../settings/prefs";
import { wordCount } from "../copy";
import { Act, ago, folderName, say } from "../ui";
import { rank } from "../palette/match";
import { matches } from "../keys";

import { currentHeading, outline, type Heading } from "./outline";
import { EditorView } from "@codemirror/view";
import { hush, reveal, wake } from "./quiet";
import { takeJump } from "./jump";
import FirstSteps from "./FirstSteps";
import { createDay, DayHead, DayMargin } from "./day";
import { chordExtensions } from "../editor/chords";
import ChangeView, { ChangeFoot, type Shown } from "../versions/ChangeView";
import { changes, said } from "../versions/diff";
import { createHistory, HistoryList } from "../versions/HistoryList";
import { costLine } from "../ai/usage";
import { addAsk, ASKS_KEY, parseAsks } from "../ai/asks";
import { stepDone } from "../firstSteps";

export interface NotePageHandle {
  note(): Note | null;
  text(): string;
  flush(): Promise<boolean>;
  /** Selection, or the whole note when nothing is selected. */
  selectedText(): string;
  ai(task: AiTask): void;
  findRelated(): void;
  /** The line (or the selected lines) becomes a task, or a task is ticked. */
  task(): void;
  reload(): Promise<void>;
  /** Unsaved typing in it. */
  dirty(): boolean;
  /** The file changed on disk: load it again where you were. False when it could not be. */
  refresh(): Promise<boolean>;
  focus(): void;
  /** Selects and scrolls to the line holding this open task, as Open tasks picks it. */
  showTask(text: string): void;
}

interface Props {
  id: number | null;
  /** Where a new note is made. */
  folder: string;
  root: string;
  aiReady: boolean;
  onOpen(id: number): void;
  onHome(): void;
  onHistory(): void;
  /** The note being written on, once it is a file, and the folder it is in; again when it moves to another. */
  onNoteId?(id: number | null, folder: string | null): void;
  /** Open a note on the right (Shift Enter on a link). */
  onBeside?(id: number): void;
  /** Opens Ctrl K for questions about this note alone, asking `ask` at once when given. */
  onAsk?(about: { id: number; title: string; ask?: string }): void;
  /** Ctrl K, asking all the notes (`q` asked at once when given): what Ctrl J offers on an empty page. */
  onAskNotes?(q?: string): void;
  /** A note is open beside: the margin is taken. */
  besideOpen?: boolean;
  /** Reading (Ctrl E): the page as it is, with nothing to type on and no marks. */
  readMode?: boolean;
  onExitRead?(): void;
  /** Unified right Inspector drawer: `"about"` (outline, links, related, calendar) or `"history"` (versions diff). */
  inspector?: "about" | "history" | null;
  onInspector?(tab: "about" | "history" | null): void;
  /** When false (e.g. arrowing in the workspace list), loads the note without yanking keyboard focus. */
  autoFocus?: boolean;
  /** A line in the footer for a moment ("Updated from Drive"). */
  notice?: string | null;
  /** A day's page (`YYYY-MM-DD`) that may not have a file yet. */
  day?: string | null;
  /** Go to another day's page. */
  onDay?(day: string): void;
  /** The week, from today's margin. */
  onWeek?(): void;
  onAiSetup(): void;
  /** The page's handle, and undefined once the page is gone: what is asked of it then would be about the last note. */
  ref(h: NotePageHandle | undefined): void;
}

/** Said under the change: `Tidied by Claude`. */
const LABELS: Record<AiTask, string> = {
  tidy: "Tidied by Claude",
  shorten: "Shortened by Claude",
  list: "Turned into a list by Claude",
  checklist: "Turned into a checklist by Claude",
  custom: "Rewritten by Claude",
  explain: "Explained by Claude",
  continue: "Continued by Claude",
  summarize: "Summarized by Claude",
  title: "Named by Claude",
  prompt: "Written by Claude",
};

/** What Claude would change, shown on the page until it is kept or dropped. The note's own text does not have it: the
 * page's editor is put away meanwhile, so nothing half-decided is ever saved. */
interface Rewrite {
  /** What it replaces in the note; the same place twice when it only adds. */
  from: number;
  to: number;
  /** null while Claude is writing. */
  text: string | null;
  error: string | null;
  label: string;
  /** What has arrived so far. */
  partial?: string;
  cost?: string;
}

/** The AI menu's height at most, to open it above the text near the bottom of the window. */
const MENU_H = 380;

/** Where the cursor and the scroll were in each note this session, so going back never jumps. */
const places = new Map<number, { anchor: number; head: number; top: number }>();


/** Characters after which a note counts as long (see `measureSoon`). */
const LONG_NOTE = 20_000;

export default function NotePage(p: Props) {
  let host!: HTMLDivElement;
  let titleInput!: HTMLInputElement;
  let editor: EditorHandle | undefined;
  let saver!: NoteSaver;
  const [note, setNote] = createSignal<Note | null>(null);
  const [save, setSave] = createSignal<SaveState>("saved");
  const [title, setTitle] = createSignal("");
  const [words, setWords] = createSignal(0);
  const [links, setLinks] = createSignal<Backlinks>({ linked: [], mentioned: [] });
  const [related, setRelated] = createSignal<AiRelated[] | "loading" | null>(null);
  // The one AI menu (Ctrl J, or `/` on an empty line). `whole`: nothing was selected when it opened.
  const [menu, setMenu] = createSignal<{ x: number; y: number; i: number; q: string; whole: boolean; from: number; to: number; head: number } | null>(null);
  const [explain, setExplain] = createSignal<{ x: number; y: number; text: string | null; at: number; partial?: string; usage?: string } | null>(null);
  const [rewrite, setRewrite] = createSignal<Rewrite | null>(null);
  // The last AI request, for Try again.
  let last: { task: AiTask; from: number; to: number; instruction?: string; label?: string } | null = null;
  // Ctrl J's own prompts: the Prompts collection, the most copied first.
  const [prompts, setPrompts] = createSignal<NoteSummary[]>([]);
  /** What was typed into Ctrl J before, newest first. */
  const [asks, setAsks] = createSignal<string[]>([]);
  const rememberAsk = async (q: string) => {
    const next = addAsk(asks(), q);
    setAsks(next);
    await (await api()).setUiSetting(ASKS_KEY, JSON.stringify(next)).catch(() => {});
  };
  const [filling, setFilling] = createSignal<{ title: string; text: string; from: number; to: number; selected: string } | null>(null);
  let seq = 0;
  /** The AI reply being written now, to stop it on Esc. */
  let running: string | null = null;
  const stopRunning = () => {
    if (running) void api().then((a) => a.aiCancel(running!));
    running = null;
  };
  onCleanup(stopRunning);
  onCleanup(() => p.ref(undefined));

  /** The day this page is, if it is a day's page: from the view, or from the note that was opened. */
  const dayPage = (): string | null => {
    if (p.day) return p.day;
    const n = note();
    return n && isDayNote(n.folder, n.title) ? n.title : null;
  };
  // A day's page: the week, the month, the calendar and what is still open (./day.tsx).
  const day = createDay({ dayPage, note, editor: () => editor });

  const loadLinks = async (id: number) => {
    const s = await api();
    const [l, near] = await Promise.all([s.backlinks(id).catch(() => ({ linked: [], mentioned: [] })), s.similarNotes(id).catch(() => [])]);
    setLinks(l);
    // Notes already listed as linking here are not repeated as similar, nor are conflict copies.
    const shown = new Set([...l.linked, ...l.mentioned].map((b) => b.id));
    setNear(near.filter((n) => !shown.has(n.id)));
  };
  /** Notes that share telling words with this one, from the index: no AI, no key. Not the notes this one links to:
   * they are listed just above. */
  const [near, setNear] = createSignal<NoteSummary[]>([]);
  const similar = () => {
    const out = new Set(outLinks().map((t) => (t.split("/").pop() ?? t).toLowerCase()));
    // Pages only: a capture in the inbox is not somewhere to go from here yet.
    return near().filter((n) => n.folder !== "inbox" && !out.has(n.title.toLowerCase()));
  };

  const keepPlace = () => {
    const n = note();
    if (!n || !editor) return;
    const sel = editor.selection();
    places.set(n.id, { ...sel, top: host.closest(".page-main")?.scrollTop ?? 0 });
  };

  async function load(id: number | null) {
    if (!(await flushBeforeLeaving(saver, () => say("Could not save the note. It is still open; try again.", { error: true })))) return;
    keepPlace();
    setRelated(null);
    setMenu(null);
    setExplain(null);
    dropRewrite();
    const focus = p.autoFocus !== false;
    if (id === null) {
      saver.load(null, focus);
      setNote(null);
      setTitle("");
      setLinks({ linked: [], mentioned: [] });
      setWords(0);
      setHeads([]);
      if (p.day) {
        // Today's empty page starts with the time; it is not a file until something is written after it.
        if (p.day === today()) editor?.load(`${clock()} `, 6, focus);
        if (focus) editor?.view.focus();
      } else {
        // A collection with a template: the page starts from it, today and the time filled in. It is not a file
        // until something is written.
        const folder = p.folder;
        const t = folder && folder !== "inbox" ? await (await api()).collectionTemplate(folder).catch(() => "") : "";
        if (t && note() === null && editor && !editor.text()) {
          const text = fill(t, { today: todayText(), date: todayText(), time: clock() });
          editor.load(text, text.length, focus);
        }
        if (focus) titleInput?.focus();
      }
      return;
    }
    try {
      const n = await (await api()).openNote(id);
      saver.load(n, focus);
      setTitle(n.title);
      measure();
      void loadLinks(n.id);
      if (focus) editor?.view.focus();
      // Opened from a search: start where the words are.
      const found = takeJump(n.id, editor?.text() ?? "");
      if (found !== null && editor) {
        editor.view.dispatch({ selection: { anchor: found }, effects: EditorView.scrollIntoView(found, { y: "center" }) });
        return;
      }
      // Coming back to today's page after a gap (≥ 5 min) starts a fresh live entry; quick returns stay in the current one.
      if (editor && n.folder === JOURNAL && n.title === today() && n.body.trim()) {
        if (shouldStartFreshEntry(n.body, new Date(), 5)) {
          const t = `${n.body.replace(/\s+$/, "")}\n\n${clock()} `;
          saver.load({ ...n, body: t }, focus);
          editor.select(t.length, t.length);
          requestAnimationFrame(() => editor?.view.dispatch({ effects: EditorView.scrollIntoView(t.length, { y: "center" }) }));
        } else {
          // Back within a few minutes: where you were, or the end of the last entry.
          const was = places.get(n.id);
          const end = Math.min(was?.head ?? Infinity, n.body.replace(/\s+$/, "").length);
          editor.select(end, end);
          requestAnimationFrame(() => editor?.view.dispatch({ effects: EditorView.scrollIntoView(end, { y: "center" }) }));
        }
        return;
      }
      // Coming back to a note (Back, a link, the library) finds the cursor and the scroll where they were.
      const at = places.get(n.id);
      if (at && editor) {
        editor.select(at.anchor, at.head);
        requestAnimationFrame(() => {
          const sc = host.closest(".page-main");
          if (sc) sc.scrollTop = at.top;
        });
      }
    } catch (e) {
      say(errText(e), { error: true });
      p.onHome();
    }
  }

  const rename = async () => {
    const t = title().trim();
    const n = note();
    if (!n) {
      if (t) saver.changed();
      return;
    }
    if (!t || t === n.title) return setTitle(n.title);
    try {
      await saver.flush();
      const ch = await (await api()).renameNote(n.id, t);
      setNote(ch.note);
      setTitle(ch.note.title);
      const s = await api();
      say(ch.relinked ? `Renamed. ${ch.relinked} links follow it.` : "Renamed", { undo: () => s.undo(ch.token.token).then(() => load(n.id)) });
    } catch (e) {
      say(errText(e), { error: true });
      setTitle(n.title);
    }
  };

  // ---- AI ----------------------------------------------------------------------------------------------------

  const view = () => editor!.view;

  async function run(task: AiTask, from: number, to: number, instruction?: string, label?: string) {
    if (!p.aiReady) return p.onAiSetup();
    setMenu(null);
    const v = view();
    const doc = v.state.doc;
    const text = task === "continue" || task === "summarize" ? doc.sliceString(0, to) : task === "title" ? doc.toString() : doc.sliceString(from, to);
    if (!text.trim()) return say("There is no text to work on yet");
    stepDone("ai");
    last = { task, from, to, instruction, label };
    const mine = ++seq;
    await saver.flush();
    if (task === "explain") {
      const c = v.coordsAtPos(to);
      setExplain({ x: c?.left ?? 0, y: (c?.bottom ?? 0) + 6, text: null, at: to });
    } else if (task !== "title") {
      // Continue and summarize write at the cursor; the rest replace the text they read.
      const adds = task === "continue" || task === "summarize";
      swap(() => setRewrite({ from: adds ? to : from, to, text: null, error: null, label: label ? `${label}, by Claude` : LABELS[task] }));
    }
    // The reply comes as it is written; Esc stops it (the connection is dropped, so Claude stops too).
    const live = aiLive((soFar) => {
      if (mine !== seq) return;
      if (task === "explain") return setExplain((e) => e && { ...e, partial: soFar });
      setRewrite((r) => (r && r.text === null ? { ...r, partial: soFar } : r));
    });
    running = live.id;
    try {
      const { text: out, usage } = await (await api()).aiWrite({ task, text, context: doc.toString(), instruction, noteId: note()?.id }, live);
      if (mine !== seq) return;
      if (task === "explain") return setExplain((e) => e && { ...e, text: out, usage: costLine(usage) });
      if (task === "title") return proposeTitle(out);
      setRewrite((r) => r && { ...r, text: lead(r) + out, cost: costLine(usage) });
    } catch (e) {
      if (mine !== seq) return;
      if (task === "explain") return setExplain(null), say(errText(e), { error: true });
      if (task === "title") return say(errText(e), { error: true });
      setRewrite((r) => r && { ...r, error: errText(e) });
    }
  }

  /** What Claude adds starts a paragraph of its own. */
  const lead = (r: Rewrite) => (r.from === r.to && r.from > 0 && view().state.sliceDoc(r.from - 1, r.from) !== "\n" ? "\n\n" : "");

  /** Puts the change on the page, or takes it off, with the page staying where it was scrolled to. */
  function swap(f: () => void) {
    const box = host.closest<HTMLElement>(".page-main");
    const top = box?.scrollTop ?? 0;
    f();
    if (box) box.scrollTop = top;
  }
  function dropRewrite() {
    if (!rewrite()) return;
    seq++;
    stopRunning();
    swap(() => setRewrite(null));
  }

  const proposeTitle = (t: string) => {
    const clean = t.split("\n")[0].replace(/^["'#\s]+|["'.\s]+$/g, "");
    setTitle(clean);
    if (!note()) return saver.changed();
    say("Suggested title. Enter keeps it, Esc puts the old one back.");
    titleInput.focus();
    titleInput.select();
  };

  const actions = {
    keep() {
      const r = rewrite();
      if (!r || r.text === null || !toKeep()) return;
      const v = view();
      swap(() => setRewrite(null));
      // One edit, so one Ctrl Z takes it back.
      v.dispatch({ changes: { from: r.from, to: r.to, insert: r.text }, selection: { anchor: r.from + r.text.length }, scrollIntoView: true });
      v.focus();
    },
    drop() {
      dropRewrite();
      view().focus();
    },
    retry() {
      const r = rewrite();
      if (!last || !r) return;
      void run(last.task, r.from === r.to ? last.from : r.from, r.to, last.instruction, last.label);
    },
  };

  /** The page with the rewrite on it. */
  const rewritten = createMemo((): Shown | null => {
    const r = rewrite();
    if (!r) return null;
    const now = view().state.doc.toString();
    const wait = { from: r.from, to: r.to };
    const come = r.error ? null : (r.text ?? (r.from === r.to && r.partial ? lead(r) + r.partial : null));
    if (come === null) return { ...changes(now, now), wait };
    return changes(now, now.slice(0, r.from) + come + now.slice(r.to));
  });

  // ---- history -------------------------------------------------------------------------------------------------

  const pastOpen = () => p.inspector === "history" && !p.besideOpen && !rewrite();
  const past = createHistory({
    noteId: () => (pastOpen() ? (note()?.id ?? null) : null),
    current: () => editor?.text() ?? "",
    async onRestored() {
      p.onInspector?.(null);
      const n = note();
      if (n) await load(n.id);
    },
  });
  /** A change on the page: Claude's, or an earlier text. The page's own editor is put away under it. */
  const onPage = (): Shown | null => rewritten() ?? (pastOpen() && past.list()?.length ? past.shown() : null);
  createEffect(() => onPage() && reveal("foot"));
  /** Claude is done, and there is something to keep. */
  const toKeep = () => {
    const r = rewrite();
    return !!r && r.text !== null && !r.error && !!rewritten()?.marks.length;
  };

  /** The selection, or the paragraph around the cursor when nothing is selected. */
  function range(): { from: number; to: number } {
    const s = view().state;
    const sel = s.selection.main;
    if (!sel.empty) return { from: sel.from, to: sel.to };
    const doc = s.doc;
    let a = doc.lineAt(sel.head).number;
    let b = a;
    while (a > 1 && doc.line(a - 1).text.trim()) a--;
    while (b < doc.lines && doc.line(b + 1).text.trim()) b++;
    return { from: doc.line(a).from, to: doc.line(b).to };
  }

  /** Ctrl J, or `/` on an empty line: the one AI menu, below the text it will work on. The rewrites read the
   * selection (or the paragraph at the cursor); your prompts read the selection, or the whole note when nothing
   * was selected. */
  function openMenu() {
    if (!editor || onPage()) return;
    const v = view();
    const sel = v.state.selection.main;
    const r = range();
    if (r.from !== r.to) v.dispatch({ selection: { anchor: r.from, head: r.to } });
    const c = v.coordsAtPos(r.from !== r.to ? r.to : sel.head);
    void loadPrompts();
    // Near the bottom of the window the menu opens above the text, so it never runs off.
    const above = (c?.bottom ?? 0) + MENU_H > innerHeight;
    const y = above ? Math.max(56, (c?.top ?? 0) - 6 - MENU_H) : (c?.bottom ?? 0) + 6;
    // Its words start where the paragraph's do.
    const x = (v.coordsAtPos(v.state.doc.lineAt(r.from !== r.to ? r.from : sel.head).from)?.left ?? 0) - 18;
    setMenu({ x, y, i: 0, q: "", whole: sel.empty, from: r.from, to: r.to, head: sel.head });
  }

  const closeMenu = () => {
    setMenu(null);
    view().focus();
  };

  async function loadPrompts() {
    const s = await api();
    void s.uiSettings().then((u) => setAsks(parseAsks(u[ASKS_KEY])), () => {});
    const [all, counts] = await Promise.all([s.listNotes({ limit: 2000 }), s.copyCounts()]);
    setPrompts(
      all
        .filter((n) => /prompt/i.test(n.folder.split("/")[0]))
        .sort((a, b) => (counts[b.path] ?? 0) - (counts[a.path] ?? 0) || a.title.localeCompare(b.title))
        .slice(0, 8),
    );
  }

  /** One of your prompts on the selection, or on the whole note when nothing was selected. `{{text}}`,
   * `{{code}}`, `{{selection}}` and `{{note}}` are that text; other blanks are asked first. */
  async function runPrompt(n: NoteSummary, r: { from: number; to: number }) {
    if (!p.aiReady) return p.onAiSetup();
    const v = view();
    const full = await (await api()).peekNote(n.id);
    const body = copyBody(full, faces());
    const vs = lastFirst(versionsOf(body), (await lastVersions())[n.path]);
    const text = vs.length ? vs[0].text : body;
    const selected = v.state.sliceDoc(r.from, r.to);
    // A blank for the text itself is the text the prompt runs on; only the others are asked.
    const pre = fill(text, { selection: selected, text: selected, code: selected, note: selected, today: todayText() });
    if (blanks(pre).length) return setFilling({ title: n.title, text: pre, ...r, selected });
    void run("prompt", r.from, r.to, pre, n.title);
  }

  /** The paragraph above an empty line, for "Turn into a checklist" from `/`. */
  function paragraphAbove(head: number): { from: number; to: number } | null {
    const doc = view().state.doc;
    let n = doc.lineAt(head).number - 1;
    while (n >= 1 && !doc.line(n).text.trim()) n--;
    if (n < 1) return null;
    let a = n;
    while (a > 1 && doc.line(a - 1).text.trim()) a--;
    return { from: doc.line(a).from, to: doc.line(n).to };
  }

  interface MenuItem {
    label: string;
    /** What it is, when typing brings up more than what Petrel does itself. */
    side?: string;
    /** Room above it. */
    gap?: boolean;
    go(): void;
  }

  /** What the menu offers now, narrowed by what is typed. It opens on the things done most; your prompts, a title and
   * what you asked before come as you type. Typed words that match nothing are an ask. */
  const menuItems = (): MenuItem[] => {
    const m = menu();
    if (!m) return [];
    const has = m.to > m.from;
    const len = view().state.doc.length;
    const q = m.q.trim();
    // An empty page has nothing to rewrite or continue: asking your notes is what works.
    if (!len) return [{ label: q ? `Ask your notes: “${q}”` : "Ask your notes", go: () => p.onAskNotes?.(q || undefined) }];
    const out: MenuItem[] = [];
    if (has) {
      for (const [task, label] of [
        ["tidy", "Tidy"],
        ["shorten", "Shorten"],
        ["list", "Make a list"],
        ["checklist", "Make a checklist"],
        ["explain", "Explain"],
      ] as const)
        out.push({ label, go: () => void run(task, m.from, m.to) });
    } else {
      const above = paragraphAbove(m.head);
      if (above) out.push({ label: "Make a checklist of the paragraph above", go: () => void run("checklist", above.from, above.to) });
    }
    out.push({ label: "Continue from here", gap: true, go: () => void run("continue", m.head, m.head) });
    out.push({ label: "Summarize the note", go: () => void run("summarize", m.head, m.head) });
    const about = note();
    if (about) out.push({ label: "Ask about this note", go: () => askAbout() });
    if (!q) return out;
    out.push({ label: "Suggest a title", go: () => void run("title", 0, len) });
    const promptRange = m.whole ? { from: 0, to: len } : { from: m.from, to: m.to };
    for (const n of prompts()) out.push({ label: n.title, side: m.whole ? "prompt, whole note" : "prompt", go: () => void runPrompt(n, promptRange) });
    const target = has ? { from: m.from, to: m.to } : { from: 0, to: len };
    for (const a of asks()) out.push({ label: a, side: "asked before", go: () => void (rememberAsk(a), run("custom", target.from, target.to, a)) });
    const found = rank(q, out, (x) => x.label).map((x) => ({ ...x, gap: false }));
    const asked = /\?\s*$/.test(q) && about;
    const rewrite: MenuItem = { label: `Rewrite: “${q}”`, go: () => void (rememberAsk(q), run("custom", target.from, target.to, q)) };
    const question: MenuItem = { label: `Ask about this note: “${q}”`, go: () => askAbout(q) };
    // A question mark means a question, so it comes before the rewrite.
    const both = !about ? [rewrite] : asked ? [question, rewrite] : [rewrite, question];
    return [...found.filter((x) => x.label !== "Ask about this note"), ...both];
  };
  /** "Ask about this note": the question goes to Ctrl K, which answers from this note alone. */
  async function askAbout(q?: string) {
    const n = note();
    if (!n) return;
    if (!p.aiReady) return p.onAiSetup();
    await saver.flush();
    p.onAsk?.({ id: n.id, title: n.title, ask: q });
  }

  const menuKey = (e: KeyboardEvent) => {
    const m = menu();
    if (!m) return;
    const items = menuItems();
    const n = items.length;
    const digit = Number(e.key);
    const show = () => queueMicrotask(() => document.querySelector(".ai-menu .mini-row.on")?.scrollIntoView({ block: "nearest" }));
    if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) (setMenu({ ...m, i: (m.i + 1) % Math.max(1, n) }), show());
    else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) (setMenu({ ...m, i: (m.i + n - 1) % Math.max(1, n) }), show());
    else if (e.key === "Enter") {
      const it = items[m.i];
      setMenu(null);
      if (it) it.go();
      else view().focus();
    } else if (e.key === "Escape" || (e.ctrlKey && e.key.toLowerCase() === "j")) closeMenu();
    else if (!m.q && digit >= 1 && digit <= Math.min(9, n)) {
      setMenu(null);
      items[digit - 1].go();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  // ---- headings in the margin ---------------------------------------------------------------------------------

  const [heads, setHeads] = createSignal<Heading[]>([]);
  // The [[links]] going out of the note, for the margin.
  const [outLinks, setOutLinks] = createSignal<string[]>([]);
  const followLink = async (inner: string) => {
    const r = await (await api()).resolveLink(inner);
    if (r.kind === "note") p.onOpen(r.id);
    else say("That note does not exist yet. Alt Enter on the link makes it.");
  };
  const [here, setHere] = createSignal(-1);
  // The margin steps back while you type, and comes back when you stop.
  const [typingNow, setTypingNow] = createSignal(false);
  let typingTimer: ReturnType<typeof setTimeout> | undefined;
  /** A day's page: what it holds, for its foot ("3 entries · 1 task done"). */
  const measure = () => {
    const t = editor?.text() ?? "";
    setWords(wordCount(t));
    setHeads(outline(t));
    setOutLinks([...new Set(parseLinks(t).map((l) => l.inner.split("|")[0].trim()))].slice(0, 30));
    setHere(currentHeading(heads(), editor?.cursor() ?? 0));
  };
  // Counting words and reading headings and links goes over the whole text; on a long note that waits for a
  // pause in the typing instead of running on every key.
  let measureTimer: ReturnType<typeof setTimeout> | undefined;
  const measureSoon = () => {
    clearTimeout(measureTimer);
    if ((editor?.view.state.doc.length ?? 0) < LONG_NOTE) return measure();
    measureTimer = setTimeout(measure, 400);
  };
  onCleanup(() => clearTimeout(measureTimer));
  const hasLinks = () => !!(links().linked.length || links().mentioned.length || related() || similar().length);
  const minLevel = () => Math.min(...heads().map((h) => h.level));
  const jump = (from: number) => {
    const v = view();
    v.dispatch({ selection: { anchor: from }, effects: EditorView.scrollIntoView(from, { y: "start", yMargin: 80 }) });
    v.focus();
  };

  onMount(() => {
    warmSnippets();
    editor = createEditor(host, () => {
      saver.changed();
      measureSoon();
      setTypingNow(true);
      clearTimeout(typingTimer);
      typingTimer = setTimeout(() => setTypingNow(false), 1500);
      setMenu(null);
      setExplain(null);
    });
    saver = createNoteSaver({
      store: api,
      editor: () => editor,
      note,
      setNote,
      setSave: (s) => {
        setSave(s);
        if (s === "saved") forgetSnippets();
      },
      fresh: () => ({ folder: p.folder, title: dayPage() ?? title() }),
      conflict: (path) => say(`This note was also changed elsewhere. That copy is kept as ${path}.`, { error: true }),
      clean: (body) => (dayPage() ? dropBareStamps(body) : body),
    });
    editor.setExtra([
      EditorView.updateListener.of((u) => {
        if (u.selectionSet || u.docChanged) setHere(currentHeading(heads(), u.state.selection.main.head));
      }),
      cleanPaste(() => say("Pasted as Markdown. Ctrl Z for plain text.")),
      pictureExtensions(() => note()?.folder ?? p.folder),
      dayExtensions(() => dayPage() === today()),
      chordExtensions(() => note()?.folder ?? p.folder),
      snippetAutoExpand,
      linkExtensions({
        more: [snippetCompletions],
        open: async (inner) => {
          const r = await (await api()).resolveLink(inner);
          if (r.kind === "note") p.onOpen(r.id);
          else if (r.kind === "missing") {
            const n = await (await api()).createNote(r.folder ?? p.folder, r.title, "", []);
            p.onOpen(n.id);
          }
        },
        resolve: async (inner) => (await api()).resolveLink(inner),
        preview: async (r) => {
          if (r.kind !== "note") return null;
          const n = await (await api()).peekNote(r.id);
          return { title: n.title, where: folderName(n.folder), text: n.body.slice(0, 280) };
        },
        targets: async (text) => (await api()).linkTargets(text, 12),
        beside: async (inner) => {
          const r = await (await api()).resolveLink(inner);
          if (r.kind === "note") p.onBeside?.(r.id);
          else say("That note does not exist yet. Alt Enter makes it.");
        },
      }),
    ]);
    editor.view.contentDOM.addEventListener("keydown", (e) => {
      // Typing, not shortcuts, quiets the chrome. AltGr letters arrive as Ctrl Alt on Windows and are typing too.
      const writes = (e.key.length === 1 && (!(e.ctrlKey || e.metaKey) || e.altKey)) || (!e.ctrlKey && /^(Enter|Backspace|Delete)$/.test(e.key));
      if (p.readMode) return;
      if (writes) hush();
      if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const s = view().state;
        const line = s.doc.lineAt(s.selection.main.head);
        if (!line.text.trim() && s.selection.main.empty) {
          e.preventDefault();
          openMenu();
        }
      }
    }, true);
    p.ref({
      note,
      text: () => editor?.text() ?? "",
      flush: () => saver.flush(),
      selectedText: () => {
        const s = view().state.selection.main;
        return s.empty ? view().state.doc.toString() : view().state.sliceDoc(s.from, s.to);
      },
      ai: (task) => {
        const r = task === "continue" || task === "summarize" ? { from: view().state.doc.length, to: view().state.doc.length } : { from: 0, to: view().state.doc.length };
        const s = view().state.selection.main;
        void run(task, s.empty ? r.from : s.from, s.empty ? r.to : s.to);
      },
      findRelated,
      task: () => {
        toggleTask(view());
        view().focus();
      },
      reload: () => load(note()?.id ?? null),
      showTask: (text) => {
        const doc = view().state.doc;
        for (let n = 1; n <= doc.lines; n++) {
          const line = doc.line(n);
          if (/\[ \]/.test(line.text) && line.text.includes(text)) {
            view().dispatch({ selection: { anchor: line.from, head: line.to }, scrollIntoView: true });
            return;
          }
        }
      },
      dirty: () => saver.dirty(),
      refresh: async () => {
        const n = note();
        if (!n || saver.dirty() || !editor || onPage()) return false;
        const fresh = await (await api()).openNote(n.id).catch(() => null);
        if (!fresh || saver.dirty()) return false;
        if (fresh.body === editor.text()) {
          setNote({ ...n, hash: fresh.hash, modifiedAt: fresh.modifiedAt });
          return true;
        }
        const at = editor.cursor();
        const top = editor.view.scrollDOM.scrollTop;
        saver.load(fresh, editor.view.hasFocus);
        editor.select(at, at);
        editor.view.scrollDOM.scrollTop = top;
        measure();
        return true;
      },
      focus: () => editor?.view.focus(),
    });
    void load(p.id);
  });

  createEffect(
    on(
      () => !!p.readMode,
      (reading) => {
        editor?.setReading(reading);
        if (!reading) return;
        // Read at full strength, foot and all, and the arrows move the page.
        wake();
        editor?.view.contentDOM.focus({ preventScroll: true });
      },
      { defer: true },
    ),
  );
  createEffect(() => editor?.setTypewriter(prefs().typewriter));
  createEffect(() => editor?.setFocusMode(prefs().focus));
  createEffect(() => editor?.setQuietMarks(prefs().quietMarks));
  const noteIs = createMemo(() => note() && ([note()!.id, note()!.folder] as const), null, { equals: (a, b) => a?.[0] === b?.[0] && a?.[1] === b?.[1] });
  createEffect(on(noteIs, (n) => p.onNoteId?.(n?.[0] ?? null, n?.[1] ?? null)));

  // Another note, or another day whose page has no file yet (the id stays null): load again.
  createEffect(on(() => [p.id, p.day] as const, ([id, day], prev) => {
    if (editor && (id !== (note()?.id ?? null) || day !== prev?.[1])) void load(id);
  }, { defer: true }));

  // Keep a trailing empty live entry's clock fresh while Today's page stays open or regains focus.
  createEffect(() => {
    if (dayPage() !== today()) return;
    const syncClock = () => editor?.view && refreshBareTail(editor.view);
    const id = setInterval(syncClock, 30_000);
    window.addEventListener("focus", syncClock);
    onCleanup(() => {
      clearInterval(id);
      window.removeEventListener("focus", syncClock);
    });
  });

  onCleanup(() => {
    keepPlace();
    void saver?.flush();
    editor?.destroy();
  });

  /** What a key does to the change on the page. */
  const changeKey = (key: string): (() => void) | null => {
    const r = rewrite();
    if (r) {
      if (key === "Escape") return actions.drop;
      if (key === "Enter" && r.text !== null && !r.error) return toKeep() ? actions.keep : actions.drop;
      if (key.toLowerCase() === "r" && (r.text !== null || r.error)) return actions.retry;
      return null;
    }
    if (key === "Escape") return closePast;
    if (key === "ArrowDown" || key === "j") return () => past.step(1);
    if (key === "ArrowUp" || key === "k") return () => past.step(-1);
    if (key === "Enter" && past.at() >= 0) return () => void past.restore();
    return null;
  };
  const closePast = () => {
    swap(() => p.onInspector?.(null));
    view().focus();
  };

  const onKey = (e: KeyboardEvent) => {
    // A change on the page answers its keys wherever the focus is: there is nothing to type on.
    const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
    const act = onPage() && !typing && !e.ctrlKey && !e.altKey && !e.metaKey && !document.querySelector(".scrim, .menu") ? changeKey(e.key) : null;
    if (act) {
      e.preventDefault();
      e.stopPropagation();
      return act();
    }
    if (pastOpen() && !onPage() && e.key === "Escape" && !document.querySelector(".scrim, .menu")) {
      e.preventDefault();
      e.stopPropagation();
      return closePast();
    }
    if (explain() && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      return closeExplain();
    }
    if (matches(e, "ai")) {
      e.preventDefault();
      if (menu()) return closeMenu();
      // Claude writes on the page, so asking ends the reading.
      if (p.readMode) p.onExitRead?.();
      openMenu();
    }
  };
  document.addEventListener("keydown", onKey, true);
  onCleanup(() => document.removeEventListener("keydown", onKey, true));

  async function findRelated() {
    const n = note();
    if (!n) return;
    if (!p.aiReady) return p.onAiSetup();
    setRelated("loading");
    try {
      setRelated(await (await api()).aiRelated(n.id));
    } catch (e) {
      setRelated(null);
      say(errText(e), { error: true });
    }
  }

  const closeExplain = () => {
    seq++;
    stopRunning();
    setExplain(null);
    view().focus();
  };

  const insertExplain = () => {
    const x = explain();
    if (!x?.text) return;
    const v = view();
    const line = v.state.doc.lineAt(x.at);
    v.dispatch({ changes: { from: line.to, insert: `\n\n> ${x.text.replace(/\n/g, "\n> ")}` } });
    setExplain(null);
    v.focus();
  };

  const saveLabel = () =>
    ({ saved: "Saved", dirty: "Editing", saving: "Saving…", error: "Not saved" })[save()];
  const synced = () => /google drive|googledrive|my drive|onedrive|dropbox|syncthing/i.test(p.root);
  const showInspector = () => !p.besideOpen && (p.inspector === "about" || p.inspector === "history");
  // Opened with a key while the rest is faded: it is what you asked for, so it is not.
  createEffect(
    on(
      () => p.inspector,
      (what) => {
        if (!what) return;
        setTypingNow(false);
        reveal("about");
      },
      { defer: true },
    ),
  );
  /** For the margin's one line about the history, read when the margin opens. */
  const [versions, setVersions] = createSignal<NoteVersion[] | null>(null);
  createEffect(
    on(
      () => (p.inspector === "about" ? (note()?.id ?? null) : null),
      (id) => {
        setVersions(null);
        if (id !== null) void api().then((s) => s.noteVersions(id)).then((vs) => note()?.id === id && setVersions(vs), () => {});
      },
    ),
  );

  /** The line under the page while you write or read. */
  const writing = () => (
    <footer class="page-foot">
      <span>{words()} {words() === 1 ? "word" : "words"}</span>
      <Show when={p.notice}>
        <span class="notice">{p.notice}</span>
      </Show>
      <span class="grow" />
      <Show
        when={!p.readMode}
        fallback={
          <>
            <span>Reading</span>
            <button type="button" class="act" onClick={() => p.onExitRead?.()}>
              <span class="act-key">Esc</span>
              <span class="act-name">Write</span>
            </button>
          </>
        }
      >
        <span class="state" classList={{ bad: save() === "error", saved: save() === "saved" && !!note() }} title={synced() ? p.root : undefined}>
          {saveLabel()}
        </span>
      </Show>
    </footer>
  );
  /** The line under an earlier text. */
  const pastFoot = () => (
    <ChangeFoot main={past.at() >= 0 ? "Bring back" : undefined} onMain={() => void past.restore()} says={past.at() < 0 ? "The text as it is now" : said(past.shown()!, true) || "The same text as now"}>
      <Act key="↑ ↓" name="Older, newer" onClick={() => past.step(1)} />
      <Act key="Esc" name="Close" onClick={closePast} />
    </ChangeFoot>
  );

  return (
    <div class="page" classList={{ reading: !!p.readMode, "day-page": !!dayPage(), "beside-open": !!p.besideOpen, "inspector-open": showInspector(), changing: !!onPage() }}>
      <div class="page-split">
      <div class="page-main">
        <div class="sheet">
          <Show when={dayPage()}>
            {(d) => (
              <DayHead day={d()} onDay={(x) => p.onDay?.(x)} />
            )}
          </Show>
          <input
            ref={titleInput}
            hidden={!!dayPage()}
            class="title-input"
            placeholder="Title"
            readOnly={!!p.readMode}
            value={title()}
            onInput={(e) => setTitle(e.currentTarget.value)}
            onBlur={rename}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === "ArrowDown") {
                e.preventDefault();
                editor?.view.focus();
              } else if (e.key === "Escape" && note()) {
                e.preventDefault();
                e.stopPropagation();
                setTitle(note()!.title);
                editor?.view.focus();
              }
            }}
          />
          <div class="writer" ref={host} hidden={!!onPage()} />
          <Show when={onPage()}>
            {(c) => <ChangeView shown={c()} folder={note()?.folder ?? p.folder} of={rewrite()?.text ?? past.at()} />}
          </Show>
          <Show when={!note() && !dayPage() && !words() && !title()}>
            <FirstSteps />
          </Show>
        </div>
      </div>

      {/* The margin: what is about the note, beside the text when there is room, over the page's edge when there is
          not. The text never moves for it. */}
      <Show when={showInspector()}>
        <aside class="note-about" classList={{ quiet: typingNow() && p.inspector !== "history", past: p.inspector === "history" }} aria-label={p.inspector === "history" ? "History" : "About this note"}>
            <Show
              when={p.inspector === "history"}
              fallback={
                <>
                  <Show when={dayPage()}>
                    {(d) => <DayMargin day={d()} state={day} onDay={(x) => p.onDay?.(x)} onOpen={p.onOpen} onWeek={p.onWeek} />}
                  </Show>
                  <Show when={!dayPage() && heads().length}>
                    <section aria-label="On this page">
                      <h4>On this page</h4>
                      <For each={heads()}>
                        {(h, i) => (
                          <button
                            class="outline-row"
                            classList={{ on: i() === here() }}
                            style={{ "padding-left": `${(h.level - minLevel()) * 12}px` }}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => jump(h.from)}
                          >
                            {h.text}
                          </button>
                        )}
                      </For>
                    </section>
                  </Show>
                  <Show when={outLinks().length}>
                    <section aria-label="Links in this note">
                      <h4>Links</h4>
                      <For each={outLinks()}>
                        {(l) => (
                          <button class="link-row" onClick={() => void followLink(l)}>
                            <span class="link-title">{l}</span>
                          </button>
                        )}
                      </For>
                    </section>
                  </Show>
                  <Show when={hasLinks()}>
                    <section class="margin-links">
                      <Show when={links().linked.length}>
                        <h4>Linked from</h4>
                        <For each={links().linked}>
                          {(b) => (
                            <button class="link-row" onClick={() => p.onOpen(b.id)}>
                              <span class="link-title">{b.title}</span>
                              <span class="link-line">{b.line.replace(/\[\[|\]\]/g, "")}</span>
                            </button>
                          )}
                        </For>
                      </Show>
                      <Show when={links().mentioned.length}>
                        <h4>Mentioned in</h4>
                        <For each={links().mentioned}>
                          {(b) => (
                            <button class="link-row" onClick={() => p.onOpen(b.id)}>
                              <span class="link-title">{b.title}</span>
                              <span class="link-line">{b.line}</span>
                            </button>
                          )}
                        </For>
                      </Show>
                      <Show when={!dayPage() && !related() && similar().length}>
                        <h4>Shares words with</h4>
                        <For each={similar()}>
                          {(n) => (
                            <button class="link-row" onClick={() => p.onOpen(n.id)}>
                              <span class="link-title">{listName(n)}</span>
                              <span class="link-line">{folderName(n.folder)}</span>
                            </button>
                          )}
                        </For>
                      </Show>
                      <Show when={related()}>
                        <h4><span class="spark">✦</span> Related</h4>
                        <Show when={Array.isArray(related())} fallback={<p class="ai-thinking">Claude is looking through your notes…</p>}>
                          <Show when={(related() as AiRelated[]).length} fallback={<p class="muted small">Nothing closely related.</p>}>
                            <For each={related() as AiRelated[]}>
                              {(r) => (
                                <button class="link-row" onClick={() => p.onOpen(r.id)}>
                                  <span class="link-title">{r.title}</span>
                                  <span class="link-line">{r.why}</span>
                                </button>
                              )}
                            </For>
                          </Show>
                        </Show>
                      </Show>
                    </section>
                  </Show>
                  {/* A day's margin is the day: its history is on Ctrl H. */}
                  <Show when={note() && !dayPage()}>
                    <section aria-label="History">
                      <h4>History</h4>
                      <Show when={versions()?.length} fallback={<p class="muted small">No versions yet</p>}>
                        <button class="link-row" onClick={() => p.onInspector?.("history")}>
                          <span class="link-title">{versions()!.length === 1 ? "1 version" : `${versions()!.length} versions`}</span>
                          <span class="link-line">The last one from {ago(versions()![0].createdAt)}</span>
                        </button>
                      </Show>
                    </section>
                  </Show>
                  <Show when={note() && !dayPage() && !related()}>
                    <button class="link small margin-related" onClick={() => p.aiReady ? findRelated() : p.onAiSetup()}>
                      <span class="spark">✦</span> Find related notes
                    </button>
                  </Show>
                </>
              }
            >
              <HistoryList h={past} />
            </Show>
        </aside>
      </Show>
      </div>
      <Show when={onPage()} fallback={writing()}>
        <Show when={rewrite()} fallback={pastFoot()}>
          {(r) => (
            <ChangeFoot
              main={toKeep() ? "Keep" : undefined}
              onMain={actions.keep}
              bad={!!r().error}
              says={
                r().error ??
                (r().text === null
                  ? `Claude is writing…${r().partial ? ` ${wordCount(r().partial!)} words` : ""}`
                  : [toKeep() ? r().label : "Claude would change nothing here", r().cost].filter(Boolean).join(", "))
              }
            >
              <Act key="Esc" name={r().text === null && !r().error ? "Stop" : toKeep() ? "Drop" : "Close"} onClick={actions.drop} />
              <Show when={r().text !== null || r().error}>
                <Act key="r" name="Try again" onClick={actions.retry} />
              </Show>
            </ChangeFoot>
          )}
        </Show>
      </Show>

      <Show when={menu()}>
        {(m) => (
          <div class="menu mini ai-menu" style={{ left: `${Math.max(12, Math.min(m().x, innerWidth - 312))}px`, top: `${m().y}px` }} role="dialog" aria-label="Ask Claude">
            <input
              ref={(el) => setTimeout(() => el.focus())}
              class="mini-ask"
              aria-label="What Claude should do"
              placeholder={`What to do with ${m().to > m().from ? (m().whole ? "this paragraph" : "the selection") : "this note"}`}
              value={m().q}
              onInput={(e) => setMenu({ ...m(), q: e.currentTarget.value, i: 0 })}
              onKeyDown={menuKey}
              onBlur={() => setMenu(null)}
            />
            <div class="mini-list" role="listbox">
              <For each={menuItems()}>
                {(x, i) => (
                  <>
                    <Show when={x.gap && i() > 0}>
                      <div class="mini-gap" />
                    </Show>
                    <button
                      type="button"
                      class="mini-row"
                      role="option"
                      aria-selected={i() === m().i}
                      classList={{ on: i() === m().i }}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseMove={() => i() !== m().i && setMenu({ ...m(), i: i() })}
                      onClick={() => {
                        setMenu(null);
                        x.go();
                      }}
                    >
                      <span class="mini-name">{x.label}</span>
                      <span class="mini-side">
                        {x.side}
                        {i() === m().i ? " ↵" : ""}
                      </span>
                    </button>
                  </>
                )}
              </For>
            </div>
          </div>
        )}
      </Show>

      <Show when={filling()}>
        {(f) => (
          <FillBlanks
            title={f().title}
            text={f().text}
            selection={f().selected}
            onClose={() => (setFilling(null), view().focus())}
            onRun={(t) => {
              const x = f();
              setFilling(null);
              view().focus();
              void run("prompt", x.from, x.to, t, x.title);
            }}
          />
        )}
      </Show>

      <Show when={explain()}>
        {(x) => (
          <div class="explain" style={{ left: `${Math.min(x().x, innerWidth - 380)}px`, top: `${x().y}px` }}>
            <div class="menu-head">
              <span class="spark">✦</span> Explained
            </div>
            <p classList={{ "ai-thinking": x().text === null && !x().partial }}>{x().text ?? (x().partial || "Claude is reading…")}</p>
            <div class="explain-foot">
              <Show when={x().text}>
                <Act key="" name="Add below as a quote" onClick={insertExplain} />
              </Show>
              <Act key="Esc" name={x().text ? "Close" : "Stop"} onClick={closeExplain} />
              <span class="grow" />
              <span>{x().usage}</span>
            </div>
          </div>
        )}
      </Show>
    </div>
  );
}
