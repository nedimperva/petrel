// Where a note goes (Ctrl M, `m` on a capture or a card): a collection to file it in, today's page, or a note to add it
// to the end of. The one small menu, beside what is being moved. It opens on the collections, the ones used most and
// lately first; typing finds everything else, and offers a new collection by that name.

import { createResource, createSignal, For, onMount, Show } from "solid-js";
import { api, type NoteSummary } from "../api";
import { dayTitle, listName, today } from "../journal/days";
import { folderName } from "../ui";
import { filedCounts } from "./file";
import { keyOf, score } from "./learn";

/** `day` without a date is today's page. */
export type Target = { kind: "note"; id: number; title: string } | { kind: "folder"; folder: string } | { kind: "day"; date?: string };

export function targetLabel(t: Target | null): string {
  if (!t) return "Inbox";
  if (t.kind === "day") return !t.date || t.date === today() ? "Today's page" : dayTitle(t.date);
  return t.kind === "note" ? t.title : folderName(t.folder);
}

/** The folder a target files into, for its mark. */
export const targetFolder = (t: Target | null, folderOfNote?: string) =>
  !t ? "inbox" : t.kind === "day" ? "journal" : t.kind === "folder" ? t.folder : (folderOfNote ?? "");

export interface Row {
  t: Target;
  label: string;
  sub: string;
  folder: string;
}

/** The places to offer, best first: learned order when nothing is typed, else what matches. */
export function placeRows(text: string, folders: string[], notes: NoteSummary[], used: Record<string, { n: number; at: number }>, typed: string): Row[] {
  const q = text.trim().toLowerCase();
  const day: Row = { t: { kind: "day" }, label: "Today's page", sub: "under the time", folder: "journal" };
  const fs = folders
    .filter((f) => f !== "journal" && (!q || f.toLowerCase().includes(q) || folderName(f).toLowerCase().includes(q)))
    .map((f): Row => ({ t: { kind: "folder", folder: f }, label: folderName(f), sub: "as a new note in this folder", folder: f }));
  const ns = notes.map((n): Row => ({ t: { kind: "note", id: n.id, title: n.title }, label: listName(n), sub: `add to the end · ${folderName(n.folder)}`, folder: n.folder }));
  let out: Row[];
  if (!q) {
    const all = [day, ...fs, ...ns];
    const s = (r: Row) => score(used[keyOf(r.t)]);
    // Learned places first; the rest keep their order (folders, then recent notes).
    out = [...all.filter((r) => s(r) > 0).sort((a, b) => s(b) - s(a)), ...all.filter((r) => s(r) === 0)];
  } else {
    out = [...("today's page journal day".includes(q) || q.startsWith("tod") ? [day] : []), ...fs.slice(0, 6), ...ns];
  }
  const exact = folders.some((f) => f.toLowerCase() === q);
  if (q && !exact) out.push({ t: { kind: "folder", folder: typed.trim() }, label: `New folder “${typed.trim()}”`, sub: "made when the note is filed", folder: "" });
  return out;
}

/** Where the menu opens: under a point, or with `up` over it. */
export interface Anchor {
  x: number;
  y: number;
  up?: boolean;
}

/** Under the place in the title bar, for a key press: that is the word the move changes. */
function placeAnchor(): Anchor {
  const el = document.querySelector(".titlebar-place > *");
  const r = el?.getBoundingClientRect();
  // The button's words start 7 px inside it.
  return r ? { x: r.left + (el?.tagName === "BUTTON" ? 7 : 0), y: r.bottom + 4 } : { x: innerWidth / 2 - 150, y: 80 };
}

/** What a row says on its right, when its name alone does not say what happens. */
const sideOf = (r: Row) => (r.t.kind === "note" ? "add to its end" : "");
/** Today, the collections, notes, and last a new collection by the typed name. */
const groupOf = (r: Row) => (r.t.kind === "day" ? 0 : r.t.kind === "note" ? 2 : r.folder ? 1 : 3);
const HEIGHT = 380;

