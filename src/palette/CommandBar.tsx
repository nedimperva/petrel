// Ctrl K: search or ask. It opens on the last notes. Typing finds notes and commands together, the names that start
// with what you typed first; notes that only have the words in their text come under a heading of their own, and a new
// note or a question to Claude is always last (a question typed as one is first). The right side shows what Enter
// would open: the note, a prompt with its blanks, or what a command does. Ctrl Enter copies a thing to copy without
// opening it. Ctrl P opens the same bar on notes only. A few words narrow the notes found: `in:travel`, `is:pinned`,
// `when:today`, `when:week`, `has:link`, `has:picture`, `has:task` (palette/filters.ts). An answer keeps the panel's
// shape: the notes it used are rows, Tab asks again in the same field, Ctrl Enter keeps the exchange as a note.

import { previewLines, type PreviewLine } from "../notes/plain";
import { withoutCopies } from "../notes/conflict";
import { dayShort, dayOf, dayTitle, isDayNote, JOURNAL, listName } from "../journal/days";
import { createEffect, createMemo, createResource, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { aiLive, api, errText, type AiAnswer, type AiSource, type Conflict, type Note, type NoteSummary } from "../api";
import { answerHtml, firstWords } from "../copy";
import { parts } from "../blanks";
import { createBlanks, keepVersion, lastVersions } from "../collection/BlankFields";
import { copyFilled } from "../collection/copyItem";
import { copyBody } from "../collection/snippetText";
import { hasVersions, lastFirst, versionsOf } from "../collection/versions";
import { toCopy, kindOf } from "../library/faces";
import { faces } from "../library/Mark";
import { codePreview, looksLikeCode } from "../library/preview";
import { withoutChords } from "../note/songs";
import { Act, ago, folderName, say } from "../ui";
import { acceptOffer, inFolder, keep, noFilters, parseFilters } from "./filters";
import { sortFound } from "./match";
import { jumpTo } from "../note/jump";
import { costLine, usageLine } from "../ai/usage";

export interface Command {
  id: string;
  label: string;
  /** What it does, in a sentence: shown beside the list when the command is picked. */
  says: string;
  /** Other words that find it. */
  also?: string;
  keys?: string;
  /** Hidden unless the condition holds (a note is open, say). */
  when?: () => boolean;
  run(): void;
}

const escapeRe = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

type Row = { kind: "ask" } | { kind: "note"; n: NoteSummary } | { kind: "command"; c: Command } | { kind: "new"; title: string; folder: string };
/** A row, and what stands above it: a heading, or a thin line. */
type Line = { r: Row; head?: string; rule?: boolean };

/** Words that read as a question: they end in `?` or start like one. */
const asks = (t: string) => /\?\s*$/.test(t) || /^(what|how|why|when|where|who|which|do|did|does|is|are|can|should|summari[sz]e|list|find)\b/i.test(t.trim());

/** An answer still being written, without the `Sources:` line it ends with. */
const unsourced = (t: string) => t.replace(/\n\s*\**Sources:[\s\S]*$/, "");

/** A capture is named by its words, any other note as lists name it. */
const nameOf = (n: { folder: string; title: string; preview: string }) => (n.folder === "inbox" ? n.preview.split("\n").find((l) => l.trim())?.trim() || n.title : listName(n));

export default function CommandBar(p: {
  commands: Command[];
  notesOnly?: boolean;
  placeholder?: string;
  /** The notes written on last, newest first: the list before anything is typed. */
  recent?: number[];
  /** Ctrl Enter copies the thing to copy that is picked. */
  copies?: boolean;
  aiReady: boolean;
  /** Questions about this note alone ("Ask about this note" in Ctrl J): no search, only the Ask row. */
  about?: { id: number; title: string };
  /** A question to ask at once, when the bar opens. */
  ask?: string;
  /** Words already typed, from the Quick Bar. */
  start?: string;
  /** `fresh`: a note just made, to write in. */
  onOpen(id: number, fresh?: boolean): void;
  onAiSetup(): void;
  /** Settle a note changed in two places, from its "to settle" mark. */
  onSettle?(c: Conflict): void;
  onClose(): void;
}) {
  let input!: HTMLInputElement;
  // Focused at once, so the first letters typed after Ctrl K are not lost.
  onMount(() => {
    input.focus();
    if (p.ask?.trim()) void ask();
  });
  const [q, setQ] = createSignal(p.ask ?? p.start ?? "");
  /** Every note the filters let through, not only the ones listed: what a question with filters reads. */
  const [within, setWithin] = createSignal<number[]>([]);
  const [i, setI] = createSignal(0);
  const [answer, setAnswer] = createSignal<AiAnswer | "loading" | null>(null);
  /** The answer as it is written. */
  const [partial, setPartial] = createSignal("");
  /** The answer being written now; closing the bar stops it. */
  let running: string | null = null;
  onCleanup(() => {
    if (running) void api().then((a) => a.aiCancel(running!));
  });
  const [asked, setAsked] = createSignal("");
  /** Which of the answer's notes Enter opens. */
  const [source, setSource] = createSignal(0);
  let answerEl: HTMLDivElement | undefined;
  let listEl: HTMLDivElement | undefined;
  /** The questions answered before the latest one, in this exchange. */
  const [thread, setThread] = createSignal<{ question: string; answer: AiAnswer }[]>([]);
  const [following, setFollowing] = createSignal(false);
  const [more, setMore] = createSignal("");
  const [moreLoading, setMoreLoading] = createSignal(false);
  const filters = () => parseFilters(q());
  /** The notes found by their name or folder, the rest by their text. */
  const [byName, setByName] = createSignal<Set<number>>(new Set());
  const [notes] = createResource(q, async (text) => {
    if (p.about) return [];
    const s = await api();
    const f = parseFilters(text);
    if (noFilters(f)) {
      if (!text.trim()) {
        const ids = (p.recent ?? []).slice(0, 8);
        const ns = (await Promise.all(ids.map((id) => s.peekNote(id).catch(() => null)))).filter((n) => !!n);
        const recent: NoteSummary[] = withoutCopies(ns).map((n) => ({ id: n.id, path: n.path, folder: n.folder, title: n.title, preview: n.body.slice(0, 200), tags: n.tags, pinned: n.pinned, modifiedAt: n.modifiedAt }));
        // Ctrl K opens on notes: the ones opened lately, then the last edited, so it is never only commands.
        const want = p.notesOnly ? 12 : 6;
        if (recent.length >= want) return recent.slice(0, want);
        const seen = new Set(recent.map((n) => n.id));
        const edited = (await s.listNotes({ limit: want + 4 })).filter((n) => !seen.has(n.id));
        return [...recent, ...edited].slice(0, want);
      }
      const [byTitle, byWords] = await Promise.all([s.findNotes(text, 8), s.searchNotes(text, 12)]);
      const seen = new Set(byTitle.map((n) => n.id));
      setByName(seen);
      return [...byTitle, ...byWords.filter((n) => !seen.has(n.id))].slice(0, 14);
    }
    // With filters, look wider and narrow after.
    let found: NoteSummary[];
    // A question with filters lists every note the filters let through: the question is asked of them all.
    if (f.words && !asks(f.words)) {
      const [byTitle, byWords] = await Promise.all([s.findNotes(f.words, 200), s.searchNotes(f.words, 200)]);
      const seen = new Set(byTitle.map((n) => n.id));
      found = [...byTitle, ...byWords.filter((n) => !seen.has(n.id))];
    } else found = await s.listNotes({ limit: 1000 });
    found = found.filter((n) => keep(n, f));
    // `has:` is asked of the engine, which reads every note's text.
    for (const h of f.has) {
      const ok = new Set(await s.notesHaving(h));
      found = found.filter((n) => ok.has(n.id));
    }
    setWithin(found.map((n) => n.id));
    return found.slice(0, 30);
  });

  /** What a new note from the typed text would be: the words as its title, `@word` as its collection. */
  const newNote = (): { title: string; folder: string } | null => {
    if (!noFilters(filters())) return null;
    const text = q().trim();
    const at = /(^|\s)@(\S+)/.exec(text);
    const title = text.replace(/(^|\s)@\S+/, " ").replace(/\s+/g, " ").trim();
    if (!title || title.length > 120) return null;
    const typed = at?.[2] ?? "";
    const known = typed ? (folders() ?? []).find((f) => inFolder(f, typed) && !f.includes("/")) : undefined;
    return { title, folder: known ?? typed };
  };
  const [folders] = createResource(async () => (await (await api()).noteFolders()).map((f) => f.path).filter((f) => f && !f.startsWith(".")));

  const commands = () => {
    if (p.notesOnly) return [];
    // Commands come with typing: before it, the list is only the notes you are likely to want.
    if (!q().trim()) return [];
    return p.commands.filter((c) => !c.when || c.when()).map((c) => ({ item: c, name: c.label, also: c.also }));
  };
  /** The words asked, without the filters: `in:travel what did I pack?` asks "what did I pack?" of travel. */
  const question = () => (noFilters(filters()) ? q().trim() : filters().words);
  const isQuestion = () =>
    !!p.about || asks(question());

  const lines = createMemo((): Line[] => {
    const out: Line[] = [];
    const typed = q().trim();
    if (p.about) return typed ? [{ r: { kind: "ask" } }] : [];
    const ns = notes() ?? [];
    if (!typed) return ns.map((n) => ({ r: { kind: "note", n } }));
    const question = isQuestion();
    if (question && !p.notesOnly) out.push({ r: { kind: "ask" } });
    const words = noFilters(filters()) ? typed : filters().words;
    if (words) {
      const { named, inside } = sortFound(
        words,
        ns.map((n) => ({ item: n, names: n.folder === "inbox" ? [nameOf(n)] : [n.title, listName(n)], byName: byName().has(n.id) })),
        noFilters(filters()) ? commands() : [],
      );
      for (const f of named) out.push({ r: f.kind === "note" ? { kind: "note", n: f.item } : { kind: "command", c: f.item } });
      const head = words.length > 24 ? "Has these words inside" : `Has “${words}” inside`;
      inside.forEach((n, k) => out.push({ r: { kind: "note", n }, head: k ? undefined : head }));
    } else out.push(...ns.map((n): Line => ({ r: { kind: "note", n } })));
    // No note by that name: make it. `@travel` says where.
    const last: Row[] = [];
    const want = newNote();
    if (want && !question && !ns.some((n) => n.title.toLowerCase() === want.title.toLowerCase())) last.push({ kind: "new", ...want });
    if (!p.notesOnly && !question && noFilters(filters())) last.push({ kind: "ask" });
    last.forEach((r, k) => out.push({ r, rule: !k && out.length > 0 }));
    return out;
  });
  const rows = () => lines().map((l) => l.r);

  // The highlighted note, shown beside the list with the typed words marked. A signal, not a resource: a
  // resource read under App's Suspense would suspend the page behind the bar.
  const [peek, setPeek] = createSignal<Note | null>(null);
  let peekEl: HTMLElement | undefined;
  createEffect(() => {
    const r = rows()[i()];
    if (!r || r.kind !== "note") return setPeek(null);
    const id = r.n.id;
    void api()
      .then((s) => s.peekNote(id))
      .then((n) => {
        const now = rows()[i()];
        if (now?.kind === "note" && now.n.id === id) setPeek(n);
      })
      .catch(() => setPeek(null));
  });
  createEffect(on(() => peek()?.id, () => peekEl && (peekEl.scrollTop = 0), { defer: true }));

  // A thing to copy is shown as copying gives it: the version copied last, its blanks as blanks.
  const [lastOf, setLastOf] = createSignal<Record<string, string>>({});
  onMount(() => void lastVersions().then(setLastOf, () => {}));
  const toTake = (n: { folder: string }) => !!p.copies && toCopy(n.folder, faces());
  const version = () => {
    const n = peek();
    if (!n || !hasVersions(n.folder, faces())) return undefined;
    return lastFirst(versionsOf(copyBody(n, faces())), lastOf()[n.path])[0];
  };
  const shown = createMemo(() => {
    const n = peek();
    if (!n) return "";
    return toCopy(n.folder, faces()) ? (version()?.text ?? copyBody(n, faces())) : withoutChords(n.body, n.folder);
  });
  const blankState = createBlanks(() => {
    const n = peek();
    return n && toTake(n) ? shown() : "";
  });
  const code = () => {
    const n = peek();
    return !!n && toCopy(n.folder, faces()) && kindOf(n.folder) === "code" && looksLikeCode(shown());
  };

  async function copyRow(r: Row | undefined) {
    if (r?.kind !== "note" || !toTake(r.n)) return false;
    if (peek()?.id !== r.n.id) setPeek(await (await api()).peekNote(r.n.id));
    const n = peek()!;
    if (blankState.list().length) void blankState.keep();
    const v = version();
    if (v) void keepVersion(n.path, v.name);
    if (await copyFilled(n, blankState.out())) p.onClose();
    return true;
  }

  /** The words to look for in the note: what was typed, without the filter words. */
  const marked = () => (filters().words || "").split(/\s+/).filter((w) => w.length > 1);
  /** A text's blanks and what is between them. In a page two braces are only braces. */
  const split = (text: string) => (peek() && toCopy(peek()!.folder, faces()) ? parts(text) : [{ text, blank: false }]);
  /** A paragraph cut into plain and marked pieces; never HTML. */
  const pieces = (text: string): { t: string; on: boolean }[] => {
    // Marked where the text is why the note is here. Found by its name, there is nothing to point at.
    const n = peek();
    const ws = n && (n.folder === "inbox" || !byName().has(n.id)) ? marked() : [];
    if (!ws.length) return [{ t: text, on: false }];
    const re = new RegExp(`(${ws.map(escapeRe).join("|")})`, "giu");
    return text.split(re).filter(Boolean).map((t) => ({ t, on: ws.some((w) => w.toLowerCase() === t.toLowerCase()) }));
  };
  // The preview starts at the passage with the words, when they are further down than it shows. Headings, items and
  // tasks keep a line each, so the preview reads like the page.
  const passage = (): (PreviewLine | { kind: "time"; text: string; depth: number } | "…")[] => {
    const body = shown();
    const lower = body.toLowerCase();
    const hits = marked().map((w) => lower.indexOf(w.toLowerCase())).filter((x) => x >= 0);
    const first = hits.length ? Math.min(...hits) : 0;
    const from = first > 600 ? body.lastIndexOf("\n\n", first) + 2 : 0;
    const out = previewLines(body.slice(from, from + 2400))
      .slice(0, 14)
      .flatMap((l) => {
        // On a day's page a time stands alone above its entry, as it does there.
        const t = peek()?.folder === JOURNAL && l.kind === "text" ? /^(\d{1,2}:\d{2})\s*(.*)$/.exec(l.text) : null;
        return t ? [{ kind: "time" as const, text: t[1], depth: 0 }, ...(t[2] ? [{ ...l, text: t[2] }] : [])] : [l];
      });
    return from > 0 ? ["…", ...out] : out;
  };

  /** Notes with a conflict copy beside them, by the note: Ctrl K marks them "to settle". */
  const [clashes] = createResource(async () => {
    const all = await (await api()).conflicts().catch(() => [] as Conflict[]);
    return new Map(all.map((c) => [c.original, c]));
  });
  const clash = (id: number) => clashes()?.get(id);
  const settle = (c: Conflict) => {
    const go = p.onSettle;
    p.onClose();
    go?.(c);
  };

  /** A note named in an answer, `[[Title]]`: click it to open it. */
  async function openCited(title: string) {
    const known = allSources().find((x) => x.title === title);
    const open = p.onOpen;
    if (known) return (p.onClose(), open(known.id));
    const r = await (await api()).resolveLink(title);
    if (r.kind === "note") (p.onClose(), open(r.id));
  }

  async function ask() {
    const asking = question();
    if (!asking) return;
    if (!p.aiReady) {
      p.onClose();
      return p.onAiSetup();
    }
    setAsked(asking);
    setThread([]);
    setFollowing(false);
    setSource(0);
    setAnswer("loading");
    const live = aiLive(setPartial);
    running = live.id;
    setPartial("");
    try {
      const only = p.about ? [p.about.id] : undefined;
      const among = !p.about && !noFilters(filters()) ? within() : undefined;
      setAnswer(await (await api()).aiAsk(asking, undefined, only, live, among));
    } catch (e) {
      setAnswer(null);
      if (running === live.id) say(errText(e), { error: true });
    } finally {
      if (running === live.id) running = null;
      setPartial("");
    }
  }

  /** The answer once it is all there. */
  const answered = (): AiAnswer | null => {
    const a = answer();
    return a && a !== "loading" ? a : null;
  };

  /** Every turn so far, the latest last. */
  const turns = () => {
    const a = answered();
    return a ? [...thread(), { question: asked(), answer: a }] : thread();
  };

  /** Tab: the field is empty again, for a question about the same notes. */
  function follow() {
    if (!answered() || p.notesOnly) return;
    setMore("");
    setFollowing(true);
    input.focus();
  }

  /** A question that follows the answer: same notes, the talk so far. */
  async function askMore() {
    const question = more().trim();
    if (!question || !answered() || moreLoading()) return;
    const all = turns();
    const notes = [...new Set(all.flatMap((t) => t.answer.read ?? t.answer.sources.map((s) => s.id)))];
    setMoreLoading(true);
    const live = aiLive(setPartial);
    running = live.id;
    setPartial("");
    try {
      const next = await (await api()).aiAsk(
        question,
        all.map((t) => ({ question: t.question, answer: t.answer.answer })),
        notes,
        live,
      );
      setThread(all);
      setAsked(question);
      setAnswer(next);
      setFollowing(false);
      setMore("");
      setSource(0);
      queueMicrotask(() => answerEl?.scrollTo({ top: answerEl.scrollHeight }));
    } catch (e) {
      say(errText(e), { error: true });
    } finally {
      if (running === live.id) running = null;
      setPartial("");
      setMoreLoading(false);
    }
  }

  /** The notes any answer in the exchange came from, each once. */
  const allSources = createMemo((): AiSource[] => {
    const seen = new Set<number>();
    return turns()
      .flatMap((t) => t.answer.sources)
      .filter((s) => !seen.has(s.id) && seen.add(s.id));
  });
  const openSource = (s: AiSource | undefined) => {
    if (!s) return;
    const open = p.onOpen;
    p.onClose();
    open(s.id);
  };

  const choose = (r: Row | undefined) => {
    if (!r) return;
    if (r.kind === "ask") return void ask();
    if (r.kind === "new") return void makeNote(r.title, r.folder);
    // Read before closing: the bar's owner may hand a different onOpen while it is open (a note beside).
    const open = p.onOpen;
    p.onClose();
    if (r.kind === "note") {
      jumpTo(r.n.id, marked());
      open(r.n.id);
    } else r.c.run();
  };

  // Enter right after the last letter: the notes for it are still on their way, and may come before what is listed.
  const [waiting, setWaiting] = createSignal<"open" | "copy" | null>(null);
  const enter = (how: "open" | "copy") => {
    if (notes.loading) return setWaiting(how);
    const r = rows()[i()];
    if (how === "copy" && r?.kind === "note" && toTake(r.n)) void copyRow(r);
    else choose(r);
  };
  createEffect(() => {
    const how = waiting();
    if (how && !notes.loading) queueMicrotask(() => (setWaiting(null), enter(how)));
  });

  async function makeNote(title: string, folder: string) {
    const open = p.onOpen;
    try {
      const n = await (await api()).createNote(folder, title, "", []);
      p.onClose();
      open(n.id, true);
    } catch (e) {
      say(errText(e), { error: true });
    }
  }

  async function saveAnswer() {
    if (!answered()) return;
    const s = await api();
    const all = turns();
    const refs = allSources()
      .map((x) => `- [[${x.title}]]`)
      .join("\n");
    const talk = all.map((t) => `> ${t.question}\n\n${t.answer.answer}`).join("\n\n");
    const first = all[0]?.question ?? asked();
    const n = await s.createNote("", `Q ${first.replace(/[?\\/:*"<>|]/g, "").slice(0, 50)}`, `${talk}\n\n${refs ? `Sources:\n${refs}\n` : ""}`, ["answer"]);
    const open = p.onOpen;
    p.onClose();
    open(n.id);
    say("Saved the answer as a note");
  }

  /** Esc in an answer: out of the question being typed, then back to the list. */
  function leaveAnswer() {
    if (following()) return setFollowing(false);
    if (running) void api().then((a) => a.aiCancel(running!));
    running = null;
    setThread([]);
    setAnswer(null);
  }

  const takeOffer = () => {
    setQ(acceptOffer(q()));
    input.value = q();
    setI(0);
    input.focus();
  };

  const answerKey = (e: KeyboardEvent): boolean => {
    if (e.key === "Escape") leaveAnswer();
    else if (e.key === "Tab") follow();
    else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void saveAnswer();
    else if (e.key === "Enter" && following()) void askMore();
    else if (e.key === "Enter") openSource(allSources()[source()]);
    else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && answered() && allSources().length) {
      const n = allSources().length;
      setSource((source() + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
      queueMicrotask(() => answerEl?.querySelector(".palette-row.on")?.scrollIntoView({ block: "nearest" }));
    } else return false;
    return true;
  };

  const step = (by: number) => {
    const n = rows().length;
    if (!n) return;
    setI((i() + by + n) % n);
    queueMicrotask(() => listEl?.querySelector(".palette-row.on")?.scrollIntoView({ block: "nearest" }));
  };

  const key = (e: KeyboardEvent) => {
    if (answer()) {
      if (!answerKey(e)) return;
    }
    // A plain word that could be a filter ("today", "pinned") becomes one on Tab.
    else if (e.key === "Tab" && filters().offers.length) takeOffer();
    else if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) step(1);
    else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p" && !p.notesOnly)) step(-1);
    else if (e.key === "Enter") enter(e.ctrlKey || e.metaKey ? "copy" : "open");
    else if (e.key === "Escape") p.onClose();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  /** What the picked row does, in words, where a note would show its text. */
  const says = (): string => {
    const r = rows()[i()];
    if (r?.kind === "command") return r.c.says;
    if (r?.kind === "new") return `An empty page with that title, in ${folderName(r.folder)}.${r.folder ? "" : " Add @ and a collection to put it there."}`;
    if (r?.kind === "ask") {
      if (!p.aiReady) return "Claude needs your key first. Enter opens Settings, AI.";
      if (p.about) return `Claude answers from ${p.about.title}.`;
      return noFilters(filters()) ? "Claude reads your notes and answers from them." : `Claude reads only the ${within().length} found.`;
    }
    return "";
  };
  /** The narrowing in words: `In travel, pinned, changed since Sat 19 Dec`. */
  const narrowed = () => {
    const f = filters();
    const out = [
      f.folder ? `in ${folderName(f.folder)}` : "",
      f.pinned ? "pinned" : "",
      f.since !== null ? `changed since ${dayShort(dayOf(new Date(f.since)))}` : "",
      ...f.has.map((h) => `has a ${h}`),
    ].filter(Boolean);
    const text = out.join(", ");
    return `${text.charAt(0).toUpperCase()}${text.slice(1)} · ${notes()?.length ?? 0} found`;
  };
  /** The foot is there when something in the list can be copied, so it does not come and go under the arrows. */
  const footed = () => rows().some((r) => r.kind === "note" && toTake(r.n));
  const picked = () => rows()[i()];

  const noteRow = (n: { id: number; folder: string }, name: string) => (
    <>
      <span class="row-label row-title">{name}</span>
      <Show when={clash(n.id)} fallback={<span class="row-sub">{folderName(n.folder)}</span>}>
        <span class="row-sub row-settle">to settle</span>
      </Show>
    </>
  );

  return (
    <div class="scrim top" onMouseDown={(e) => e.target === e.currentTarget && p.onClose()}>
      <div class="palette finder" role="dialog" aria-label={p.notesOnly ? "Find a note" : "Find or ask"}>
        <div class="palette-field">
          <input
            class="palette-input"
            ref={input}
            placeholder={following() ? "Ask again, about the same notes" : (p.placeholder ?? (p.about ? `Ask about ${p.about.title}…` : p.notesOnly ? "Find a note" : "Find a note, run a command, or ask"))}
            value={following() ? more() : answer() ? asked() : q()}
            onInput={(e) => {
              if (following()) return void setMore(e.currentTarget.value);
              setQ(e.currentTarget.value);
              setI(0);
              if (answer()) leaveAnswer();
            }}
            onKeyDown={key}
          />
          <Show when={!answer() && filters().offers[0]}>
            {(o) => (
              <button type="button" class="act filter-offer" onMouseDown={(e) => (e.preventDefault(), takeOffer())}>
                <span class="act-name">{o().label}</span> <span class="act-key">Tab</span>
              </button>
            )}
          </Show>
        </div>
        <Show when={!answer() && !noFilters(filters())}>
          <p class="palette-filters">{narrowed()}</p>
        </Show>
        <Show
          when={answer()}
          fallback={
            <>
              <div class="palette-body">
                <div class="palette-list" ref={listEl}>
                  <For each={lines()}>
                    {(l, k) => {
                      const r = l.r;
                      return (
                        <>
                          <Show when={l.head}>
                            <p class="palette-head">{l.head}</p>
                          </Show>
                          <Show when={l.rule}>
                            <div class="palette-rule" />
                          </Show>
                          <button type="button" class="palette-row" classList={{ on: k() === i(), ask: r.kind === "ask" }} onMouseMove={() => setI(k())} onClick={() => choose(r)}>
                            {r.kind === "note" ? (
                              noteRow(r.n, nameOf(r.n))
                            ) : r.kind === "command" ? (
                              <>
                                <span class="row-label">{r.c.label}</span>
                                <span class="row-sub">{r.c.keys}</span>
                              </>
                            ) : (
                              <span class="row-label">
                                {r.kind === "new" ? "New note" : p.about ? "Ask about this note" : noFilters(filters()) ? "Ask your notes" : "Ask these notes"} “{r.kind === "new" ? r.title : question()}”
                              </span>
                            )}
                          </button>
                        </>
                      );
                    }}
                  </For>
                  <Show when={!rows().length && !notes.loading}>
                    <p class="muted pad">{q().trim() ? "Nothing found." : p.about ? "Type a question. Claude answers from this note." : "No notes yet."}</p>
                  </Show>
                </div>
                <Show when={peek()} fallback={<p class="palette-says">{says()}</p>}>
                  {(n) => (
                    <article class="palette-peek" ref={(el) => (peekEl = el)} aria-label={`Preview of ${n().title}`}>
                      <Show when={clash(n().id)}>
                        {(c) => (
                          <p class="peek-clash">
                            <span>Changed in two places, {ago(c().copiedAt)}</span>
                            <Show when={p.onSettle}>
                              <button type="button" class="link" onMouseDown={(e) => (e.preventDefault(), settle(c()))}>
                                Settle it
                              </button>
                            </Show>
                          </p>
                        )}
                      </Show>
                      <Show when={n().folder !== "inbox"} fallback={<p class="peek-time">Captured {ago(n().modifiedAt)}</p>}>
                        <h2 class="peek-title">{isDayNote(n().folder, n().title) ? dayTitle(n().title) : n().title}</h2>
                      </Show>
                      <Show
                        when={!code()}
                        fallback={
                          <pre class="peek-code">
                            <For each={split(codePreview(shown()).text)}>{(x) => (x.blank ? <span class="peek-blank">{x.text}</span> : x.text)}</For>
                          </pre>
                        }
                      >
                        <For each={passage()}>
                          {(l) =>
                            l === "…" ? (
                              <p class="peek-text muted">…</p>
                            ) : l.kind === "time" ? (
                              <p class="peek-time">{l.text}</p>
                            ) : (
                              <p class={`peek-text peek-${l.kind}`} style={l.depth ? { "padding-left": `${l.depth * 18}px` } : undefined}>
                                <For each={split(l.text)}>
                                  {(x) => (x.blank ? <span class="peek-blank">{x.text}</span> : <For each={pieces(x.text)}>{(y) => (y.on ? <mark>{y.t}</mark> : y.t)}</For>)}
                                </For>
                              </p>
                            )
                          }
                        </For>
                      </Show>
                    </article>
                  )}
                </Show>
              </div>
              <Show when={footed()}>
                <footer class="palette-foot">
                  <Act key="↵" name={picked()?.kind === "ask" ? "Ask" : picked()?.kind === "new" ? "Make it" : "Open"} onClick={() => enter("open")} />
                  <Show when={picked()?.kind === "note" && toTake((picked() as { n: NoteSummary }).n)}>
                    <Act key="Ctrl ↵" name="Copy" onClick={() => enter("copy")} />
                  </Show>
                </footer>
              </Show>
            </>
          }
        >
          <div
            class="palette-answer"
            ref={(el) => (answerEl = el)}
            onClick={(e) => {
              const t = (e.target as HTMLElement).closest<HTMLElement>("[data-title]");
              if (t?.dataset.title) void openCited(t.dataset.title);
            }}
          >
            <For each={thread()}>
              {(t) => (
                <>
                  <p class="answer-q">{t.question}</p>
                  <div class="answer-text earlier" innerHTML={answerHtml(t.answer.answer)} />
                </>
              )}
            </For>
            <Show when={thread().length || following()}>
              <p class="answer-q">{asked()}</p>
            </Show>
            <Show
              when={answered()}
              fallback={
                <Show when={partial()} fallback={<p class="ai-thinking">Claude is reading your notes…</p>}>
                  <div class="answer-text streaming" innerHTML={answerHtml(unsourced(partial()))} />
                </Show>
              }
            >
              {(a) => <div class="answer-text" innerHTML={answerHtml(a().answer)} />}
            </Show>
            <Show when={moreLoading()}>
              <p class="answer-q">{more()}</p>
              <Show when={partial()} fallback={<p class="ai-thinking">Claude is reading…</p>}>
                <div class="answer-text streaming" innerHTML={answerHtml(unsourced(partial()))} />
              </Show>
            </Show>
            <Show when={!moreLoading() && allSources().length}>
              <div class="answer-notes">
                <p class="palette-head">From your notes</p>
                <For each={allSources()}>
                  {(s, k) => (
                    <button type="button" class="palette-row" classList={{ on: k() === source() && !following() }} onMouseMove={() => setSource(k())} onClick={() => openSource(s)}>
                      {noteRow(s, nameOf(s))}
                    </button>
                  )}
                </For>
              </div>
            </Show>
          </div>
          <footer class="palette-foot">
            <Show when={answered() && !moreLoading()} fallback={<Act key="Esc" name="Stop" onClick={leaveAnswer} />}>
              <Show
                when={!following()}
                fallback={
                  <>
                    <Act key="↵" name="Ask" onClick={() => void askMore()} />
                    <Act key="Esc" name="Back to the answer" onClick={leaveAnswer} />
                  </>
                }
              >
                <Show when={allSources()[source()]}>
                  {(s) => <Act key="↵" name={`Open ${firstWords(nameOf(s()))}`} onClick={() => openSource(s())} />}
                </Show>
                <Act key="Tab" name="Ask again" onClick={follow} />
                <Act key="Ctrl ↵" name="Save as a note" onClick={() => void saveAnswer()} />
                <span class="acts-end" title={usageLine(answered()?.usage)}>
                  {costLine(answered()?.usage)}
                </span>
              </Show>
            </Show>
          </footer>
        </Show>
      </div>
    </div>
  );
}
