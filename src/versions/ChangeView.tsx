// The page with a change on it: the text as the page draws it, with the words that go struck through and the words
// that come in green. It stands in the place of the page's own editor while Claude's rewrite, an earlier text or the
// other side of a conflict is looked at, and is an editor of its own: what it shows is two texts woven together, which
// must never reach the note's file.

import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";
import { createEffect, on, onCleanup, onMount, type JSX } from "solid-js";
import { api } from "../api";
import { chordExtensions } from "../editor/chords";
import { createEditor, type EditorHandle } from "../editor/editor";
import { pictureExtensions } from "../editor/pictures";
import { dayExtensions } from "../journal/stamps";
import { linkExtensions } from "../notes/links";
import type { Changes } from "./diff";

export interface Shown extends Changes {
  /** The words Claude is working on, before there is anything to show. */
  wait?: { from: number; to: number };
}

const gone = Decoration.mark({ class: "chg-del" });
const come = Decoration.mark({ class: "chg-add" });
/** New words right after the ones they replace need a little air: the space belongs to neither. */
const comeAfter = Decoration.mark({ class: "chg-add chg-after" });
const waiting = Decoration.mark({ class: "chg-wait" });

const setMarks = StateEffect.define<Shown>();
const marks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(v, tr) {
    for (const e of tr.effects) {
      if (!e.is(setMarks)) continue;
      const c = e.value;
      const all = c.marks.map((m, k) => {
        const after = m.kind === "add" && c.marks[k - 1]?.to === m.from;
        return (m.kind === "del" ? gone : after ? comeAfter : come).range(m.from, m.to);
      });
      if (c.wait && c.wait.to > c.wait.from) all.push(waiting.range(c.wait.from, c.wait.to));
      return Decoration.set(all, true);
    }
    return v;
  },
  provide: (f) => EditorView.decorations.from(f),
});

export default function ChangeView(p: { shown: Shown; folder: string; /** Changes when another text is looked at: its first change is scrolled to. */ of?: unknown }) {
  let host!: HTMLDivElement;
  let editor: EditorHandle | undefined;

  const show = () => {
    if (!editor) return;
    editor.load(p.shown.text, 0, false);
    editor.view.dispatch({ effects: setMarks.of(p.shown) });
  };
  /** The first change, when it is not on the screen. The page's title stays when there is room for both. */
  const find = () => {
    const first = p.shown.marks[0]?.from ?? p.shown.wait?.from;
    const box = host.closest<HTMLElement>(".page-main");
    if (first === undefined || !editor || !box) return;
    requestAnimationFrame(() => {
      const c = editor?.view.dom.isConnected ? editor.view.coordsAtPos(first) : null;
      const b = box.getBoundingClientRect();
      if (c && c.top >= b.top + 8 && c.bottom <= b.bottom - 40) return;
      if (c) box.scrollTop += c.top - b.top - b.height / 3;
      else editor?.view.dispatch({ effects: EditorView.scrollIntoView(first, { y: "center" }) });
    });
  };

  onMount(() => {
    editor = createEditor(host, () => {});
    editor.setExtra([
      marks,
      pictureExtensions(() => p.folder),
      dayExtensions(() => false),
      chordExtensions(() => p.folder),
      linkExtensions({
        open: () => {},
        resolve: async (inner) => (await api()).resolveLink(inner),
        preview: async () => null,
        targets: async () => [],
      }),
    ]);
    editor.setReading(true);
    show();
    find();
    editor.view.contentDOM.focus({ preventScroll: true });
  });
  createEffect(on(() => p.shown, show, { defer: true }));
  createEffect(on(() => p.of, find, { defer: true }));
  onCleanup(() => editor?.destroy());

  return <div class="writer change-view" ref={host} />;
}

/** The line under a change: what Enter does, the other keys, and in words what would happen. */
export function ChangeFoot(p: { main?: string; onMain?(): void; children?: JSX.Element; says?: JSX.Element; bad?: boolean }) {
  return (
    <footer class="page-foot change-foot">
      {p.main && (
        <button type="button" class="btn primary main-act" onClick={() => p.onMain?.()}>
          {p.main} <span class="main-key">↵</span>
        </button>
      )}
      {p.children}
      <span class="grow" />
      <span class="change-says" classList={{ bad: !!p.bad }} role="status">
        {p.says}
      </span>
    </footer>
  );
}
