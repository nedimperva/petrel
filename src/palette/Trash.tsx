// The trash, opened (Ctrl K › Trash): what is in `.trash/`, newest first, with a look at the highlighted one.
// Enter puts it back where it was and opens it. "Empty" deletes only what went more than thirty days ago, and asks
// once more first: it is the one place Petrel deletes a note for good.

import { createEffect, createMemo, createSignal, For, on, onMount, Show } from "solid-js";
import { api, errText, type TrashItem } from "../api";
import { calledBy, isCapture } from "../inbox/file";
import { titleLine } from "../inbox/quote";
import { listName } from "../journal/days";
import { plainTitle } from "../notes/conflict";
import { previewLines } from "../notes/plain";
import { Act, agoShort, folderName, say } from "../ui";

const OLD_DAYS = 30;

export default function Trash(p: { onClose(): void; onOpen(id: number): void; onChanged(): void }) {
  let input!: HTMLInputElement;
  let list: HTMLDivElement | undefined;
  const [items, setItems] = createSignal<TrashItem[] | null>(null);
  const [q, setQ] = createSignal("");
  const [i, setI] = createSignal(0);
  const [sure, setSure] = createSignal(false);

  const load = async () => {
    try {
      setItems(await (await api()).trashItems());
    } catch (e) {
      setItems([]);
      say(errText(e), { error: true });
    }
  };
  onMount(() => {
    input.focus();
    void load();
  });

  const shown = createMemo(() => {
    const words = q().toLowerCase().split(/\s+/).filter(Boolean);
    return (items() ?? []).filter((t) => words.every((w) => `${t.title} ${t.from} ${t.start}`.toLowerCase().includes(w)));
  });
  const sel = () => shown()[i()];
  createEffect(on(i, () => list?.querySelector(".palette-row.on")?.scrollIntoView({ block: "nearest" }), { defer: true }));
  const old = () => (items() ?? []).filter((t) => t.at < Date.now() - OLD_DAYS * 864e5).length;
  // A signal, not a resource: a resource read here would suspend App's <Suspense> and the whole page would
  // flash on every move. The old preview stays until the new one has come.
  const [peek, setPeek] = createSignal("");
  createEffect(
    on(
      () => sel()?.name,
      async (name) => {
        if (!name) return setPeek("");
        const text = await (await api()).trashPeek(name).catch(() => "");
        if (sel()?.name === name) setPeek(text);
      },
    ),
  );
  const folderOf = (t: TrashItem) => (t.from.includes("/") ? t.from.slice(0, t.from.lastIndexOf("/")) : "");
  const asNote = (t: TrashItem) => ({ folder: folderOf(t), title: t.title, body: t.start });
  const capture = (t: TrashItem) => !t.folder && isCapture(asNote(t));
  /** A day's page has its day for a name and a capture its own first line, as in every list. */
  const nameOf = (t: TrashItem) =>
    t.folder ? folderName(t.title) : capture(t) ? titleLine(t.start) || "An empty capture" : plainTitle(listName(asNote(t)));
  const count = () => {
    const n = shown().length;
    return !items() || !n ? "" : n === 1 ? `1 ${shown()[0].folder ? "collection" : "note"}` : shown().some((t) => t.folder) ? `${n} things` : `${n} notes`;
  };

  async function putBack(t: TrashItem | undefined) {
    if (!t) return;
    try {
      const id = await (await api()).trashRestore(t.name);
      p.onChanged();
      say(`Put back ${capture(t) ? calledBy(asNote(t)) : nameOf(t)}`);
      if (id !== null) (p.onClose(), p.onOpen(id));
      else void load();
    } catch (e) {
      say(errText(e), { error: true });
      void load();
    }
  }

  async function empty() {
    if (!sure()) return setSure(true);
    setSure(false);
    try {
      const n = await (await api()).trashEmpty(OLD_DAYS);
      say(n === 1 ? "Deleted one thing for good" : `Deleted ${n} things for good`);
      setI(0);
      void load();
    } catch (e) {
      say(errText(e), { error: true });
    }
  }

  const key = (e: KeyboardEvent) => {
    const n = shown().length;
    if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) setI((i() + 1) % Math.max(1, n));
    else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) setI((i() + n - 1) % Math.max(1, n));
    else if (e.key === "Enter") void putBack(sel());
    else if (e.key === "Escape") sure() ? setSure(false) : p.onClose();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div class="scrim top" onMouseDown={(e) => e.target === e.currentTarget && p.onClose()}>
      <div class="palette finder trash" role="dialog" aria-label="Trash">
        <div class="palette-field">
          <input class="palette-input" ref={input} placeholder="Find in the trash" value={q()} onInput={(e) => (setQ(e.currentTarget.value), setI(0), setSure(false))} onKeyDown={key} />
          <span class="filter-offer">{count()}</span>
        </div>
        <Show when={!items() || shown().length} fallback={<p class="palette-none">{q() ? "Nothing in the trash has those words." : "The trash is empty."}</p>}>
          <div class="palette-body">
            <div class="palette-list" ref={list}>
              <For each={shown()}>
                {(t, k) => (
                  <button type="button" class="palette-row" classList={{ on: k() === i() }} onMouseMove={() => setI(k())} onClick={() => void putBack(t)}>
                    <span class="row-label row-title">{nameOf(t)}</span>
                    <span class="row-sub">{agoShort(t.at)}</span>
                  </button>
                )}
              </For>
            </div>
            <Show when={sel()}>
              {(t) => (
                <article class="palette-peek" aria-label={`Preview of ${nameOf(t())}`}>
                  <Show when={!capture(t())}>
                    <h2 class="peek-title">{nameOf(t())}</h2>
                  </Show>
                  <For each={previewLines(peek()).slice(0, 30)}>
                    {(l) => (
                      <p class={`peek-text peek-${l.kind}`} style={l.depth ? { "padding-left": `${l.depth * 18}px` } : undefined}>
                        {l.text}
                      </p>
                    )}
                  </For>
                </article>
              )}
            </Show>
          </div>
          <footer class="palette-foot">
            <Act key="↵" name="Put back and open" onClick={() => void putBack(sel())} />
            <span class="grow" />
            <Show when={old()}>
              <button type="button" class="act" classList={{ danger: sure() }} onMouseDown={(e) => e.preventDefault()} onClick={() => void empty()}>
                <span class="act-name">{sure() ? `Delete ${old() === 1 ? "it" : `these ${old()}`} for good? Click again` : `Empty ${old()} older than ${OLD_DAYS} days`}</span>
              </button>
            </Show>
          </footer>
        </Show>
      </div>
    </div>
  );
}
