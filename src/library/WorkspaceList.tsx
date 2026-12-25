// The open list, in the column on the left where the places were: the inbox, a collection of pages, or one of things to
// copy. The page beside it stays where it was:
// - A page opens LIVE and EDITABLE beside this list.
// - A thing to copy opens with inline-editable `{{blanks}}`.
// - A capture opens with its filing tray.

import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import type { Conflict, NoteSummary } from "../api";
import { listName } from "../journal/days";
import { RailBack } from "../Rail";
import { agoShort, folderName, typing, undoLast } from "../ui";
import { keyLabel } from "../keys";
import type { LibraryData } from "./data";
import { toCopy } from "./faces";
import { faces, hueClass } from "./Mark";
import { subOf } from "./preview";
import { pruneSelection, rangeSelection, toggleSelection } from "./selection";
import { loadTasks, tasksOf } from "./openTasks";
import { firstWordsOf } from "./rowLine";
import { plainLine, plainText } from "../notes/plain";
import { withoutChords } from "../note/songs";

type Order = "default" | "az" | "tasks";

export default function WorkspaceList(p: {
  /** `"inbox"` or `"c:<folder>"`. */
  place: string;
  data: LibraryData | undefined;
  /** Currently selected note id in the right stage. */
  activeId: number | null;
  /** The note being settled beside the list, by its copy's id. */
  settling?: number | null;
  /** Paths snoozed until tomorrow in Inbox. */
  snoozed?: Set<string>;
  /** Shows it beside the list. `chosen`: with a click, not only passed on the way with the arrows. */
  onSelect(n: NoteSummary, chosen?: boolean): void;
  /** Enter on a page: write on it. */
  onEnter(n: NoteSummary): void;
  onNew(folder: string): void;
  /** The folder + makes a note in: the collection, or the one inside it that the list is narrowed to. */
  onFolder(folder: string): void;
  /** ‹: back to the places. */
  onBack(): void;
  onMoveMany(ns: NoteSummary[]): void;
  onPinMany(ns: NoteSummary[]): void;
  onCopyMany(ns: NoteSummary[]): void;
  onDeleteMany(ns: NoteSummary[]): void;
  onSettle(c: Conflict): void;
  onFace(top: string): void;
  onPin(n: NoteSummary): void;
  /** True when a modal or overlay has keyboard focus. */
  busy?: boolean;
}) {
  let filterInput!: HTMLInputElement;
  let rowsEl: HTMLDivElement | undefined;
  const [q, setQ] = createSignal("");
  const [sub, setSub] = createSignal("");
  const [order, setOrder] = createSignal<Order>("default");
  const [selected, setSelected] = createSignal<Set<number>>(new Set());
  const [anchor, setAnchor] = createSignal<number | null>(null);

  const isInbox = () => p.place === "inbox";
  const folder = () => (p.place.startsWith("c:") ? p.place.slice(2) : "");
  const isCopy = () => !isInbox() && toCopy(folder(), faces());
  const title = () => (isInbox() ? "Inbox" : folderName(folder()));

  createEffect(on(() => p.data, () => void loadTasks()));
  createEffect(
    on(
      () => p.place,
      () => {
        setQ("");
        setSub("");
        setOrder("default");
        setSelected(new Set<number>());
        setAnchor(null);
      },
    ),
  );

  const newIn = () => (sub() ? `${folder()}/${sub()}` : folder());
  createEffect(() => p.onFolder(newIn()));

  // One word that says the order, and changes it.
  const orders = (): Order[] => (isCopy() ? ["default", "az"] : ["default", "az", "tasks"]);
  const orderName = (o: Order) => (o === "az" ? "A–Z" : o === "tasks" ? "Open tasks" : isCopy() ? "Most used" : "Newest");
  const nextOrder = () => orders()[(orders().indexOf(order()) + 1) % orders().length];

  const raw = createMemo(() => {
    const all = p.data?.notes ?? [];
    if (isInbox()) {
      const sn = p.snoozed;
      return all.filter((n) => n.folder === "inbox" && !(sn && sn.has(n.path)));
    }
    const f = folder();
    return f === "" ? all.filter((n) => n.folder === "") : all.filter((n) => n.folder === f || n.folder.startsWith(`${f}/`));
  });

  const subfolders = createMemo(() => {
    if (isInbox() || !folder()) return [];
    const seen = new Set<string>();
    for (const n of raw()) {
      const s = subOf(n.folder, folder());
      if (s) seen.add(s);
    }
    return [...seen].sort((a, b) => a.localeCompare(b));
  });

  const uses = (n: NoteSummary) => p.data?.copies[n.path] ?? 0;
  const trigger = (n: NoteSummary) => (p.data?.triggers[n.id] ? `;${p.data.triggers[n.id]}` : "");

  const items = createMemo(() => {
    const words = q().toLowerCase().split(/\s+/).filter(Boolean);
    const activeSub = sub();
    let ns = raw().filter((n) => {
      if (activeSub && subOf(n.folder, folder()) !== activeSub) return false;
      return words.every((w) => `${n.title} ${n.folder} ${n.preview} ${n.tags.join(" ")}`.toLowerCase().includes(w));
    });
    if (order() === "tasks") ns = ns.filter((n) => !!tasksOf(n.id));
    const pin = (a: NoteSummary, b: NoteSummary) => Number(b.pinned) - Number(a.pinned);
    if (order() === "az") return [...ns].sort((a, b) => a.title.localeCompare(b.title));
    if (isCopy()) return [...ns].sort((a, b) => pin(a, b) || uses(b) - uses(a) || b.modifiedAt - a.modifiedAt);
    return [...ns].sort((a, b) => pin(a, b) || b.modifiedAt - a.modifiedAt);
  });

  createEffect(() => {
    const cur = selected();
    if (cur.size) {
      const next = pruneSelection(cur, items().map((n) => n.id));
      if (next.size !== cur.size) setSelected(next);
    }
  });

  const selectedItems = createMemo(() => items().filter((n) => selected().has(n.id)));
  const inSelect = () => selected().size > 0;
  const conflicts = () => (isInbox() && !q() ? (p.data?.conflicts ?? []) : []);

  const toggleItem = (id: number, shift = false) => {
    const ids = items().map((n) => n.id);
    setSelected(shift ? rangeSelection(selected(), ids, anchor(), id) : toggleSelection(selected(), id));
    setAnchor(id);
  };
  const clearSelect = () => (setSelected(new Set<number>()), setAnchor(null));

  const runBatch = (act: "move" | "pin" | "copy" | "delete") => {
    const list = selectedItems();
    if (!list.length) return;
    if (act === "move") p.onMoveMany(list);
    else if (act === "pin") p.onPinMany(list);
    else if (act === "copy") p.onCopyMany(list);
    else if (act === "delete") p.onDeleteMany(list);
    clearSelect();
  };

  const show = (row: string) => queueMicrotask(() => rowsEl?.querySelector(`[data-row="${row}"]`)?.scrollIntoView({ block: "nearest" }));

  function step(by: number, extend = false) {
    const list = items();
    // The notes to settle come after the captures, and the arrows reach them.
    const last = conflicts();
    const on = last.findIndex((c) => c.copy === p.settling);
    const idx = on >= 0 ? list.length + on : list.findIndex((n) => n.id === p.activeId);
    const to = Math.min(list.length + last.length - 1, Math.max(0, (idx < 0 ? 0 : idx) + by));
    if (to < 0 || to === idx) return;
    if (to >= list.length) {
      p.onSettle(last[to - list.length]);
      return show(`c${last[to - list.length].copy}`);
    }
    const next = list[to];
    p.onSelect(next);
    if (extend && idx >= 0 && idx < list.length) {
      const a = anchor() ?? list[idx].id;
      setAnchor(a);
      setSelected(rangeSelection(selected(), list.map((n) => n.id), a, next.id));
    }
    show(String(next.id));
  }

  const onKey = (e: KeyboardEvent) => {
    if (p.busy || e.altKey || document.querySelector(".scrim, .scrim-clear")) return;
    if (e.key === "Escape" && inSelect() && !typing(e)) {
      e.preventDefault();
      e.stopPropagation();
      clearSelect();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a" && !typing(e)) {
      const list = items();
      if (!list.length) return;
      e.preventDefault();
      e.stopPropagation();
      setSelected(new Set(list.map((n) => n.id)));
      return;
    }
    if (e.ctrlKey || e.metaKey) return;
    if (typing(e)) {
      if (e.target === filterInput && (e.key === "ArrowDown" || e.key === "Enter")) {
        e.preventDefault();
        filterInput.blur();
        if (items()[0]) p.onSelect(items()[0]);
      } else if (e.target === filterInput && e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setQ("");
        filterInput.blur();
      }
      return;
    }
    const cur = p.settling ? undefined : (items().find((n) => n.id === p.activeId) ?? items()[0]);
    switch (e.key) {
      case "ArrowDown":
      case "j":
        step(1, e.shiftKey);
        break;
      case "ArrowUp":
      case "k":
        step(-1, e.shiftKey);
        break;
      case "Enter":
        // A card and a capture take Enter themselves (Sheet.tsx); a button reached with Tab too.
        if (isInbox() || isCopy() || !cur || (e.target as HTMLElement | null)?.closest("button, a")) return;
        p.onEnter(cur);
        break;
      case "x":
        if (cur) toggleItem(cur.id, e.shiftKey);
        else return;
        break;
      case "m":
        if (inSelect()) runBatch("move");
        else return;
        break;
      case "p":
        if (inSelect()) runBatch("pin");
        else if (cur && !isInbox()) p.onPin(cur);
        else return;
        break;
      case "c":
        if (inSelect()) runBatch("copy");
        else return;
        break;
      case "d":
      case "Delete":
        if (inSelect()) runBatch("delete");
        else return;
        break;
      case "t":
        if (!isInbox() && folder()) p.onFace(folder().split("/")[0]);
        else return;
        break;
      case "n":
        if (!isInbox()) p.onNew(newIn());
        else return;
        break;
      case "/":
        filterInput.focus();
        break;
      case "z":
        if (!undoLast()) return;
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  onMount(() => document.addEventListener("keydown", onKey));
  onCleanup(() => document.removeEventListener("keydown", onKey));

  return (
    <section class={`ws-list ${hueClass(folder() || "inbox")}`} aria-label={title()}>
      <label class="rail-find">
        <input ref={filterInput} placeholder={`Find in ${title()}`} aria-label={`Find in ${title()}`} value={q()} onInput={(e) => setQ(e.currentTarget.value)} />
        <span class="rail-key">/</span>
      </label>

      <div class="ws-list-head">
        <RailBack name={title()} onBack={p.onBack} />
        <Show when={!isInbox()}>
          <button type="button" class="rail-sort" title={`Shown: ${orderName(order())}. Click for ${orderName(nextOrder())}.`} onClick={() => setOrder(nextOrder())}>
            {orderName(order())}
          </button>
        </Show>
      </div>

      <Show when={subfolders().length}>
        <div class="ws-subs" role="group" aria-label="Collections inside">
          <button type="button" classList={{ on: !sub() }} aria-pressed={!sub()} onClick={() => setSub("")}>All</button>
          <For each={subfolders()}>
            {(s) => (
              <button type="button" classList={{ on: sub() === s }} aria-pressed={sub() === s} onClick={() => setSub(s)}>
                {folderName(s)}
              </button>
            )}
          </For>
        </div>
      </Show>

      <div class="ws-list-rows" classList={{ selecting: inSelect() }} ref={rowsEl}>
        <For each={items()}>
          {(n) => {
            const isSel = () => selected().has(n.id);
            const subName = () => (!isInbox() && folder() ? subOf(n.folder, folder()) : "");
            const vCount = () => p.data?.versions[n.id] ?? 0;
            // What is most useful to know before opening it: what is still to do, else how it starts.
            const says = () => {
              if (isCopy()) return vCount() > 1 ? `${vCount()} versions` : "";
              const open = tasksOf(n.id);
              return open ? `${open.count} open: ${plainLine(open.first)}` : firstWordsOf(plainText(withoutChords(n.preview, n.folder)), n.title);
            };
            const under = () => [subName() && !sub() ? folderName(subName()) : "", says()].filter(Boolean).join(" · ");
            return (
              <div
                class="ws-row"
                classList={{ on: p.activeId === n.id, picked: isSel() }}
                data-row={n.id}
                title={isCopy() && uses(n) ? `Copied ${uses(n)} ${uses(n) === 1 ? "time" : "times"}` : undefined}
                onClick={(e) => {
                  if (inSelect() || e.shiftKey) toggleItem(n.id, e.shiftKey);
                  else p.onSelect(n, true);
                }}
              >
                <div class="ws-row-top">
                  {/* A capture is its words: up to two lines of them, ending where a line ends. */}
                  <span class="ws-row-title" classList={{ capture: isInbox() }}>{isInbox() ? n.preview.replace(/\s+/g, " ").trim() || n.title : listName(n)}</span>
                  <span class="ws-row-meta">
                    <Show when={n.pinned}>
                      <svg class="ws-row-pin" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="Pinned">
                        <path d="M9 4h6l-1 6 3 3H7l3-3-1-6zM12 13v7" />
                      </svg>
                    </Show>
                    {/* A thing to copy without a trigger still has a line for the circle to stand on. */}
                    <span classList={{ trigger: isCopy() }}>{isCopy() ? trigger(n) || "\u200b" : agoShort(n.modifiedAt)}</span>
                    {/* Beside the age, on the row you point at, so a list you only read has no empty slot for it. */}
                    <button
                      type="button"
                      class="sel-check"
                      classList={{ on: isSel() }}
                      aria-label={isSel() ? `Let go of ${listName(n)}` : `Pick ${listName(n)}`}
                      title={isSel() ? undefined : "Pick it, to move or copy several at once"}
                      onClick={(e) => (e.stopPropagation(), toggleItem(n.id, e.shiftKey))}
                    >
                      {/* Never empty: without a letter in it the row would line up on the circle's edge. */}
                      {isSel() ? "✓" : "\u200b"}
                    </button>
                  </span>
                </div>
                <Show when={!isInbox() && under()}>
                  <span class="ws-row-sub">{under()}</span>
                </Show>
              </div>
            );
          }}
        </For>

        <For each={conflicts()}>
          {(c) => (
            <button type="button" class="ws-row" classList={{ on: p.settling === c.copy }} data-row={`c${c.copy}`} onClick={() => p.onSettle(c)}>
              <span class="ws-row-top">
                <span class="ws-row-title">{c.title}</span>
                <span class="ws-row-meta to-settle">to settle</span>
              </span>
              <span class="ws-row-sub">Changed in two places</span>
            </button>
          )}
        </For>

        <Show when={p.data && !items().length && !conflicts().length}>
          <p class="muted pad">
            {q() || order() === "tasks" || sub()
              ? "Nothing matches."
              : isInbox()
                ? `Inbox zero. Captures from ${keyLabel("capture")} land here.`
                : `Nothing in ${title()} yet.`}
          </p>
        </Show>
      </div>

      <Show when={inSelect()}>
        <footer class="ws-batch-bar" role="region" aria-label="Selection actions">
          <b>{selected().size}</b>
          <button type="button" onClick={() => runBatch("move")}>Move</button>
          <Show when={!isInbox()}>
            <button type="button" onClick={() => runBatch("pin")}>Pin</button>
          </Show>
          <button type="button" onClick={() => runBatch("copy")}>Copy</button>
          <button type="button" class="bad" onClick={() => runBatch("delete")}>Delete</button>
          <span class="grow" />
          <button type="button" onClick={clearSelect}>Esc</button>
        </footer>
      </Show>
    </section>
  );
}
