// The Quick Bar (`petrel --capture` or `petrel --picker`): one frameless window with two tabs.
//
// - Copy: only the things to copy (prompts, snippets, any collection marked to copy), grouped under their
//   collection. A click picks a row; Enter, a double click or Copy copies. `{{blanks}}` are filled in place on
//   the right, Ctrl Enter pastes into the app in front, Alt ←/→ switches versions, Ctrl J runs a prompt on the
//   selection, Ctrl O opens the card in Petrel. Pages are not here: they are notes, found with Ctrl K.
// - Capture: write at once, with the selection as a quote card, `@` routing, the places in the foot, and five
//   scratch pages on Ctrl 1–5.
// - Ctrl Tab, or a click on the tab, switches in place; what was typed in Capture stays.

import { autocompletion, startCompletion, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { EditorState, RangeSetBuilder, StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { createEffect, createMemo, createResource, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { aiLive, api, errText, type CaptureContext, type Note, type NoteSummary } from "./api";
import { fill } from "./blanks";
import { createBlanks, keepVersion, lastVersions } from "./collection/BlankFields";
import InlineTemplate from "./collection/InlineTemplate";
import { copyFilled } from "./collection/copyItem";
import { loadUsed, type Used } from "./collection/lastUsed";
import { copyBody, snippetsOf, type Snippet } from "./collection/snippetText";
import { hasVersions, lastFirst, versionsOf, type Version } from "./collection/versions";
import { titleFrom } from "./copy";
import { createEditor, type EditorHandle } from "./editor/editor";
import { cleanPaste } from "./editor/paste";
import { pictureExtensions } from "./editor/pictures";
import { snippetAutoExpand, snippetCompletions, warmSnippets } from "./editor/snippets";
import { placeRows, targetLabel, type Row, type Target } from "./inbox/Destination";
import { fileCapture, filedCounts } from "./inbox/file";
import { lastLine, quoteBlock, titleLine } from "./inbox/quote";
import { pickRoute, strip, tokens, typingToken } from "./inbox/route";
import { dayOptions, dayTitle, dayWord, today } from "./journal/days";
import { keyLabel, matches } from "./keys";
import { kindOf } from "./library/Card";
import { toCopy, topOf } from "./library/faces";
import Mark, { faces, hueClass, loadFaces } from "./library/Mark";
import { blankNames, codePreview, highlightParts, subOf } from "./library/preview";
import { completionTheme } from "./notes/links";
import { createNoteSaver, type SaveState } from "./notes/saver";
import { fold } from "./palette/match";
import { applyPrefs, parsePrefs } from "./settings/prefs";
import { ago, folderName, Kbd, KeyHints, say, ToastView } from "./ui";
import { rest, whenOpened } from "./warm";

type Mode = "copy" | "capture";

const LAST = "ui.capture.last";
const PAGE_HUES = ["ochre", "teal", "rose", "green", "plum"];

/** Where the last capture's text ends; drawn faded above new typing. */
const setEndEffect = StateEffect.define<number>();
const earlierEnd = StateField.define<number>({
  create: () => 0,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setEndEffect)) return e.value;
    return v ? tr.changes.mapPos(v, -1) : v;
  },
});
const quoteLine = Decoration.line({ class: "cap-quote-line" });
const hidden = Decoration.replace({});
/** Where the quote card's × reports to; the window sets it once the editor exists. */
let onDropQuote: () => void = () => {};
class DropQuoteWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "cap-quote-x";
    b.textContent = "×";
    b.title = "Drop the quote";
    b.setAttribute("aria-label", "Drop the quote");
    b.onmousedown = (e) => (e.preventDefault(), onDropQuote());
    return b;
  }
  ignoreEvent() {
    return true;
  }
}
const dropX = Decoration.widget({ widget: new DropQuoteWidget(), side: -1 });
/** The selection at the top reads as a card: its lines on a wash, without the Markdown `>` marks, and an × to drop it. */
const quoteCard = EditorView.decorations.compute(["doc"], (s) => {
  const b = new RangeSetBuilder<Decoration>();
  for (let n = 1; n <= s.doc.lines; n++) {
    const line = s.doc.line(n);
    if (!line.text.startsWith(">")) break;
    const mark = line.from + (line.text.startsWith("> ") ? 2 : 1);
    b.add(line.from, line.from, quoteLine);
    if (n === 1) b.add(line.from, line.from, dropX);
    b.add(line.from, mark, hidden);
  }
  return b.finish();
});
/** The quote's lines at the top, and the blank lines after them. */
function quoteEnd(s: EditorState): number {
  let end = 0;
  let n = 1;
  for (; n <= s.doc.lines && s.doc.line(n).text.startsWith(">"); n++) end = s.doc.line(n).to;
  if (!end) return 0;
  for (; n <= s.doc.lines && !s.doc.line(n).text.trim(); n++) end = s.doc.line(n).to;
  return Math.min(s.doc.length, end + (n <= s.doc.lines ? 1 : 0));
}
const faded = Decoration.mark({ class: "cm-earlier" });
const earlierDeco = EditorView.decorations.compute([earlierEnd], (s) => {
  const end = s.field(earlierEnd);
  return end > 0 ? Decoration.set([faded.range(0, end)]) : Decoration.none;
});
const setFoldEffect = StateEffect.define<boolean>();
const earlierFolded = StateField.define<boolean>({
  create: () => true,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setFoldEffect)) return e.value;
    return v;
  },
});
function foldEnd(s: EditorState): number {
  const end = s.field(earlierEnd, false) ?? 0;
  if (!end || !s.field(earlierFolded, false)) return 0;
  const line = s.doc.lineAt(end);
  if (line.number < s.doc.lines) {
    const next = s.doc.line(line.number + 1);
    if (!next.text.trim() && next.number < s.doc.lines) return next.to;
  }
  return line.to;
}
const folded = Decoration.replace({ block: true });
const foldSet = (s: EditorState) => {
  const to = foldEnd(s);
  return to > 0 ? Decoration.set([folded.range(0, to)]) : Decoration.none;
};
const earlierFold: Extension = [
  earlierFolded,
  EditorView.decorations.compute([earlierEnd, earlierFolded], foldSet),
  EditorView.atomicRanges.of((v) => foldSet(v.state)),
  EditorState.transactionFilter.of((tr) => {
    if (!tr.docChanged || !(tr.isUserEvent("input") || tr.isUserEvent("delete") || tr.isUserEvent("move"))) return tr;
    const to = foldEnd(tr.startState);
    let touches = false;
    tr.changes.iterChangedRanges((a) => (touches ||= to > 0 && a <= to));
    return touches ? [] : tr;
  }),
];

