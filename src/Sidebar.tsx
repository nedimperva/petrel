// The places, in the column on the left (Rail.tsx): find, today's page, the inbox and the open tasks, the pinned
// notes, then the collections, the ones to copy first. Words only: what a collection holds shows when it opens. A
// collection is managed right here: F2 or a double-click renames it, right-click (or ⋯) has the rest, and + beside
// the heading makes a new one. Docked beside the page on a wide window; on a narrow one it slides over and closes
// after a pick. Ctrl 0 shows or hides it.

import { createResource, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { api, errText, type NoteFolder, type NoteSummary } from "./api";
import FacePicker from "./library/FacePicker";
import { faces, loadFaces, saveFace } from "./library/Mark";
import { toCopy } from "./library/faces";
import { RailIcon } from "./Rail";
import { folderName, say } from "./ui";
import { keyLabel } from "./keys";

export type Place = "today" | "inbox" | "tasks" | `c:${string}` | null;

interface Data {
  folders: NoteFolder[];
  inbox: number;
  tasks: number;
  /** Pinned notes, under Today: the few pages you go back to every day. */
  pins: NoteSummary[];
}

async function load(): Promise<Data> {
  const s = await api();
  const [{ folders, inbox, tasks, loose }, pinned] = await Promise.all([s.sidebarCounts(), s.listNotes({ pinned: true, limit: 12 }).catch(() => [])]);
  const pins = pinned.filter((n) => !n.folder.startsWith("."));
  const shown = folders.filter((f) => f.path && f.path !== "inbox" && !f.path.startsWith("."));
  // Notes at the top of the folder are a collection of pages too: "Notes".
  if (loose) shown.unshift({ path: "", name: "Notes", depth: 0, count: loose });
  return { folders: shown, inbox, tasks, pins };
}

export default function Sidebar(p: {
  rev: number;
  /** Bumped when a note is pinned or unpinned from the page. */
  pinRev: number;
  /** The open note, to mark it among the pinned ones. */
  noteId: number | null;
  onNote(id: number): void;
  here: Place;
  docked: boolean;
  onFind(): void;
  onToday(): void;
  onInbox(): void;
  onTasks(): void;
  onCollection(folder: string): void;
  /** A collection was renamed or trashed: what is open may have moved. */
  onFolderChanged(from: string, to: string | null): void;
  onClose(): void;
}) {
  const [data, { refetch }] = createResource(() => `${p.rev}:${p.pinRev}`, load);
  const [renaming, setRenaming] = createSignal<string | null>(null);
  // Making a collection: at the top (`parent: null`) or inside one.
  const [making, setMaking] = createSignal<{ parent: string | null } | null>(null);
  const [menu, setMenu] = createSignal<{ folder: string; x: number; y: number; sure: boolean } | null>(null);
  const [facing, setFacing] = createSignal<string | null>(null);

  onMount(() => {
    void loadFaces();
    const away = (e: MouseEvent) => menu() && !(e.target as HTMLElement).closest(".side-menu") && setMenu(null);
    document.addEventListener("mousedown", away);
    onCleanup(() => document.removeEventListener("mousedown", away));
  });

  const tops = () => (data()?.folders ?? []).filter((f) => f.depth === 0);
  const kids = (top: string) => (top ? (data()?.folders ?? []).filter((f) => f.depth === 1 && f.path.startsWith(`${top}/`)) : []);
  const count = (path: string) =>
    (data()?.folders ?? []).filter((f) => f.path === path || (path !== "" && f.path.startsWith(`${path}/`))).reduce((a, f) => a + f.count, 0);
  // One list: the collections to copy first, then the pages.
  const shown = () => [...tops().filter((f) => toCopy(f.path, faces())), ...tops().filter((f) => !toCopy(f.path, faces()))];
  // One lit row: a pinned note that is open, else the place it is in.
  const pinHere = () => !!data()?.pins.some((n) => n.id === p.noteId);
  const lit = (place: Place) => p.here === place && !pinHere();
  const open = (folder: string) => p.here === `c:${folder}` || (p.here?.startsWith(`c:${folder}/`) ?? false);

  async function rename(folder: string, name: string) {
    setRenaming(null);
    const n = name.trim();
    if (!n || n === folderName(folder)) return;
    try {
      const to = await (await api()).renameFolder(folder, n);
      say(`Renamed to ${folderName(to)}`);
      p.onFolderChanged(folder, to);
      void refetch();
    } catch (e) {
      say(errText(e), { error: true });
    }
  }

  async function make(parent: string, name: string) {
    setMaking(null);
    const n = name.trim();
    if (!n) return;
    try {
      const made = await (await api()).createFolder(parent ? `${parent}/${n}` : n);
      void refetch();
      p.onCollection(made);
    } catch (e) {
      say(errText(e), { error: true });
    }
  }

  async function trash(folder: string) {
    setMenu(null);
    try {
      const k = await (await api()).trashFolder(folder);
      say(`${folderName(folder)} and its ${k} ${k === 1 ? "note" : "notes"} are in the trash in your folder`);
      p.onFolderChanged(folder, null);
      void refetch();
    } catch (e) {
      say(errText(e), { error: true });
    }
  }

  const setKind = async (folder: string, copy: "yes" | "no") => {
    const f = faces()[folder] ?? { color: "", mark: "" };
    await saveFace(folder, { color: f.color, mark: f.mark, copy }).catch((e) => say(errText(e), { error: true }));
  };

  const pick = (go: () => void) => () => {
    go();
    if (!p.docked) p.onClose();
  };

  const nameInput = (start: string, done: (v: string) => void, cancel: () => void, label: string) => (
    <input
      class="side-input"
      aria-label={label}
      value={start}
      placeholder={start ? "" : "Name"}
      ref={(el) => setTimeout(() => (el.focus(), el.select()))}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") done(e.currentTarget.value);
        else if (e.key === "Escape") cancel();
      }}
      onBlur={(e) => (e.currentTarget.value.trim() && e.currentTarget.value !== start ? done(e.currentTarget.value) : cancel())}
    />
  );

  const row = (f: NoteFolder, child = false) => (
    <>
      <Show
        when={renaming() !== f.path}
        fallback={
          <div class="side-row editing" classList={{ child }}>
            {nameInput(folderName(f.path), (v) => void rename(f.path, v), () => setRenaming(null), `Rename ${folderName(f.path)}`)}
          </div>
        }
      >
        <button
          type="button"
          class="side-row"
          classList={{ on: lit(`c:${f.path}`), child }}
          onClick={() => p.onCollection(f.path)}
          onDblClick={() => setRenaming(f.path)}
          onKeyDown={(e) => e.key === "F2" && (e.preventDefault(), setRenaming(f.path))}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu({ folder: f.path, x: e.clientX, y: e.clientY, sure: false });
          }}
          title="F2 renames · right-click for more"
        >
          <span class="side-name">{folderName(f.path)}</span>
          <span class="side-count">{count(f.path) || ""}</span>
          <span
            class="side-more"
            role="button"
            tabIndex={-1}
            aria-label={`More for ${folderName(f.path)}`}
            onClick={(e) => {
              e.stopPropagation();
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              setMenu({ folder: f.path, x: r.left, y: r.bottom + 4, sure: false });
            }}
          >
            ⋯
          </span>
        </button>
      </Show>
      <Show when={!child && (open(f.path) || making()?.parent === f.path)}>
        <For each={kids(f.path)}>{(k) => row(k, true)}</For>
        <Show when={making()?.parent === f.path}>
          <div class="side-row editing child">{nameInput("", (v) => void make(f.path, v), () => setMaking(null), `New collection inside ${folderName(f.path)}`)}</div>
        </Show>
      </Show>
    </>
  );

  return (
    <>
      <button type="button" class="rail-find" onClick={pick(p.onFind)}>
        <span>Find or ask</span>
        <span class="rail-key">{keyLabel("find")}</span>
      </button>

      <div class="side-scroll">
        <button type="button" class="side-row" classList={{ on: lit("today") }} onClick={pick(p.onToday)}>
          <span class="side-name">Today</span>
        </button>
        <button type="button" class="side-row" classList={{ on: lit("inbox") }} onClick={p.onInbox}>
          <span class="side-name">Inbox</span>
          <span class="side-count keep">{data()?.inbox || ""}</span>
        </button>
        <button type="button" class="side-row" classList={{ on: lit("tasks") }} onClick={p.onTasks}>
          <span class="side-name">Open tasks</span>
          <span class="side-count keep">{data()?.tasks || ""}</span>
        </button>

        <Show when={data()?.pins.length}>
          <div class="side-pins" role="group" aria-label="Pinned">
            <For each={data()?.pins}>
              {(n) => (
                <button type="button" class="side-row side-pin" classList={{ on: p.noteId === n.id }} onClick={pick(() => p.onNote(n.id))} title={`${n.title}, pinned. Unpin with p in its collection or from ${keyLabel("find")}.`}>
                  <span class="side-name">{n.title || "Untitled"}</span>
                </button>
              )}
            </For>
          </div>
        </Show>

        <div class="side-head">
          <span>Collections</span>
          <button type="button" class="icon-btn" title="New collection" aria-label="New collection" onClick={() => setMaking({ parent: null })}>
            {RailIcon.plus()}
          </button>
        </div>
        <Show when={making() && making()!.parent === null}>
          <div class="side-row editing">{nameInput("", (v) => void make("", v), () => setMaking(null), "New collection")}</div>
          <p class="side-hint">A collection is a folder. Enter makes it; pages or things to copy is in its ⋯ menu.</p>
        </Show>
        <For each={shown()}>{(f) => row(f)}</For>
      </div>

      <Show when={menu()}>
        {(m) => (
          <div class="side-menu menu" role="menu" aria-label={folderName(m().folder)} style={{ left: `${Math.min(m().x, innerWidth - 250)}px`, top: `${Math.min(m().y, innerHeight - 300)}px` }}>
            <button type="button" class="menu-item" role="menuitem" onClick={() => (setRenaming(m().folder), setMenu(null))}>
              <span>Rename</span>
              <span class="muted">F2</span>
            </button>
            <button type="button" class="menu-item" role="menuitem" onClick={() => (setFacing(m().folder.split("/")[0]), setMenu(null))}>
              <span>Colour and mark</span>
            </button>
            <Show when={!m().folder.includes("/")}>
              <div class="side-kind">
                <span class="muted small">Holds</span>
                <span class="seg">
                  <button type="button" classList={{ on: toCopy(m().folder, faces()) }} onClick={() => void setKind(m().folder, "yes")}>
                    To copy
                  </button>
                  <button type="button" classList={{ on: !toCopy(m().folder, faces()) }} onClick={() => void setKind(m().folder, "no")}>
                    Pages
                  </button>
                </span>
              </div>
            </Show>
            <Show when={!m().folder.includes("/")}>
              <button type="button" class="menu-item" role="menuitem" onClick={() => (setMaking({ parent: m().folder }), setMenu(null))}>
                <span>New collection inside</span>
              </button>
            </Show>
            <button type="button" class="menu-item" role="menuitem" onClick={() => (void api().then((s) => s.revealFolder(m().folder)).catch((e) => say(errText(e), { error: true })), setMenu(null))}>
              <span>Show in the folder</span>
            </button>
            <div class="menu-sep" />
            <button type="button" class="menu-item bad" role="menuitem" onClick={() => (m().sure ? void trash(m().folder) : setMenu({ ...m(), sure: true }))}>
              <span>{m().sure ? `Yes, move ${count(m().folder)} notes to the trash` : "Move to the trash…"}</span>
            </button>
          </div>
        )}
      </Show>
      <Show when={facing()}>{(top) => <FacePicker top={top()} onClose={() => setFacing(null)} />}</Show>
    </>
  );
}