export default function Destination(p: {
  exclude?: number | number[];
  noDay?: boolean;
  /** What is being moved: a note's title, or how many. */
  what: string;
  /** The folder it is in now, which is not offered. */
  from?: string;
  anchor?: Anchor;
  onPick(t: Target): void;
  onClose(): void;
}) {
  let input!: HTMLInputElement;
  onMount(() => input.focus());
  const [q, setQ] = createSignal("");
  const [i, setI] = createSignal(0);
  const [folders] = createResource(async () => (await (await api()).noteFolders()).filter((f) => f.path !== "inbox" && !f.path.startsWith(".")));
  const [used] = createResource(filedCounts);
  const excluded = (id: number) => (Array.isArray(p.exclude) ? p.exclude.includes(id) : p.exclude === id);
  const [notes] = createResource(q, async (text): Promise<NoteSummary[]> =>
    text.trim() ? (await (await api()).findNotes(text, 12)).filter((n) => n.folder !== "inbox" && !excluded(n.id)) : [],
  );

  // The learned order is kept inside each group: the sort is stable.
  const rows = () => {
    const all = placeRows(
      q(),
      (folders() ?? []).map((f) => f.path),
      notes() ?? [],
      used() ?? {},
      q(),
    ).filter((r) => !(p.noDay && r.t.kind === "day") && !(r.t.kind === "folder" && p.from && r.t.folder === p.from));
    return all.sort((a, b) => groupOf(a) - groupOf(b));
  };

  const pick = (r: Row | undefined) => r && p.onPick(r.t);
  const key = (e: KeyboardEvent) => {
    const n = rows().length;
    const digit = Number(e.key);
    if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n") || (e.key === "Tab" && !e.shiftKey)) setI((i() + 1) % Math.max(1, n));
    else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p") || (e.key === "Tab" && e.shiftKey)) setI((i() + n - 1) % Math.max(1, n));
    else if (e.key === "Enter") pick(rows()[i()]);
    else if (e.key === "Escape") p.onClose();
    // With nothing typed, a number picks; once typing, digits are part of the name.
    else if (!q() && !e.ctrlKey && !e.altKey && digit >= 1 && digit <= Math.min(9, n)) pick(rows()[digit - 1]);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const show = () => queueMicrotask(() => document.querySelector(".dest .mini-row.on")?.scrollIntoView({ block: "nearest" }));

  // The words of the menu line up with the word it opens at.
  const spot = () => {
    const a = p.anchor ?? placeAnchor();
    const left = `${Math.max(12, Math.min(a.x - 18, innerWidth - 312))}px`;
    return a.up ? { left, bottom: `${innerHeight - a.y}px` } : { left, top: `${Math.max(12, Math.min(a.y, innerHeight - HEIGHT))}px` };
  };

  return (
    <div class="scrim-clear" onMouseDown={(e) => e.target === e.currentTarget && p.onClose()}>
      <div class="menu mini dest" style={spot()} role="dialog" aria-label={`Move ${p.what}`}>
        <input
          ref={input}
          class="mini-ask"
          aria-label={`Move ${p.what} to`}
          placeholder={Array.isArray(p.exclude) ? `Move ${p.what} to` : "Move to a collection, a note or today"}
          value={q()}
          onInput={(e) => {
            setQ(e.currentTarget.value);
            setI(0);
          }}
          onKeyDown={(e) => (key(e), show())}
        />
        <div class="mini-list">
          <For each={rows()}>
            {(r, k) => (
              <button type="button" class="mini-row" classList={{ on: k() === i() }} onMouseMove={() => setI(k())} onClick={() => p.onPick(r.t)}>
                <span class="mini-name">{r.t.kind === "day" ? "Today" : r.label}</span>
                <span class="mini-side">
                  {sideOf(r)}
                  {k() === i() ? " ↵" : ""}
                </span>
              </button>
            )}
          </For>
          <Show when={q().trim() && !rows().length}>
            <p class="mini-none">Nothing by that name.</p>
          </Show>
        </div>
      </div>
    </div>
  );
}