async function topFolders(): Promise<string[]> {
  const fs = await (await api()).noteFolders();
  return fs.map((f) => f.path).filter((f) => !f.includes("/") && f !== "inbox" && f !== "journal" && !f.startsWith("."));
}

export default function QuickBar() {
  const [mode, setMode] = createSignal<Mode>(location.search.includes("capture") ? "capture" : "copy");
  const [leaving, setLeaving] = createSignal(false);
  let closing = false;

  // Shared context from the front app
  const [ctx, setCtx] = createSignal<CaptureContext | null>(null);
  const [selCleared, setSelCleared] = createSignal(false);
  const selectionText = () => (selCleared() ? "" : (ctx()?.text ?? "").trim());

  // =========================================================================
  // COPY MODE STATE
  // =========================================================================
  let searchInput: HTMLInputElement | undefined;
  let listEl: HTMLDivElement | undefined;
  let peekEl: HTMLDivElement | undefined;
  const [q, setQ] = createSignal("");
  const [i, setI] = createSignal(0);
  const [vi, setVi] = createSignal(0);
  const [here, setHere] = createSignal<Record<string, number>>({});
  const [used, setUsed] = createSignal<Used>({});
  /** Ctrl J inline run inside the right pane. */
  const [run, setRun] = createSignal<{ item: NoteSummary; prompt: string; phase: "ready" | "running" | "done" | "error"; out: string } | null>(null);

  const [data, { refetch }] = createResource(async () => {
    const s = await api();
    const [all, counts] = await Promise.all([s.listNotes({ limit: 2000 }), s.copyCounts()]);
    return { all: all.filter((n) => n.folder !== "inbox"), counts };
  });
  const [last] = createResource(lastVersions);
  const [peeked] = createResource(data, async (d) => {
    const ids = d.all.filter((n) => hasVersions(n.folder, faces())).slice(0, 400).map((n) => n.id);
    const whole = ids.length ? await (await api()).peekNotes(ids).catch(() => []) : [];
    const f = faces();
    return {
      bodies: new Map(whole.map((n) => [n.id, copyBody(n, f)])),
      triggers: new Map<number, Snippet[]>(whole.map((n) => [n.id, snippetsOf(n.title, n.body)])),
    };
  });
  const bodies = () => peeked()?.bodies;
  const triggerMap = () => peeked()?.triggers;
  const [inText] = createResource(q, async (text) =>
    text.trim() ? new Set((await (await api()).searchNotes(text, 80).catch(() => [])).map((n) => n.id)) : new Set<number>(),
  );

  /** Only things to copy: a page is a note, and notes are found with Ctrl K, not pasted from here. */
  const copyable = createMemo(() => (data()?.all ?? []).filter((n) => toCopy(n.folder, faces())));
  /** Collections, most used first: the order of the headings when nothing is typed. */
  const groupOrder = createMemo(() => {
    const d = data();
    const seen = new Map<string, number>();
    for (const n of copyable()) seen.set(topOf(n.folder), (seen.get(topOf(n.folder)) ?? 0) + (d?.counts[n.path] ?? 0) + 1);
    return [...seen.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([top]) => top);
  });
  /** The typed trigger word when searching with a leading `;` (e.g. `;sig` -> `sig`). */
  const triggerQuery = () => {
    const raw = q().trim();
    return raw.startsWith(";") ? raw.slice(1).toLowerCase() : "";
  };
  const triggerScore = (id: number, word: string): number => {
    const list = triggerMap()?.get(id);
    if (!list?.length || !word) return 0;
    let best = 0;
    for (const s of list) {
      if (s.trigger === word || s.groupTrigger === word) best = Math.max(best, s.explicit ? 2000 : 1200);
      else if (s.trigger.startsWith(word) || s.groupTrigger?.startsWith(word)) best = Math.max(best, s.explicit ? 500 : 250);
    }
    return best;
  };
  const rows = createMemo(() => {
    const d = data();
    if (!d) return [];
    const tq = triggerQuery();
    const words = fold(tq || q()).split(/\s+/).filter(Boolean);
    const deep = inText.latest ?? new Set<number>();
    const h = here();
    const score = (n: NoteSummary) => {
      const t = fold(n.title);
      let s = (h[n.path] ?? 0) * 1000 + (d.counts[n.path] ?? 0);
      if (words.length === 1) s += triggerScore(n.id, words[0]);
      for (const w of words) s += t.startsWith(w) ? 30 : t.includes(w) ? 15 : 0;
      return s;
    };
    const hits = copyable()
      .filter((n) => {
        if (!words.length) return true;
        if (words.length === 1 && triggerScore(n.id, words[0]) > 0) return true;
        if (tq) return false;
        return deep.has(n.id) || words.every((w) => fold(n.title + " " + n.folder + " " + n.preview).includes(w));
      })
      .sort((a, b) => score(b) - score(a) || b.modifiedAt - a.modifiedAt);
    // Rows stay under their collection's heading. While searching, the collection with the best hit comes first.
    const rank = new Map<string, number>();
    if (words.length) hits.forEach((n, k) => rank.has(topOf(n.folder)) || rank.set(topOf(n.folder), k));
    else groupOrder().forEach((top, k) => rank.set(top, k));
    const at = new Map(hits.map((n, k) => [n.id, k]));
    return hits
      .slice()
      .sort((a, b) => (rank.get(topOf(a.folder)) ?? 999) - (rank.get(topOf(b.folder)) ?? 999) || at.get(a.id)! - at.get(b.id)!)
      .slice(0, 60);
  });

  createEffect(() => {
    const len = rows().length;
    if (len > 0 && i() >= len) setI(len - 1);
  });

  const sel = () => rows()[i()];
  const [body] = createResource(
    () => sel()?.id,
    async (id) => copyBody(await (await api()).peekNote(id), faces()),
  );
  const versions = createMemo((): Version[] => {
    const n = sel();
    const b = body();
    return n && b !== undefined && hasVersions(n.folder, faces()) ? lastFirst(versionsOf(b), last()?.[n.path]) : [];
  });
  // When searching by a per-version `;trigger` (e.g. `;sigf`), jump directly to that version.
  createEffect(() => {
    const n = sel();
    const word = triggerQuery() || q().trim().toLowerCase();
    const vs = versions();
    if (!n || !word || vs.length < 2) return;
    const hit = triggerMap()?.get(n.id)?.find((s) => s.version && s.trigger === word);
    if (!hit?.version) return;
    const idx = vs.findIndex((v) => v.name === hit.version);
    if (idx >= 0) setVi(idx);
  });
  const version = () => versions()[vi() % Math.max(1, versions().length)];
  const shown = () => version()?.text ?? body() ?? sel()?.preview ?? "";
  const isCodeSel = () => {
    const n = sel();
    return !!n && kindOf(n.folder) === "code";
  };

  // Live inline blanks for the currently highlighted item (resets per item/version)
  const blankState = createBlanks(shown, selectionText);
  const shownBlanks = () => (sel() ? blankState.list() : []);

  const scrollActive = () => queueMicrotask(() => listEl?.querySelector(".palette-row.on")?.scrollIntoView({ block: "nearest" }));
  const stepRow = (by: number) => {
    const n = rows().length;
    if (!n) return;
    setI((i() + by + n) % n);
    setVi(0);
    setRun(null);
    scrollActive();
  };
  /** Tab with no blanks to fill: to the first row of the next collection (Shift Tab: the one before). */
  const stepGroup = (back: boolean) => {
    const list = rows();
    if (!list.length) return;
    const starts = list.map((n, k) => (k === 0 || topOf(list[k - 1].folder) !== topOf(n.folder) ? k : -1)).filter((k) => k >= 0);
    const cur = starts.filter((k) => k <= i()).length - 1;
    const next = starts[(cur + (back ? starts.length - 1 : 1)) % starts.length];
    setI(next);
    setVi(0);
    setRun(null);
    scrollActive();
  };

  const closeCopy = async () => {
    if (closing) return;
    closing = true;
    await (await api()).closePicker();
    rest();
  };

  async function doCopy(n: NoteSummary | undefined, paste: boolean, shift = false, byKey = false) {
    if (!n || closing) return;
    const out = shownBlanks().length ? blankState.out() : shown();
    if (shownBlanks().length) void blankState.keep();
    if (version()) void keepVersion(n.path, version()!.name);
    if (!(await copyFilled(n, out, ctx()?.app ?? null))) return;
    if (paste) {
      closing = true;
      rest();
      return void (await api()).pasteIntoFront(shift).catch((e) => console.warn("paste", e));
    }
    // A key copies and the bar is gone at once. A click leaves it a moment, so "Copied" is seen.
    if (!byKey) {
      closing = true;
      await new Promise((r) => setTimeout(r, 300));
      closing = false;
    }
    await closeCopy();
  }

  async function readyRun(n: NoteSummary | undefined) {
    if (!n) return;
    if (!selectionText()) {
      return setRun({ item: n, prompt: "", phase: "error", out: "Nothing was selected in the front app. Select text there first." });
    }
    const prompt = fill(shown(), { selection: "the text", text: "the text", clipboard: "" });
    setRun({ item: n, prompt, phase: "ready", out: "" });
  }

  async function executeRun() {
    const r = run();
    if (!r || r.phase !== "ready") return;
    const s = await api();
    const st = await s.aiStatus().catch(() => null);
    if (!st?.ready) return setRun({ ...r, phase: "error", out: "Claude needs your API key first: Settings › AI in Petrel." });
    setRun({ ...r, phase: "running" });
    try {
      const live = aiLive((soFar) => run()?.phase === "running" && setRun({ ...run()!, out: soFar }));
      const res = await s.aiWrite({ task: "prompt", text: selectionText(), instruction: r.prompt }, live);
      setRun({ ...run()!, phase: "done", out: res.text });
    } catch (e) {
      setRun({ ...run()!, phase: "error", out: errText(e) });
    }
  }

  async function useRunResult(paste: boolean) {
    const r = run();
    if (r?.phase !== "done") return;
    if (!(await copyFilled(r.item, r.out, ctx()?.app ?? null))) return;
    if (paste) {
      closing = true;
      rest();
      return void (await api()).pasteIntoFront(false).catch((e) => console.warn("paste", e));
    }
    await closeCopy();
  }

  const focusFirstBlank = () => {
    const el = peekEl?.querySelector<HTMLElement>("[data-inline-blank]");
    if (el) {
      el.focus();
      if (el instanceof HTMLInputElement) el.select();
      return true;
    }
    return false;
  };

  // =========================================================================
  // CAPTURE MODE STATE
  // =========================================================================
  let capHost: HTMLDivElement | undefined;
  let scratchHost: HTMLDivElement | undefined;
  let editor: EditorHandle | undefined;
  let scratchEd: EditorHandle | undefined;
  let capBooted = false;
  let folders: string[] = [];
  let impliedTimer: ReturnType<typeof setTimeout> | undefined;
  let armed = "";

  const [note, setNote] = createSignal<Note | null>(null);
  const [save, setSave] = createSignal<SaveState>("saved");
  const [target, setTarget] = createSignal<Target | null>(null);
  const [implied, setImplied] = createSignal<Target | null>(null);
  const [earlier, setEarlier] = createSignal<string | null>(null);
  const [earlierShown, setEarlierShown] = createSignal(false);
  const [todayLast, setTodayLast] = createSignal<string | null>(null);
  const [msg, setMsg] = createSignal<string | null>(null);
  const [page, setPage] = createSignal(0);
  const [filled, setFilled] = createSignal<boolean[]>([false, false, false, false, false]);
  const [quickTargets, setQuickTargets] = createSignal<Row[]>([]);
  let scratchTimer: ReturnType<typeof setTimeout> | undefined;
  let scratchDirty = false;

  const saver = createNoteSaver({
    store: async () => {
      const s = await api();
      return { createNote: (_f: string, _t: string, body: string) => s.captureNote(body), saveNote: s.saveNote };
    },
    editor: () => editor,
    note,
    setNote,
    setSave,
    fresh: () => ({ folder: "inbox", title: "capture" }),
    conflict: () => {},
  });

  const end = () => (editor ? editor.view.state.field(earlierEnd, false) ?? 0 : 0);

  async function saveScratch(): Promise<void> {
    clearTimeout(scratchTimer);
    const n = page();
    if (!scratchDirty || !n || !scratchEd) return;
    scratchDirty = false;
    const text = scratchEd.text();
    setFilled((f) => f.map((x, idx) => (idx === n - 1 ? !!text.trim() : x)));
    await (await api()).saveScratchPage(n, text).catch((e) => setMsg(`Scratch not saved: ${e}`));
  }

  function scratchChanged() {
    scratchDirty = true;
    clearTimeout(scratchTimer);
    scratchTimer = setTimeout(() => void saveScratch(), 400);
  }

  async function openScratch(n: number) {
    await saveScratch();
    const to = page() === n ? 0 : n;
    if (to && !scratchEd && scratchHost) {
      warmSnippets();
      scratchEd = createEditor(scratchHost, scratchChanged, { placeholder: "A scratch page: stays here, never filed. Ctrl Enter moves it into the capture." });
      scratchEd.setExtra([
        pictureExtensions(() => "inbox"),
        cleanPaste(() => say("Pasted as Markdown. Ctrl Z for plain text.")),
        snippetAutoExpand,
        autocompletion({ override: [snippetCompletions], icons: false }),
        completionTheme,
      ]);
    }
    if (to && scratchEd) {
      const text = await (await api()).scratchPage(to).catch(() => "");
      scratchEd.load(text, text.length);
    }
    setPage(to);
    (to ? scratchEd : editor)?.view.focus();
  }

  async function scratchToCapture() {
    if (!scratchEd || !editor) return;
    const text = scratchEd.text().replace(/\s+$/, "");
    if (!text) return void openScratch(page());
    scratchEd.load("", 0);
    scratchDirty = true;
    await saveScratch();
    setPage(0);
    const now = editor.text();
    editor.insert(now.trim() ? `\n\n${text}` : text, false);
    editor.view.focus();
    say("Moved scratch text to capture. Esc files it.");
  }

  async function suggestRoute(c: CompletionContext): Promise<CompletionResult | null> {
    const line = c.state.doc.lineAt(c.pos);
    const t = typingToken(line.text.slice(0, c.pos - line.from));
    if (!t) return null;
    const from = c.pos - t.back;
    const w = t.word.toLowerCase();
    const pick = (to: Target) => (view: EditorView, _comp: Completion, a: number, b: number) => {
      const endPos = view.state.doc.sliceString(b, b + 1) === " " ? b + 1 : b;
      const startPos = endPos === b && view.state.doc.sliceString(a - 1, a) === " " ? a - 1 : a;
      view.dispatch({ changes: { from: startPos, to: endPos, insert: "" } });
      setTarget(to);
    };
    const fs = folders.filter((f) => !w || f.toLowerCase().includes(w));
    const days = dayOptions(w).map((d) => ({
      label: `@${d.word}`,
      detail: d.day === today() ? "Today's page" : `${dayTitle(d.day)}'s page`,
      apply: pick({ kind: "day", date: d.day }),
    }));
    const ns = w ? (await (await api()).findNotes(t.word.replace(/-/g, " "), 6)).filter((n) => n.folder !== "inbox" && n.id !== note()?.id) : [];
    const options: Completion[] = [
      ...days,
      ...fs.map((f) => ({ label: `@${f}`, detail: "collection", apply: pick({ kind: "folder", folder: f }) })),
      ...ns.map((n) => ({ label: `@${n.title}`, detail: folderName(n.folder), section: "Add to the end of", apply: pick({ kind: "note", id: n.id, title: n.title }) })),
    ];
    if (w && !folders.some((f) => f.toLowerCase() === w) && !days.length && !ns.length) {
      const make = pick({ kind: "folder", folder: t.word });
      const sure = armed === t.word;
      options.push({
        label: `@${t.word}`,
        detail: sure ? `Enter again: new collection “${t.word}”` : `new collection “${t.word}”?`,
        apply: (view, comp, a, b) => {
          if (armed === t.word) return make(view, comp, a, b);
          armed = t.word;
          say(`“${t.word}” is not a collection yet. Enter again to make it.`);
          setTimeout(() => startCompletion(view));
        },
      });
    }
    return options.length ? { from, options, filter: false } : null;
  }

  function readImplied() {
    clearTimeout(impliedTimer);
    impliedTimer = setTimeout(() => {
      if (!editor || earlier() !== null) return setImplied(null);
      const r = pickRoute(editor.text(), folders, [], (w) => dayWord(w));
      setImplied(!r ? null : r.route.kind === "day" ? { kind: "day", date: r.route.date } : r.route.kind === "folder" ? { kind: "folder", folder: r.route.folder } : null);
    }, 150);
  }

  function dropQuote() {
    if (!editor) return;
    const v = editor.view;
    const end = quoteEnd(v.state);
    if (end) v.dispatch({ changes: { from: 0, to: end, insert: "" } });
    v.focus();
  }

  async function routeFromText(): Promise<void> {
    if (target() || !editor || earlier() !== null) return;
    const text = editor.text();
    const words = tokens(text).map((t) => t.word);
    const s = await api();
    const titles = (await Promise.all(words.map((w) => s.findNotes(w.replace(/-/g, " "), 5)))).flat().filter((n) => n.folder !== "inbox");
    const r = pickRoute(text, folders, titles.map((n) => n.title), (w) => dayWord(w));
    if (!r) return;
    const v = editor.view;
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: strip(text, r.token) } });
    if (r.route.kind === "note") {
      const routeTitle = r.route.title;
      const n = titles.find((x) => x.title === routeTitle)!;
      setTarget({ kind: "note", id: n.id, title: n.title });
    } else setTarget(r.route.kind === "day" ? { kind: "day", date: r.route.date } : { kind: "folder", folder: r.route.folder });
  }

  async function nameCapture(id: number, title: string) {
    const s = await api();
    for (const t of [title, `${title} 2`, `${title} 3`, `${title} 4`]) {
      try {
        await s.renameNote(id, t);
        return;
      } catch {
        // taken
      }
    }
  }

  function dropEmptyTail() {
    const old = earlier();
    if (old === null || !editor) return;
    if (editor.text().slice(end()).trim() || editor.text() === old) return;
    const e = end();
    const doc = editor.view.state.doc;
    const keep = doc.sliceString(0, e) === old.slice(0, e);
    editor.view.dispatch({ changes: keep ? { from: e, to: doc.length, insert: old.slice(e) } : { from: 0, to: doc.length, insert: old } });
  }

  async function separate() {
    const old = earlier();
    if (old === null || !editor) return;
    const text = editor.text();
    const head = `${text.slice(0, end()).replace(/\s+$/, "")}\n`;
    const tail = text.slice(end()).replace(/^\s+/, "");
    editor.view.dispatch({ changes: { from: 0, to: editor.view.state.doc.length, insert: head } });
    await saver.flush();
    saver.load(null);
    setNote(null);
    setEarlier(null);
    setEarlierShown(false);
    editor.load(tail, tail.length);
    if (tail) saver.changed();
    say("Started a fresh capture.");
  }

  const goesToday = () => {
    const t = target() ?? implied();
    return t?.kind === "day" && (!t.date || t.date === today());
  };

  async function toggleToday() {
    if (earlier() !== null) await separate();
    if (target()?.kind === "day" && goesToday()) setTarget(null);
    else setTarget({ kind: "day", date: today() });
    editor?.view.focus();
  }

  async function readToday() {
    const n = await (await api()).dayNote(today()).catch(() => null);
    const lines = (n?.body ?? "").split("\n").map((l) => l.trim()).filter((l) => /[\p{L}\p{N}]/u.test(l) && l !== "_from capture_" && !l.startsWith("#"));
    setTodayLast(lines.length ? lines[lines.length - 1] : "");
  }
  createEffect(() => {
    if (goesToday()) void readToday();
  });

  function showEarlier(on: boolean) {
    setEarlierShown(on);
    editor?.view.dispatch({ effects: setFoldEffect.of(!on) });
    editor?.view.focus();
  }

  async function lastCapture(settings: Record<string, string>): Promise<Note | null> {
    const [id, at] = (settings[LAST] ?? "").split(":").map(Number);
    const keep = parsePrefs(settings).keepGoing * 60 * 1000;
    if (!id || !(Date.now() - at < keep)) return null;
    const n = await (await api()).peekNote(id).catch(() => null);
    return n && n.folder === "inbox" && n.body.trim() ? n : null;
  }

  async function bootCapture(settings: Record<string, string>, capCtx: CaptureContext | null) {
    if (capBooted || !capHost) return;
    capBooted = true;
    warmSnippets();
    editor = createEditor(capHost, () => (saver.changed(), readImplied()), { placeholder: `Write it down. Esc saves, @ files it, ${keyLabel("capToday")} for today.` });
    onDropQuote = dropQuote;
    editor.setExtra([
      earlierEnd,
      earlierDeco,
      earlierFold,
      quoteCard,
      pictureExtensions(() => "inbox"),
      cleanPaste(() => say("Pasted as Markdown. Ctrl Z for plain text.")),
      snippetAutoExpand,
      autocompletion({ override: [suggestRoute, snippetCompletions], activateOnTyping: true, icons: false, closeOnBlur: true }),
      completionTheme,
    ]);
    const s = await api();
    const [fs, usedFiled, last, recent] = await Promise.all([
      topFolders().catch(() => []),
      filedCounts(),
      lastCapture(settings),
      s.listNotes({ limit: 8 }).catch(() => [] as NoteSummary[]),
    ]);
    folders = fs;
    const pages = recent.filter((n) => n.folder !== "inbox" && !n.folder.startsWith("journal")).slice(0, 3);
    setQuickTargets(placeRows("", fs, pages, usedFiled, "").filter((r) => r.t.kind !== "day"));
    void Promise.all([1, 2, 3, 4, 5].map((n) => s.scratchPage(n).then((t) => !!t.trim(), () => false))).then(setFilled);
    if (last && !editor.text()) {
      const old = last.body.replace(/\s+$/, "");
      saver.load({ ...last, body: `${old}\n\n` });
      editor.view.dispatch({ effects: setEndEffect.of(old.length), selection: { anchor: old.length + 2 }, scrollIntoView: true });
      setEarlier(last.body);
    }
    const quote = capCtx ? quoteBlock(capCtx) : "";
    if (quote && (earlier() !== null || !editor.text())) {
      if (earlier() !== null) editor.insert(quote, false);
      else {
        editor.insert(quote, true);
        editor.select(quote.length, quote.length);
      }
    }
    if (mode() === "capture") editor.view.focus();
  }

  async function finishCapture() {
    if (closing) return;
    closing = true;
    setLeaving(true);
    const s = await api();
    await saveScratch();
    dropEmptyTail();
    await routeFromText().catch((e) => console.error(e));
    const text = editor?.text() ?? "";
    if (editor && !(await saver.flush())) {
      const path = await s.rescueText(text).catch(() => null);
      if (!path) {
        closing = false;
        setLeaving(false);
        return setMsg(`Not saved: ${saver.error() ?? "unknown error"}`);
      }
    }
    const n = note();
    let stays = false;
    try {
      if (n && !text.trim()) await s.trashNote(n.id);
      else if (n && target()) await fileCapture({ ...n, body: text }, target()!);
      else if (n) {
        stays = true;
        if (earlier() === null) await nameCapture(n.id, titleFrom(titleLine(text)));
      }
    } catch (e) {
      console.error(e);
    }
    await s.setUiSetting(LAST, stays && n ? `${n.id}:${Date.now()}` : "").catch(() => {});
    await s.closeCapture();
    rest();
  }

  async function closeActive() {
    if (mode() === "capture" || note() || scratchDirty) await finishCapture();
    else await closeCopy();
  }

  async function switchMode(next: Mode) {
    if (mode() === next) return;
    setMode(next);
    if (next === "capture") {
      if (!capBooted) {
        const s = await api();
        const settings = await s.uiSettings().catch(() => ({}) as Record<string, string>);
        await bootCapture(settings, ctx());
      }
      setTimeout(() => (page() ? scratchEd : editor)?.view.focus());
    } else {
      setTimeout(() => searchInput?.focus());
    }
  }

  // =========================================================================
  // UNIFIED KEYBOARD HANDLER
  // =========================================================================
  const onGlobalKey = (e: KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey;
    // Ctrl+Tab flips cleanly between Copy and Capture
    if (mod && e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      void switchMode(mode() === "copy" ? "capture" : "copy");
      return;
    }

    if (mode() === "capture") {
      if (destOpen() || keysOpen()) {
        const n = /^Digit[1-9]$/.test(e.code) && !mod && !e.altKey ? Number(e.code.slice(5)) : 0;
        if (e.key === "Escape" || n) {
          e.preventDefault();
          e.stopPropagation();
          if (n && destOpen()) pickDest(n - 1);
          else closeMenus();
          return;
        }
      }
      if (document.querySelector(".cm-tooltip-autocomplete")) return;
      if (mod && !e.altKey && !e.shiftKey && /^Digit[1-5]$/.test(e.code)) {
        e.preventDefault();
        e.stopPropagation();
        void openScratch(Number(e.code.slice(5)));
      } else if (page() && mod && e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        void scratchToCapture();
      } else if (matches(e, "capToday") && !page()) {
        e.preventDefault();
        e.stopPropagation();
        void toggleToday();
      } else if (mod && e.key === "Enter" && earlier() !== null) {
        e.preventDefault();
        e.stopPropagation();
        void separate();
      } else if (e.key === "Escape" || (mod && e.key === "Enter")) {
        e.preventDefault();
        e.stopPropagation();
        void finishCapture();
      }
      return;
    }

    // Copy mode keys. Enter or Space on a focused control (a version, the selection's ×, Back) presses it.
    const on = e.target as HTMLElement | null;
    if ((e.key === "Enter" || e.key === " ") && on?.tagName === "BUTTON" && !on.classList.contains("picker-row")) return;
    const r = run();
    if (r) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setRun(null);
        searchInput?.focus();
      } else if (e.key === "Enter" && r.phase === "ready") {
        e.preventDefault();
        e.stopPropagation();
        void executeRun();
      } else if (e.key === "Enter" && r.phase === "done") {
        e.preventDefault();
        e.stopPropagation();
        void useRunResult(true);
      } else if (mod && e.key.toLowerCase() === "c" && r.phase === "done" && !getSelection()?.toString()) {
        e.preventDefault();
        e.stopPropagation();
        void useRunResult(false);
      }
      return;
    }

    const inBlank = (e.target as HTMLElement | null)?.hasAttribute("data-inline-blank");
    if (mod && e.key.toLowerCase() === "j") {
      e.preventDefault();
      e.stopPropagation();
      void readyRun(sel());
    } else if (mod && e.key.toLowerCase() === "o") {
      e.preventDefault();
      e.stopPropagation();
      const cur = sel();
      if (cur) void api().then((s) => s.showNoteInMain(cur.id)).then(closeCopy);
    } else if (e.altKey && (e.key === "ArrowRight" || e.key === "ArrowLeft") && versions().length > 1) {
      e.preventDefault();
      e.stopPropagation();
      setVi((vi() + (e.key === "ArrowLeft" ? versions().length - 1 : 1)) % versions().length);
    } else if (!inBlank && (e.key === "ArrowDown" || (mod && e.key === "n"))) {
      e.preventDefault();
      stepRow(1);
    } else if (!inBlank && (e.key === "ArrowUp" || (mod && e.key === "p"))) {
      e.preventDefault();
      stepRow(-1);
    } else if (!inBlank && e.key === "Tab") {
      // Into the card's blanks when it has any; otherwise on to the next collection.
      e.preventDefault();
      e.stopPropagation();
      if (!e.shiftKey && shownBlanks().length && focusFirstBlank()) return;
      stepGroup(e.shiftKey);
    } else if (!inBlank && e.key === "Enter") {
      e.preventDefault();
      void doCopy(sel(), mod, e.shiftKey, true);
    } else if (!inBlank && e.key === "Escape") {
      e.preventDefault();
      if (q()) {
        setQ("");
        setI(0);
        setVi(0);
      } else {
        void closeActive();
      }
    }
  };

  // =========================================================================
  // LIFECYCLE
  // =========================================================================
  function parseOpenMode(raw: string): { mode: Mode; query: string } {
    if (raw === "capture") return { mode: "capture", query: "" };
    if (raw.startsWith("copy:")) return { mode: "copy", query: raw.slice(5) };
    return { mode: "copy", query: "" };
  }

  async function start(openMode: string) {
    const parsed = parseOpenMode(openMode);
    const m = parsed.mode;
    setMode(m);
    setQ(parsed.query);
    setI(0);
    setVi(0);
    setRun(null);
    setSelCleared(false);
    const s = await api();
    const settings = await s.uiSettings().catch(() => ({}) as Record<string, string>);
    applyPrefs(parsePrefs(settings));
    void refetch();
    void loadUsed().then(setUsed, () => {});
    // Read once per hotkey, for both tabs (src-tauri/src/main.rs, remember_context).
    const ctxPromise = s.captureContext().catch(() => null);
    await s.showWindow();
    if (m === "capture") {
      await bootCapture(settings, null);
      editor?.view.focus();
    } else if (parsed.query) {
      setTimeout(() => {
        if (!focusFirstBlank()) searchInput?.focus();
      }, 60);
    } else {
      searchInput?.focus();
    }
    void ctxPromise.then(async (merged) => {
      setCtx(merged);
      if (merged?.app) setHere(await s.copyCountsIn(merged.app).catch(() => ({})));
      if (merged && editor) {
        const quote = quoteBlock(merged);
        if (quote && (earlier() !== null || !editor.text())) {
          if (earlier() !== null) editor.insert(quote, false);
          else {
            editor.insert(quote, true);
            editor.select(quote.length, quote.length);
          }
        }
      }
    });
    await s.listen({ quit: () => void closeActive(), openNote: () => {}, focus: () => {}, changed: () => {} });
    await s.onQuickBarMode?.((next) => {
      const p = parseOpenMode(next);
      void switchMode(p.mode);
      if (p.query) {
        setQ(p.query);
        setI(0);
        setVi(0);
      }
    });
    if ("__TAURI_INTERNALS__" in window) {
      const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
      await getCurrentWebviewWindow().onCloseRequested((e) => {
        e.preventDefault();
        void closeActive();
      });
    }
  }

  onMount(async () => {
    window.addEventListener("keydown", onGlobalKey, true);
    void loadFaces();
    await whenOpened(start);
  });
  onCleanup(() => {
    window.removeEventListener("keydown", onGlobalKey, true);
    editor?.destroy();
    scratchEd?.destroy();
  });

  const renderHighlighted = (text: string) => (
    <For each={highlightParts(text, q())}>{(seg) => (seg.hit ? <mark class="read-mark">{seg.text}</mark> : seg.text)}</For>
  );
  const selectionSnippet = () => {
    const t = selectionText().replace(/\s+/g, " ");
    return t.length > 24 ? `${t.slice(0, 24)}…` : t;
  };
  const activeDestLabel = () => targetLabel(target() ?? implied());
  const isDestOn = (t: Target | null) => {
    const cur = target() ?? implied();
    if (!t) return !cur;
    if (!cur || cur.kind !== t.kind) return false;
    if (t.kind === "day") return (t.date ?? today()) === (cur.kind === "day" ? (cur.date ?? today()) : "");
    if (t.kind === "folder") return cur.kind === "folder" && cur.folder === t.folder;
    return cur.kind === "note" && cur.id === t.id;
  };
  const saveLabel = () => (note() || save() !== "saved" ? { saved: "Saved", dirty: "Editing", saving: "Saving…", error: "Not saved" }[save()] : "");

  // Where a capture goes: one pill in the top bar, opening a short numbered list. @word in the text still files it.
  const [destOpen, setDestOpen] = createSignal(false);
  const [keysOpen, setKeysOpen] = createSignal(false);
  const [destLeft, setDestLeft] = createSignal(0);
  const dests = (): { label: string; t: Target | null }[] => {
    const rows: { label: string; t: Target | null }[] = [
      { label: "Inbox", t: null },
      { label: "Today", t: { kind: "day", date: today() } },
      ...quickTargets()
        .filter((r) => !toCopy(r.folder, faces()))
        .slice(0, 5)
        .map((r) => ({ label: r.label, t: r.t as Target })),
    ];
    const cur = target() ?? implied();
    if (cur && !rows.some((r) => isDestOn(r.t))) rows.push({ label: activeDestLabel(), t: cur });
    return rows;
  };
  const destLabel = () => dests().find((r) => isDestOn(r.t))?.label ?? activeDestLabel();
  function closeMenus() {
    setDestOpen(false);
    setKeysOpen(false);
    editor?.view.focus();
  }
  function pickDest(k: number) {
    const r = dests()[k];
    if (!r) return;
    setDestOpen(false);
    if (r.t?.kind === "day" && (!r.t.date || r.t.date === today())) {
      if (!goesToday()) void toggleToday();
      else editor?.view.focus();
    } else {
      setTarget(r.t);
      editor?.view.focus();
    }
  }
  const captureKeys = (): [string, string][] => [
    ["Esc", "save and hide"],
    ["@", "file it while typing, @today for today"],
    [keyLabel("capToday"), "Inbox or today"],
    ["Ctrl 1–5", "scratch pages, never filed"],
    ["Ctrl Enter", earlier() !== null ? "start a fresh capture" : page() ? "move the scratch page into the capture" : "save and hide"],
    ["Ctrl Tab", "Copy"],
  ];
  const hints = () =>
    (
      [
        ["Enter", "copy"],
        ctx()?.app && ["Ctrl Enter", `paste into ${ctx()!.app}`],
        shownBlanks().length > 0 && ["Tab", "next blank"],
        !!selectionText() && !isCodeSel() && ["Ctrl J", "run on selection"],
      ].filter(Boolean) as [string, string][]
    ).slice(0, 3);

  return (
    <div class="quickbar" classList={{ leaving: leaving() }} data-tauri-drag-region>
      <header class="qb-top" data-tauri-drag-region>
        <div class="qb-tabs" role="tablist" aria-label="Quick Bar">
          <button type="button" role="tab" class="qb-tab" aria-selected={mode() === "copy"} classList={{ on: mode() === "copy" }} onClick={() => void switchMode("copy")} title="Ctrl Tab">
            Copy
          </button>
          <button type="button" role="tab" class="qb-tab" aria-selected={mode() === "capture"} classList={{ on: mode() === "capture" }} onClick={() => void switchMode("capture")} title="Ctrl Tab">
            Capture
          </button>
        </div>
        <Show when={mode() === "copy"}>
          <span class="grow" data-tauri-drag-region />
        </Show>
        <Show when={mode() === "copy" && selectionText()}>
          <span class="qb-from" title={`Fills {{selection}}`}>
            from {ctx()?.app || "the app in front"}: <span class="qb-from-text">“{selectionSnippet()}”</span>
            <button type="button" class="chip-x" aria-label="Leave the selection out" onClick={() => (setSelCleared(true), searchInput?.focus())}>
              ×
            </button>
          </span>
        </Show>
        <Show when={mode() === "capture"}>
          <span class="qb-dot-sep" aria-hidden="true">·</span>
          <Show when={page() === 0} fallback={<span class="qb-from">Scratch page {page()}, never filed</span>}>
            <button
              type="button"
              class="qb-dest"
              aria-haspopup="menu"
              aria-expanded={destOpen()}
              onClick={(e) => (setKeysOpen(false), setDestLeft(e.currentTarget.offsetLeft), setDestOpen(!destOpen()))}
              title="Where this capture goes"
            >
              {destLabel()} <span class="qb-caret">⌄</span>
            </button>
          </Show>
          <span class="grow" data-tauri-drag-region />
          <span class="cap-dots" role="group" aria-label="Scratch pages">
            <For each={[1, 2, 3, 4, 5]}>
              {(n) => (
                <button
                  type="button"
                  class={`cap-dot hue-${PAGE_HUES[n - 1]}`}
                  classList={{ filled: filled()[n - 1], on: page() === n }}
                  onClick={() => void openScratch(n)}
                  title={`Scratch page ${n} · Ctrl ${n}`}
                  aria-label={`Scratch page ${n}`}
                />
              )}
            </For>
          </span>
          <Show when={msg()} fallback={<span class={`cap-saved ${save()}`} role="status">{saveLabel()}</span>}>
            <span class="bad cap-msg">{msg()}</span>
          </Show>
          <button type="button" class="qb-help" aria-expanded={keysOpen()} onClick={() => (setDestOpen(false), setKeysOpen(!keysOpen()))} title="Keys">
            ?
          </button>
        </Show>
      </header>
      <Show when={mode() === "capture" && (destOpen() || keysOpen())}>
        <div class="qb-menu-scrim" onMouseDown={closeMenus} />
      </Show>
      <Show when={mode() === "capture" && destOpen()}>
        <div class="qb-menu qb-dest-menu" role="menu" style={{ left: `${destLeft()}px` }}>
          <For each={dests()}>
            {(r, k) => (
              <button type="button" role="menuitem" class="qb-menu-row" classList={{ on: isDestOn(r.t) }} onClick={() => pickDest(k())}>
                <span class="qb-menu-n">{k() + 1}</span>
                {r.label}
              </button>
            )}
          </For>
          <span class="qb-menu-foot">@word in the text files it anywhere</span>
        </div>
      </Show>
      <Show when={mode() === "capture" && keysOpen()}>
        <div class="qb-menu qb-keys-menu">
          <For each={captureKeys()}>
            {([k, what]) => (
              <span class="qb-keys-row">
                <Kbd keys={k} />
                <span>{what}</span>
              </span>
            )}
          </For>
        </div>
      </Show>

      {/* COPY */}
      <Show when={mode() === "copy"}>
        <input
          ref={searchInput}
          class="qb-search"
          placeholder="Find something to copy…"
          value={q()}
          onInput={(e) => (setQ(e.currentTarget.value), setI(0), setVi(0), setRun(null))}
        />
        <div class="picker-body">
          <div class="palette-list" ref={listEl}>
            <For each={rows()}>
              {(n, k) => {
                const text = () => bodies()?.get(n.id) ?? n.preview;
                const vs = () => (!hasVersions(n.folder, faces()) ? [] : lastFirst(versionsOf(text()), last()?.[n.path]));
                const bCount = () => blankNames(vs().length > 1 ? vs()[0].text : text()).length;
                const first = () => k() === 0 || topOf(rows()[k() - 1].folder) !== topOf(n.folder);
                const second = () => {
                  const u = used()[n.path];
                  if (u) return `${u[0]} · ${ago(u[1])}`;
                  const sub = subOf(n.folder, topOf(n.folder));
                  return [sub, vs().length > 1 ? `${vs().length} versions` : ""].filter(Boolean).join(" · ");
                };
                return (
                  <>
                    <Show when={first()}>
                      <div class="picker-section">{folderName(topOf(n.folder))}</div>
                    </Show>
                    <button
                      type="button"
                      class={`palette-row picker-row ${hueClass(n.folder)}`}
                      classList={{ on: k() === i() }}
                      onClick={() => {
                        setI(k());
                        setVi(0);
                        setRun(null);
                        // A click picks; it never copies. With blanks, straight into the first one.
                        if (bCount()) setTimeout(focusFirstBlank);
                        else searchInput?.focus();
                      }}
                      onDblClick={() => void doCopy(n, false)}
                    >
                      <span class="row-two">
                        <span class="row-label">{renderHighlighted(n.title)}</span>
                        <Show when={second()}>
                          <span class="row-used">{second()}</span>
                        </Show>
                      </span>
                      <Show
                        when={here()[n.path]}
                        fallback={
                          <Show when={bCount()}>
                            <span class="row-sub picker-blanks">
                              {bCount()} {bCount() === 1 ? "blank" : "blanks"}
                            </span>
                          </Show>
                        }
                      >
                        <span class="row-here">{here()[n.path]}× here</span>
                      </Show>
                    </button>
                  </>
                );
              }}
            </For>
            <Show when={data() && !rows().length}>
              <p class="muted pad">{q() ? "Nothing to copy matches." : "Nothing to copy yet. Mark a collection “to copy” in Petrel."}</p>
            </Show>
          </div>

          <div class="picker-peek" ref={peekEl}>
            <Show
              when={!run()}
              fallback={
                <div class="qb-run">
                  <div class="run-head">
                    <span class="row-label">{run()!.item.title}</span>
                    <span class="muted small">on the selection{ctx()?.app ? ` in ${ctx()!.app}` : ""}</span>
                  </div>
                  <Show when={run()!.phase === "ready"}>
                    <p class="run-text run-prompt">{run()!.prompt}</p>
                    <p class="run-text run-sel">{selectionText().slice(0, 800)}</p>
                    <div class="row end">
                      <button type="button" class="btn small" onClick={() => (setRun(null), searchInput?.focus())}>
                        Back
                      </button>
                      <button type="button" class="btn small primary" onClick={() => void executeRun()}>
                        Send to Claude
                      </button>
                    </div>
                  </Show>
                  <Show when={run()!.phase !== "ready"}>
                    <p class="run-text run-out" classList={{ bad: run()!.phase === "error", live: run()!.phase === "running" }}>
                      {run()!.out || "Claude is working…"}
                    </p>
                    <Show when={run()!.phase === "done"}>
                      <div class="row end">
                        <button type="button" class="btn small" onClick={() => void useRunResult(false)}>
                          Copy
                        </button>
                        <button type="button" class="btn small primary" onClick={() => void useRunResult(true)}>
                          Paste over the selection
                        </button>
                      </div>
                    </Show>
                  </Show>
                </div>
              }
            >
              <Show when={sel()}>
                {(n) => {
                  const code = () => isCodeSel();
                  const cp = () => codePreview(shown());
                  return (
                    <div class={`qb-peek-inner ${hueClass(n().folder)}`}>
                      <div class="qb-peek-head">
                        <h2 class="picker-peek-title">{n().title}</h2>
                        <Show when={versions().length > 1}>
                          <div class="qb-versions" role="tablist" aria-label="Versions">
                            <For each={versions()}>
                              {(v, idx) => (
                                <button
                                  type="button"
                                  role="tab"
                                  class="qb-ver"
                                  aria-selected={idx() === vi() % versions().length}
                                  classList={{ on: idx() === vi() % versions().length }}
                                  onClick={() => (setVi(idx()), searchInput?.focus())}
                                >
                                  {v.name}
                                </button>
                              )}
                            </For>
                          </div>
                          <span class="qb-ver-hint">Alt ← →</span>
                        </Show>
                      </div>
                      <div class="picker-peek-body">
                        <Show when={code() && cp().lang}>
                          <div class="picker-peek-lang">{cp().lang}</div>
                        </Show>
                        <InlineTemplate
                          text={code() ? cp().text : shown()}
                          state={blankState}
                          code={code()}
                          renderText={renderHighlighted}
                          onSubmit={(paste, shift) => void doCopy(n(), paste, shift, true)}
                          onEscape={() => searchInput?.focus()}
                        />
                      </div>
                    </div>
                  );
                }}
              </Show>
            </Show>
          </div>
        </div>
        <footer class="picker-foot">
          <KeyHints hints={hints()} />
          <span class="grow" />
          <Show when={sel()}>
            <button type="button" class="btn small primary qb-copy" onClick={() => void doCopy(sel(), false)}>
              Copy
            </button>
          </Show>
          <KeyHints hints={[["Esc", q() ? "clear" : "close"]]} />
        </footer>
      </Show>

      {/* CAPTURE MODE BODY (kept mounted once booted so typing survives switching modes) */}
      <div class="qb-capture" classList={{ away: mode() !== "capture" }}>
        <Show
          when={earlier() !== null}
          fallback={
            <Show when={goesToday() && todayLast() !== null}>
              <div class="cap-top" data-tauri-drag-region>
                <Mark folder="journal" size={12} />
                <span>{todayLast() ? "Today, after" : "Today's page, first entry"}</span>
                <Show when={todayLast()}><span class="cap-top-text">{todayLast()}</span></Show>
              </div>
            </Show>
          }
        >
          <div class="cap-top" data-tauri-drag-region>
            <span>Adding after</span>
            <button type="button" class="cap-top-text" onClick={() => showEarlier(!earlierShown())}>
              {lastLine(earlier() ?? "")}
            </button>
            <span class="grow" />
            <Kbd keys={keyLabel("capNew")} /> <span>fresh</span>
          </div>
        </Show>

        <div class="capture-text-host" ref={capHost} classList={{ away: page() > 0 }} />
        <div class={`capture-text-host scratch-host hue-${PAGE_HUES[page() - 1] ?? "slate"}`} ref={scratchHost} classList={{ away: page() === 0 }} />

      </div>

      <ToastView />
    </div>
  );
}
