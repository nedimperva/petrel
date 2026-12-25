// History (`Ctrl H`): the texts this note had, listed in the margin. The page shows what bringing one back would
// change, ↑ ↓ goes from one to the next, Enter brings it back and Esc closes. The text it replaces is kept first, so
// nothing is lost either way.

import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js";
import { api, errText, type NoteVersion } from "../api";
import { dayOf, dayShort, today } from "../journal/days";
import { say } from "../ui";
import { changes, type Changes } from "./diff";
import { historyRows } from "./rows";

const time = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const named = { time, day: (ms: number) => dayShort(dayOf(new Date(ms))), today: (ms: number) => dayOf(new Date(ms)) === today() };

export interface History {
  /** Undefined until read. */
  list(): NoteVersion[] | undefined;
  /** The text looked at; -1 is the page as it is now. */
  at(): number;
  setAt(i: number): void;
  step(by: number): void;
  /** What bringing it back would change; null until its text is read. */
  shown(): Changes | null;
  restore(): Promise<void>;
}

/** The history of `noteId()` while it is not null, against the text the page has. */
export function createHistory(o: { noteId(): number | null; current(): string; onRestored(): unknown }): History {
  const [list, setList] = createSignal<NoteVersion[]>();
  const [at, setAt] = createSignal(0);
  const [text, setText] = createSignal<{ id: number; text: string } | null>(null);

  const read = async (id: number) => {
    const vs = await (await api()).noteVersions(id).catch(() => []);
    if (o.noteId() !== id) return;
    setAt(0);
    setList(vs);
  };
  createEffect(
    on(o.noteId, (id) => {
      setList(undefined);
      setText(null);
      if (id !== null) void read(id);
    }),
  );
  const sel = () => list()?.[at()];
  createEffect(
    on(sel, (v) => {
      if (v)
        void api()
          .then((s) => s.noteVersionText(v.id))
          .then((t) => sel()?.id === v.id && setText({ id: v.id, text: t }), (e) => say(errText(e), { error: true }));
    }),
  );
  const shown = createMemo((): Changes | null => {
    if (!list()) return null;
    if (at() < 0) return changes(o.current(), o.current());
    const t = text();
    // The last one stays on the page until the next is read, so going down the list never blinks.
    return t ? changes(o.current(), t.text) : null;
  });

  async function restore() {
    const v = sel();
    const id = o.noteId();
    if (!v || id === null) return;
    const s = await api();
    const name = named.today(v.createdAt) ? `The text from ${time(v.createdAt)}` : `The text from ${named.day(v.createdAt)}`;
    try {
      await s.restoreNoteVersion(id, v.id);
      const kept = (await s.noteVersions(id))[0];
      await o.onRestored();
      say(`${name} is back`, kept && { undo: () => s.restoreNoteVersion(id, kept.id).then(() => o.onRestored()) });
    } catch (e) {
      say(errText(e), { error: true });
    }
  }

  return { list, at, setAt, step: (by) => setAt(Math.max(-1, Math.min((list()?.length ?? 0) - 1, at() + by))), shown, restore };
}

export function HistoryList(p: { h: History }) {
  const rows = () => historyRows(p.h.list() ?? [], p.h.at(), named);
  return (
    <section class="texts" aria-label="History">
      <h4>History</h4>
      <button type="button" class="text-row" classList={{ on: p.h.at() < 0 }} onClick={() => p.h.setAt(-1)}>
        <span>Now</span>
      </button>
      <For each={rows()}>
        {(r) => (
          <button
            type="button"
            class="text-row"
            classList={{ on: r.at === p.h.at() && (r.under || !rows().some((x) => x.under && x.at === r.at)), under: r.under }}
            ref={(el) => createEffect(() => r.at === p.h.at() && el.scrollIntoView({ block: "nearest" }))}
            onClick={() => p.h.setAt(r.at)}
          >
            <span>{r.name}</span>
            <span class="text-side">{r.side}</span>
          </button>
        )}
      </For>
      <Show when={p.h.list()?.length === 0}>
        <p class="muted small">Nothing earlier yet. A text is kept after a few minutes of writing, and before Claude changes anything.</p>
      </Show>
    </section>
  );
}
