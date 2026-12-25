// A note changed in two places, on its own page: the text you would keep, with the words of the other struck through and
// the words only it has in green. The two texts are listed in the margin and ↑ ↓ goes from one to the other; Enter
// keeps the one shown, `b` keeps both. The one not kept goes to .trash/ (Undo brings it back).

import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { api, errText, type Conflict, type Note } from "../api";
import ChangeView, { ChangeFoot } from "../versions/ChangeView";
import { changes } from "../versions/diff";
import { Act, agoShort, say } from "../ui";

export default function Settle(p: { conflict: Conflict; disabled?: boolean; onLater(): void; onDone(): void }) {
  const [both, setBoth] = createSignal<{ now: Note; other: Note } | null>(null);
  /** The text shown, and kept by Enter. */
  const [side, setSide] = createSignal<"now" | "other">("other");
  onMount(async () => {
    try {
      const s = await api();
      const [now, other] = await Promise.all([s.peekNote(p.conflict.original), s.peekNote(p.conflict.copy)]);
      setBoth({ now, other });
    } catch (e) {
      say(errText(e), { error: true });
    }
  });
  const shown = createMemo(() => {
    const b = both();
    if (!b) return null;
    return side() === "other" ? changes(b.now.body, b.other.body) : changes(b.other.body, b.now.body);
  });

  async function keep(which: "left" | "right" | "both") {
    const s = await api();
    try {
      const t = await s.settleConflict(p.conflict.original, p.conflict.copy, which);
      const what = which === "both" ? "Kept both. The other one is a note of its own now." : `“${p.conflict.title}” is settled`;
      say(what, { undo: () => s.undo(t.token).then(p.onDone) });
      p.onDone();
    } catch (e) {
      say(errText(e), { error: true });
    }
  }
  const keepShown = () => void keep(side() === "other" ? "right" : "left");

  const key = (e: KeyboardEvent) => {
    if (p.disabled || e.ctrlKey || e.metaKey || e.altKey || !both() || document.querySelector(".scrim, .scrim-clear, .menu")) return;
    const at = e.target as HTMLElement | null;
    if (at instanceof HTMLInputElement && !at.readOnly) return;
    if (e.key === "Escape") p.onLater();
    // Past the last text, the arrows go on in the list beside.
    else if (e.key === "ArrowDown" && side() === "now") setSide("other");
    else if (e.key === "ArrowUp" && side() === "other") setSide("now");
    else if (e.key === "Enter" && !at?.closest("button")) keepShown();
    else if (e.key === "b") void keep("both");
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  onMount(() => document.addEventListener("keydown", key, true));
  onCleanup(() => document.removeEventListener("keydown", key, true));

  const row = (which: "now" | "other", name: string, at: () => number) => (
    <button type="button" class="text-row" classList={{ on: side() === which }} onClick={() => setSide(which)}>
      <span>{name}</span>
      <span class="text-side">{agoShort(at())}</span>
    </button>
  );

  return (
    <div class="page changing" aria-label={`${p.conflict.title}, changed in two places`}>
      <div class="page-split">
        <div class="page-main">
          <div class="sheet">
            <input class="title-input" readOnly tabIndex={-1} aria-label="Title" value={p.conflict.title} />
            <Show when={shown()} fallback={<div class="writer" />}>
              {(c) => <ChangeView shown={c()} folder={p.conflict.folder} of={side()} />}
            </Show>
          </div>
        </div>
        <Show when={both()}>
          {(b) => (
            <aside class="note-about past" aria-label="The two texts">
              <section class="texts">
                <h4>Changed in two places</h4>
                {row("now", "The note now", () => b().now.modifiedAt)}
                {row("other", "The other one", () => p.conflict.copiedAt)}
              </section>
            </aside>
          )}
        </Show>
      </div>
      <ChangeFoot main={side() === "other" ? "Keep the other one" : "Keep the note now"} onMain={keepShown} says="The one not kept goes to the trash">
        <Act key="↑ ↓" name="Switch" onClick={() => setSide(side() === "other" ? "now" : "other")} />
        <Act key="b" name="Keep both" onClick={() => void keep("both")} />
        <Act key="Esc" name="Later" onClick={p.onLater} />
      </ChangeFoot>
    </div>
  );
}
