// A note beside: a second page on the right of the one you write in (Ctrl Shift Enter, or Shift Enter on a [[link]]),
// with a thin line between. It is read until you click into it, so a stray key never lands in the wrong note; then it
// saves like the page does. One at a time; Esc closes it. Its place is in the title bar, over it. The same note is
// never open on both sides (two savers would make conflict copies of each other).

import { createEffect, createSignal, on, onCleanup, onMount, Show } from "solid-js";
import { api, errText, type Note } from "../api";
import { createEditor, type EditorHandle } from "../editor/editor";
import { chordExtensions } from "../editor/chords";
import { cleanPaste } from "../editor/paste";
import { pictureExtensions } from "../editor/pictures";
import { forgetSnippets, snippetAutoExpand, snippetCompletions, warmSnippets } from "../editor/snippets";
import { dayTitle, isDayNote } from "../journal/days";
import { dayExtensions } from "../journal/stamps";
import { linkExtensions } from "../notes/links";
import { createNoteSaver, flushBeforeLeaving, type SaveState } from "../notes/saver";
import { prefs } from "../settings/prefs";
import { folderName, say } from "../ui";

export interface BesideHandle {
  flush(): Promise<boolean>;
  dirty(): boolean;
  id(): number;
}

export default function Beside(p: {
  id: number;
  onClose(): void;
  /** Make it the main note. */
  onSwap(id: number): void;
  /** A link followed inside it opens in its place. */
  onFollow(id: number): void;
  /** Where it is, for the title bar. */
  onPlace(place: string): void;
  ref(h: BesideHandle): void;
}) {
  let host!: HTMLDivElement;
  let editor: EditorHandle | undefined;
  const [note, setNote] = createSignal<Note | null>(null);
  const [save, setSave] = createSignal<SaveState>("saved");
  const [editing, setEditing] = createSignal(false);
  const saver = createNoteSaver({
    store: api,
    editor: () => editor,
    note,
    setNote,
    setSave: (s) => {
      setSave(s);
      if (s === "saved") forgetSnippets();
    },
    fresh: () => ({ folder: note()?.folder ?? "", title: note()?.title ?? "Untitled" }),
    conflict: (path) => say(`This note was also changed elsewhere. That copy is kept as ${path}.`, { error: true }),
  });

  const load = async (id: number) => {
    if (!(await flushBeforeLeaving(saver, () => say("Could not save the note. It is still open; try again.", { error: true })))) return;
    try {
      const n = await (await api()).openNote(id);
      // Loading focuses the editor; the main note keeps the focus.
      const had = document.activeElement as HTMLElement | null;
      saver.load(n);
      editor?.setReading(true);
      setEditing(false);
      editor?.view.contentDOM.blur();
      if (had && had !== document.body && !host.contains(had)) had.focus();
    } catch (e) {
      say(errText(e), { error: true });
      p.onClose();
    }
  };

  onMount(() => {
    warmSnippets();
    editor = createEditor(host, () => saver.changed(), { placeholder: "" });
    editor.setExtra([
      cleanPaste(() => say("Pasted as Markdown. Ctrl Z for plain text.")),
      pictureExtensions(() => note()?.folder ?? ""),
      dayExtensions(() => false),
      chordExtensions(() => note()?.folder ?? ""),
      snippetAutoExpand,
      linkExtensions({
        more: [snippetCompletions],
        open: async (inner) => {
          const r = await (await api()).resolveLink(inner);
          if (r.kind === "note") p.onFollow(r.id);
        },
        resolve: async (inner) => (await api()).resolveLink(inner),
        preview: async (r) => {
          if (r.kind !== "note") return null;
          const n = await (await api()).peekNote(r.id);
          return { title: n.title, where: folderName(n.folder), text: n.body.slice(0, 280) };
        },
        targets: async (text) => (await api()).linkTargets(text, 12),
      }),
    ]);
    editor.setReading(true);
    editor.setQuietMarks(prefs().quietMarks);
    p.ref({ flush: () => saver.flush(), dirty: () => saver.dirty(), id: () => p.id });
    void load(p.id);
  });
  onCleanup(() => {
    void saver.flush();
    editor?.destroy();
  });

  // Another note sent beside: load it in place.
  createEffect(on(() => p.id, (id) => void load(id), { defer: true }));

  const name = () => {
    const n = note();
    return !n ? "" : isDayNote(n.folder, n.title) ? dayTitle(n.title) : n.title;
  };
  createEffect(() => note() && p.onPlace(folderName(note()!.folder)));

  return (
    <aside class="beside" classList={{ editing: editing(), "day-page": !!note() && isDayNote(note()!.folder, note()!.title) }} aria-label="A note beside">
      <div class="beside-page">
        <h1 class="beside-title">{name()}</h1>
        <div
          class="writer"
          ref={host}
          onMouseDown={(e) => {
            // A click on a link follows it, as it does while reading. Anywhere else it is to write there.
            if (editing() || e.button !== 0 || (e.target as HTMLElement).closest(".cm-wikilink")) return;
            setEditing(true);
            editor?.setReading(false);
            // Turning into a field takes the focus off it; the caret is already where the click was.
            setTimeout(() => editor?.view.focus());
          }}
        />
      </div>
      <footer class="page-foot">
        <button type="button" class="act" title="Write in this one, and put the other beside it" onClick={() => p.onSwap(p.id)}>
          <span class="act-name">Open here</span>
        </button>
        <span class="grow" />
        <Show when={editing()}>
          <span>{{ saved: "Saved", dirty: "Editing", saving: "Saving…", error: "Not saved" }[save()]}</span>
        </Show>
      </footer>
    </aside>
  );
}
