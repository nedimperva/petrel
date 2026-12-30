// The Quick Bar (`petrel --capture` or `petrel --picker`): one frameless window with two tabs.
//
// - Copy: only the things to copy (prompts, snippets, any collection marked to copy), grouped under their
//   collection. A click picks a row; Enter, a double click or the button pastes it into the app you came from, and
//   Ctrl Enter only copies (Enter too, when that app is not known). `{{blanks}}` are filled in place on the right,
//   Alt ←/→ switches versions, Ctrl J runs a prompt on the selection, Ctrl O opens the card in Petrel. Pages are not
//   here: they are notes, found with Ctrl K.
// - Capture: write at once, with the selection as a quote above, `@` routing, the place in the bar, and five
//   scratch pages on Ctrl 1–5.
// - Tabs, the search and the place share one bar.
// - Ctrl Tab, or a click on the tab, switches in place; what was typed in Capture stays.

import { autocompletion, startCompletion, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { EditorState, RangeSetBuilder, StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { createEffect, createMemo, createResource, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { aiLive, api, errText, type CaptureContext, type Note, type NoteSummary } from "./api";
import { fill } from "./blanks";
import { createBlanks, keepVersion, lastVersions } from "./collection/blankState";
import InlineTemplate from "./collection/InlineTemplate";
import { copyFilled } from "./collection/copyItem";
import { loadUsed, type Used } from "./collection/lastUsed";
import { copyBody, snippetsOf, writtenTrigger, type Snippet } from "./collection/snippetText";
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
import { dayOptions, dayShort, dayWord, dayWords, listName, today } from "./journal/days";
import { keyLabel, matches } from "./keys";
import { kindOf, toCopy, topOf } from "./library/faces";
import Mark, { faces, loadFaces } from "./library/Mark";
import { blankNames, codePreview, highlightParts, looksLikeCode, subOf } from "./library/preview";
import { completionTheme, smallMenu } from "./notes/links";
import { createNoteSaver, type SaveState } from "./notes/saver";
import { fold } from "./palette/match";
import { applyPrefs, parsePrefs } from "./settings/prefs";
import { Act, agoShort, folderName, say, ToastView } from "./ui";
import { rest, whenOpened } from "./warm";

type Mode = "copy" | "capture";

const LAST = "ui.capture.last";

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
const sourceLine = Decoration.line({ class: "cap-quote-line cap-quote-source" });
const gapLine = Decoration.line({ class: "cap-quote-line cap-quote-gap" });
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
/** The selection at the top reads as a quote with its source under it: the Markdown marks (`>`, the dash, the link's
 * address) are hidden, not removed, and an × drops it. */
const quoteCard = EditorView.decorations.compute(["doc"], (s) => {
  const b = new RangeSetBuilder<Decoration>();
  let last = 0;
  while (last < s.doc.lines && s.doc.line(last + 1).text.startsWith(">")) last++;
  for (let n = 1; n <= last; n++) {
    const line = s.doc.line(n);
    const source = n === last && n > 1 ? /^>\s*— /.exec(line.text) : null;
    const mark = line.from + (source ? source[0].length : line.text.startsWith("> ") ? 2 : 1);
    b.add(line.from, line.from, source ? sourceLine : line.text.trim() === ">" ? gapLine : quoteLine);
    if (n === 1) b.add(line.from, line.from, dropX);
    b.add(line.from, mark, hidden);
    const link = source && /\[([^\]]*)\]\(<[^>]*>\)/.exec(line.text);
    if (link) {
      const at = line.from + link.index;
      b.add(at, at + 1, hidden);
      b.add(at + 1 + link[1].length, at + link[0].length, hidden);
    }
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
  /** Set once the app in front is known, or known to be unknown. */
  let ctxKnown: Promise<unknown> = Promise.resolve();
  const [ctxRead, setCtxRead] = createSignal(false);
  /** Where Enter pastes. Until the app is read the button says only "Paste". */
  const pastes = () => !ctxRead() || !!ctx()?.app;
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

  /** Nothing to copy has the words typed. They are not lost: they go on to the notes, or become a capture. */
  const none = () => !!q().trim() && !!data() && !rows().length && !inText.loading;
  const [noneAt, setNoneAt] = createSignal(0);
  createEffect(on(q, () => setNoneAt(0), { defer: true }));
  async function lookInNotes() {
    const text = q().trim().replace(/^;/, "");
    await (await api()).findInMain(text);
    await closeCopy();
  }
  async function keepAsCapture() {
    const text = q().trim();
    setQ("");
    await switchMode("capture");
    editor?.insert(text, false);
    editor?.view.focus();
  }
  const nowhere = [
    { label: "Look for it in your notes", run: lookInNotes },
    { label: "Keep it as a capture", run: keepAsCapture },
  ];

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
    return !!n && kindOf(n.folder) === "code" && looksLikeCode(shown());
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

  let copying = false;
  /** Pastes what was just copied. When the keys are not taken the bar comes back and says so: it is copied. */
  async function pasteOut(shift: boolean) {
    closing = true;
    const s = await api();
    try {
      await s.pasteIntoFront(shift);
      rest();
    } catch (e) {
      closing = false;
      await s.showWindow();
      say(errText(e), { error: true });
    }
  }

  async function doCopy(n: NoteSummary | undefined, paste: boolean, shift = false, byKey = false) {
    if (!n || closing || copying) return;
    // A second Enter while the first is still on its way would paste twice.
    copying = true;
    try {
      await copyOut(n, paste, shift, byKey);
    } finally {
      copying = false;
    }
  }

  async function copyOut(n: NoteSummary, paste: boolean, shift: boolean, byKey: boolean) {
    if (paste) await ctxKnown;
    const out = shownBlanks().length ? blankState.out() : shown();
    if (shownBlanks().length) void blankState.keep();
    if (version()) void keepVersion(n.path, version()!.name);
    if (!(await copyFilled(n, out, ctx()?.app ?? null))) return;
    // Shift asks for the paste by name, so it goes ahead even when the app in front has no name to show.
    if (paste && (ctx()?.app || shift)) return pasteOut(shift);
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
    if (paste && ctx()?.app) return pasteOut(false);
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
        autocompletion({ override: [snippetCompletions], ...smallMenu }),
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
      label: dayWords(d.word, d.day),
      detail: dayShort(d.day),
      apply: pick({ kind: "day", date: d.day }),
    }));
    const ns = w ? (await (await api()).findNotes(t.word.replace(/-/g, " "), 6)).filter((n) => n.folder !== "inbox" && n.id !== note()?.id) : [];
    const options: Completion[] = [
      ...days,
      ...fs.map((f) => ({ label: f, apply: pick({ kind: "folder", folder: f }) })),
      ...ns.map((n) => ({ label: listName(n), detail: folderName(n.folder), section: "Add to the end of", apply: pick({ kind: "note", id: n.id, title: n.title }) })),
    ];
    if (w && !folders.some((f) => f.toLowerCase() === w) && !days.length && !ns.length) {
      const make = pick({ kind: "folder", folder: t.word });
      const sure = armed === t.word;
      options.push({
        label: `New collection “${t.word}”`,
        detail: sure ? "Enter again" : "",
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
    if (old === null || !editor) return false;
    const text = editor.text();
    const head = `${text.slice(0, end()).replace(/\s+$/, "")}\n`;
    const tail = text.slice(end()).replace(/^\s+/, "");
    // Typing during the split would be thrown away when the tail is loaded.
    editor.setReadOnly(true);
    try {
      editor.view.dispatch({ changes: { from: 0, to: editor.view.state.doc.length, insert: head } });
      if (!(await saver.flush())) {
        // Keep both parts together if saving the first part failed.
        editor.view.dispatch({ changes: { from: 0, to: editor.view.state.doc.length, insert: text } });
        setMsg(`Not saved: ${saver.error() ?? "try again"}`);
        return false;
      }
      saver.load(null);
      setNote(null);
      setEarlier(null);
      setEarlierShown(false);
      editor.load(tail, tail.length);
      if (tail) saver.changed();
      say("Started a fresh capture.");
      return true;
    } finally {
      editor.setReadOnly(false);
    }
  }

  const goesToday = () => {
    const t = target() ?? implied();
    return t?.kind === "day" && (!t.date || t.date === today());
  };

  async function toggleToday() {
    if (earlier() !== null && !(await separate())) return;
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
      autocompletion({ override: [suggestRoute, snippetCompletions], activateOnTyping: true, ...smallMenu, closeOnBlur: true }),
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
      if (destOpen()) {
        const n = /^Digit[1-9]$/.test(e.code) && !mod && !e.altKey ? Number(e.code.slice(5)) : 0;
        if (e.key === "Escape" || n) {
          e.preventDefault();
          e.stopPropagation();
          if (n) pickDest(n - 1);
          else closeDest();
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
    if (none() && ["ArrowDown", "ArrowUp", "Tab", "Enter"].includes(e.key)) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Enter") void nowhere[noneAt()].run();
      else setNoneAt(1 - noneAt());
      return;
    }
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
      void doCopy(sel(), !mod, e.shiftKey, true);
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
    ctxKnown = ctxPromise.then((merged) => (setCtx(merged), setCtxRead(true)));
    void ctxPromise.then(async (merged) => {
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
  function closeDest() {
    setDestOpen(false);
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
        <span class="qb-bar" aria-hidden="true" />
        <Show when={mode() === "copy"}>
          <input
            ref={searchInput}
            class="qb-search"
            aria-label="Find something to copy"
            placeholder="Find something to copy"
            value={q()}
            onInput={(e) => (setQ(e.currentTarget.value), setI(0), setVi(0), setRun(null))}
          />
        </Show>
        <Show when={mode() === "capture"}>
          <Show when={page() === 0} fallback={<span class="qb-from">Scratch page {page()}, never filed</span>}>
            <button
              type="button"
              class="qb-dest"
              aria-haspopup="menu"
              aria-expanded={destOpen()}
              onClick={(e) => (setDestLeft(e.currentTarget.offsetLeft - 18), setDestOpen(!destOpen()))}
              title="Where this capture goes"
            >
              to {destLabel()}
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>
          </Show>
          <span class="grow" data-tauri-drag-region />
          <span class="cap-dots" role="group" aria-label="Scratch pages">
            <For each={[1, 2, 3, 4, 5]}>
              {(n) => (
                <button
                  type="button"
                  class="cap-dot"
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
        </Show>
      </header>
      <Show when={mode() === "capture" && destOpen()}>
        <div class="qb-menu-scrim" onMouseDown={closeDest} />
      </Show>
      <Show when={mode() === "capture" && destOpen()}>
        <div class="menu mini qb-dest-menu" role="menu" style={{ left: `${destLeft()}px` }}>
          <For each={dests()}>
            {(r, k) => (
              <button type="button" role="menuitem" class="mini-row" classList={{ on: isDestOn(r.t) }} onClick={() => pickDest(k())}>
                <span class="mini-name">{r.label}</span>
                <span class="mini-side">{k() + 1}</span>
              </button>
            )}
          </For>
          <p class="mini-none">Or write @ and a name in the text.</p>
        </div>
      </Show>
      {/* COPY */}
      <Show when={mode() === "copy"}>
        <div class="picker-body" classList={{ nowhere: none() }}>
          <div class="palette-list" ref={listEl}>
            <For each={rows()}>
              {(n, k) => {
                const text = () => bodies()?.get(n.id) ?? n.preview;
                const vs = () => (!hasVersions(n.folder, faces()) ? [] : lastFirst(versionsOf(text()), last()?.[n.path]));
                const hasBlanks = () => blankNames(vs().length > 1 ? vs()[0].text : text()).length > 0;
                const first = () => k() === 0 || topOf(rows()[k() - 1].folder) !== topOf(n.folder);
                const trigger = () => writtenTrigger(triggerMap()?.get(n.id) ?? []);
                /** One small word on the right: its trigger, else how often it was used in this app or where it was used last. */
                const side = () => {
                  if (trigger()) return `;${trigger()}`;
                  const h = here()[n.path];
                  if (h) return `${h}× here`;
                  const u = used()[n.path];
                  if (u) return `${u[0]}, ${agoShort(u[1])}`;
                  return vs().length > 1 ? `${vs().length} versions` : subOf(n.folder, topOf(n.folder));
                };
                return (
                  <>
                    <Show when={first()}>
                      <div class="picker-section">{folderName(topOf(n.folder))}</div>
                    </Show>
                    <button
                      type="button"
                      class="palette-row picker-row"
                      classList={{ on: k() === i() }}
                      onClick={() => {
                        setI(k());
                        setVi(0);
                        setRun(null);
                        // A click picks; it never copies. With blanks, straight into the first one.
                        if (hasBlanks()) setTimeout(focusFirstBlank);
                        else searchInput?.focus();
                      }}
                      onDblClick={() => void doCopy(n, true)}
                    >
                      <span class="row-label row-title">{renderHighlighted(n.title)}</span>
                      <Show when={side()}>
                        <span class="row-sub" classList={{ trigger: !!trigger() }}>{side()}</span>
                      </Show>
                    </button>
                  </>
                );
              }}
            </For>
            <Show when={data() && !rows().length && !q().trim()}>
              <p class="muted pad">Nothing to copy yet. Mark a collection “to copy” in Petrel.</p>
            </Show>
            <Show when={none()}>
              <div class="picker-section">Nothing to copy with “{q().trim()}”</div>
              <For each={nowhere}>
                {(x, k) => (
                  <button type="button" class="nowhere-row" classList={{ on: noneAt() === k() }} onClick={() => void x.run()}>
                    <span>{x.label}</span>
                    <Show when={noneAt() === k()}>
                      <span class="nowhere-key">↵</span>
                    </Show>
                  </button>
                )}
              </For>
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
                    <div class="qb-peek-inner">
                      {/* Its name is on the row beside it; here only what the row cannot say. */}
                      <Show when={versions().length > 1}>
                        <div class="qb-versions" role="tablist" aria-label="Versions" title="Alt ← →">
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
                      </Show>
                      <div class="picker-peek-body">
                        <Show when={code() && cp().lang}>
                          <div class="picker-peek-lang">{cp().lang}</div>
                        </Show>
                        <InlineTemplate
                          text={code() ? cp().text : shown()}
                          state={blankState}
                          code={code()}
                          renderText={renderHighlighted}
                          onSubmit={(ctrl, shift) => void doCopy(n(), !ctrl, shift, true)}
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
        <footer class="picker-foot" classList={{ away: none() }}>
          <Show when={selectionText() && !run()}>
            {/* The words selected in the app: they fill {{selection}}, and a prompt can run on them. */}
            <span class="qb-from">
              <Show when={!isCodeSel()} fallback={<span class="qb-from-text">With “{selectionSnippet()}”</span>}>
                <button type="button" class="act qb-from-text" title="Ctrl J" onClick={() => void readyRun(sel())}>
                  Run on “{selectionSnippet()}”
                </button>
              </Show>
              <button type="button" class="chip-x" aria-label="Leave the selection out" title="Leave the selection out" onClick={() => (setSelCleared(true), searchInput?.focus())}>
                ×
              </button>
            </span>
          </Show>
          <span class="grow" />
          <Show when={sel() && !run()}>
            <Show when={pastes()}>
              <button type="button" class="act" onClick={() => void doCopy(sel(), false)}>
                <span class="act-key">Ctrl ↵</span> <span class="act-name">Only copy</span>
              </button>
            </Show>
            <button type="button" class="btn primary main-act" onClick={() => void doCopy(sel(), true)}>
              {!pastes() ? "Copy" : ctx()?.app ? `Paste into ${ctx()!.app}` : "Paste"} <span class="main-key">↵</span>
            </button>
          </Show>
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
            <Act key={keyLabel("capNew").replace("Enter", "↵")} name="New capture" onClick={() => void separate()} />
          </div>
        </Show>

        <div class="capture-text-host" ref={capHost} classList={{ away: page() > 0 }} />
        <div class="capture-text-host scratch-host" ref={scratchHost} classList={{ away: page() === 0 }} />

      </div>

      <ToastView />
    </div>
  );
}
