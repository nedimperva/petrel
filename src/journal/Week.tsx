// The week, as a page in the journal (from Today's margin or Ctrl K). What you wrote and what is still open are
// counted here, from the files, with no AI: the words in blue open their lists, and a task ticks where it stands.
// Claude looks back on the week only after Enter, and the foot says first how much it will read. Enter then keeps the
// look back as `journal/<year>-W<week>.md`.

import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { api, errText, type Note, type OpenTask } from "../api";
import { topOf } from "../library/faces";
import { plain } from "../library/preview";
import { ChangeFoot } from "../versions/ChangeView";
import { Act, folderName, say } from "../ui";
import { dayShort, isDayNote, isoWeek, JOURNAL, lastWeek, today } from "./days";
import { weekWords } from "./lookBack";

/** Tasks shown before the rest is one line. */
const SHOWN = 10;

/** `[[Title]]` in a sentence as pieces to draw: text, or a title to open. */
function pieces(text: string): { text: string; link?: string }[] {
  const out: { text: string; link?: string }[] = [];
  const re = /\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g;
  let at = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    out.push({ text: m[1], link: m[1] });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

/** What Claude wrote today stays while Petrel is open: following a link and coming back does not ask again. */
const [look, setLook] = createSignal<{ day: string; text: string } | null>(null);

export default function Week(p: {
  /** Bumped when notes change. */
  rev: number;
  aiReady: boolean;
  disabled?: boolean;
  /** Where Esc goes, for "Back to …". */
  back: string;
  onBack(): void;
  onOpen(id: number): void;
  /** `"inbox"`, `"c:<folder>"` or `"tasks"`. */
  onPlace(place: string): void;
  onAiSetup(): void;
  onChanged(): void;
}) {
  // Up to now: a note changed while this is open is part of the week too.
  const [range, setRange] = createSignal(lastWeek());
  const [notes, setNotes] = createSignal<Note[]>();
  const [inbox, setInbox] = createSignal(0);
  const [tasks, setTasks] = createSignal<OpenTask[]>([]);
  const [asking, setAsking] = createSignal(false);
  const prose = () => (look()?.day === today() ? look()!.text : null);

  const load = async () => {
    const s = await api();
    const { from, to } = setRange(lastWeek());
    const [ns, waiting, open] = await Promise.all([
      s.notesBetween(from, to).catch(() => []),
      s.listNotes({ folder: "inbox", limit: 1000 }).catch(() => []),
      s.openTasks().catch(() => []),
    ]);
    const mine = new Set(ns.map((n) => n.id));
    setNotes(ns);
    setInbox(waiting.length);
    setTasks(open.filter((t) => mine.has(t.noteId)));
  };
  createEffect(on(() => p.rev, () => void load()));

  const words = createMemo(() => (notes() ?? []).reduce((a, n) => a + n.body.split(/\s+/).filter(Boolean).length, 0));
  /** New this week, by collection. */
  const wrote = createMemo(() => {
    const by = new Map<string, number>();
    for (const n of notes() ?? []) {
      if (n.createdAt < range().from || n.folder === JOURNAL || n.folder === "inbox") continue;
      const t = topOf(n.folder);
      by.set(t, (by.get(t) ?? 0) + 1);
    }
    return [...by.entries()].sort((a, b) => b[1] - a[1]).map(([t, n]) => ({ name: folderName(t), place: `c:${t}`, n }));
  });
  const sentence = () => weekWords(wrote(), inbox());

  async function ask() {
    if (!p.aiReady) return p.onAiSetup();
    if (asking() || !notes()?.length) return;
    setAsking(true);
    try {
      setLook({ day: today(), text: await (await api()).aiWeek(range().from, Date.now() + 1) });
    } catch (e) {
      say(errText(e), { error: true });
    }
    setAsking(false);
  }

  const text = () => {
    const out = [prose()!.trim(), `${sentence().map((b) => b.text).join("")}`];
    if (tasks().length) out.push(`## Still open\n\n${tasks().map((t) => `- ${t.text} ([[${t.title}]])`).join("\n")}`);
    return out.join("\n\n") + "\n";
  };

  async function keep() {
    try {
      const n = await (await api()).createNote(JOURNAL, isoWeek(), text(), ["week"]);
      setLook(null);
      p.onOpen(n.id);
    } catch (e) {
      say(errText(e), { error: true });
    }
  }

  async function follow(title: string) {
    const r = await (await api()).resolveLink(title);
    if (r.kind === "note") p.onOpen(r.id);
  }

  async function tick(t: OpenTask) {
    try {
      const s = await api();
      const tok = await s.tickTask(t.noteId, t.line, t.text);
      p.onChanged();
      say(`Ticked “${plain(t.text).slice(0, 40)}”`, { undo: () => s.undo(tok.token).then(p.onChanged) });
    } catch (e) {
      say(errText(e), { error: true });
      void load();
    }
  }

  const copy = () => void api().then((s) => s.copyText(text(), false)).then(() => say("Copied the week"));

  const key = (e: KeyboardEvent) => {
    if (p.disabled || e.altKey || document.querySelector(".scrim, .scrim-clear, .menu")) return;
    const at = e.target as HTMLElement | null;
    if (at?.closest("input:not([type=checkbox]), textarea")) return;
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === "Escape" && !mod) p.onBack();
    else if (e.key === "Enter" && !mod && !at?.closest("button, input")) void (prose() && !asking() ? keep() : ask());
    else if (mod && e.key.toLowerCase() === "c" && prose() && !getSelection()?.toString()) copy();
    else if (e.key === "r" && !mod && prose()) void ask();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  onMount(() => document.addEventListener("keydown", key, true));
  onCleanup(() => document.removeEventListener("keydown", key, true));

  const many = (n: number, one: string) => `${n.toLocaleString("en")} ${one}${n === 1 ? "" : "s"}`;

  return (
    <div class="page changing" aria-label="This week">
      <div class="page-split">
        <div class="page-main">
          <div class="sheet week">
            <div class="day-head">
              <h1 class="day-title">This week</h1>
            </div>
            <p class="week-days">{range().label}</p>
            <Show when={notes()}>
              <Show when={asking() || prose()}>
                <div class="week-prose">
                  <Show when={!asking()} fallback={<p class="ai-thinking">Claude is reading your week…</p>}>
                    <For each={prose()!.split(/\n{2,}/)}>
                      {(para) => (
                        <p>
                          <For each={pieces(para)}>
                            {(x) => (
                              <Show when={x.link} fallback={x.text}>
                                <button type="button" class="link" onClick={() => void follow(x.link!)}>
                                  {x.text}
                                </button>
                              </Show>
                            )}
                          </For>
                        </p>
                      )}
                    </For>
                  </Show>
                </div>
              </Show>
              <p class="week-says">
                <For each={sentence()}>
                  {(b) => (
                    <Show when={b.opens !== undefined} fallback={b.text}>
                      <button type="button" class="link" onClick={() => p.onPlace(b.opens!)}>
                        {b.text}
                      </button>
                    </Show>
                  )}
                </For>
              </p>
              <Show when={tasks().length}>
                <h2 class="week-h">Still open</h2>
                <For each={tasks().slice(0, SHOWN)}>
                  {(t) => (
                    <div class="week-task">
                      <label>
                        <input type="checkbox" onChange={() => void tick(t)} />
                        <span>{plain(t.text)}</span>
                      </label>
                      <button type="button" class="week-from" title={`Open ${t.title}`} onClick={() => p.onOpen(t.noteId)}>
                        {isDayNote(t.folder, t.title) ? dayShort(t.title) : t.title}
                      </button>
                    </div>
                  )}
                </For>
                <Show when={tasks().length > SHOWN}>
                  <button type="button" class="link week-more" onClick={() => p.onPlace("tasks")}>
                    {tasks().length - SHOWN} more in Open tasks
                  </button>
                </Show>
              </Show>
            </Show>
          </div>
        </div>
      </div>
      <Show
        when={prose() && !asking()}
        fallback={
          <footer class="page-foot change-foot">
            <Show when={!asking() && notes()?.length} fallback={asking() ? <span>{`Claude is reading ${many(notes()?.length ?? 0, "note")}…`}</span> : null}>
              <Act key="↵" name="Ask Claude to look back" onClick={() => void ask()} />
              <span>
                It reads {many(notes()!.length, "note")}, {many(words(), "word")}
              </span>
            </Show>
            <span class="grow" />
            <Act key="Esc" name={`Back to ${p.back}`} onClick={p.onBack} />
          </footer>
        }
      >
        <ChangeFoot main="Keep in the journal" onMain={() => void keep()} says={<Act key="Esc" name={`Back to ${p.back}`} onClick={p.onBack} />}>
          <Act key="Ctrl C" name="Copy" onClick={copy} />
          <Act key="r" name="Try again" onClick={() => void ask()} />
        </ChangeFoot>
      </Show>
    </div>
  );
}
