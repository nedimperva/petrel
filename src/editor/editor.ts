// CodeMirror 6 setup for the draft editor. One function makes a view; the caller owns it. Everything that is
// a product decision (what keys do, what Markdown looks like) lives here, not in App.tsx.

import { EditorState, Compartment, type Extension, RangeSetBuilder } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  placeholder,
  drawSelection,
  highlightActiveLine,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import { history } from "@codemirror/commands";
import { search } from "@codemirror/search";
import { stockKeys } from "./stockKeys";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxHighlighting, syntaxTree, HighlightStyle } from "@codemirror/language";
import type { SyntaxNode } from "@lezer/common";
import { tags } from "@lezer/highlight";
import { insertLink, toggleBold, toggleItalic, toggleList, toggleTask } from "./commands";
import { taskExtensions } from "./tasks";
import { findBar } from "./findBar";
import { blocks, quietMarks } from "./marks";
import { reading } from "./reading";

export interface EditorHandle {
  view: EditorView;
  /** Replaces the whole text without adding to history; used when switching notes. `focus` is false when it opens
   * beside a list, which has the keys. */
  load(text: string, cursor: number, focus?: boolean): void;
  text(): string;
  cursor(): number;
  /** The main selection, in UTF-16 offsets. */
  selection(): { anchor: number; head: number };
  select(anchor: number, head: number): void;
  /** While an action that may change the text runs, typing would be lost when its result loads. */
  setReadOnly(on: boolean): void;
  /** Adds text at the end (or start) as an edit: undoable, and saved like typing. */
  insert(text: string, atStart: boolean): void;
  /** Focus mode: everything but the paragraph being written is dimmed. */
  setFocusMode(on: boolean): void;
  /** Typewriter scrolling: the line being typed stays in the middle of the window. */
  setTypewriter(on: boolean): void;
  /** Markdown's marks hide on every line but the one being edited. */
  setQuietMarks(on: boolean): void;
  /** Reading: the same page with no cursor and no marks, where nothing is typed. */
  setReading(on: boolean): void;
  /** Extensions loaded after the editor is up (links), so they cost nothing on the way to the first keystroke. */
  setExtra(ext: Extension): void;
  destroy(): void;
}

const dim = Decoration.line({ class: "cm-dim" });

/** The lines of the paragraph around `pos`: up and down to the nearest blank line. */
export function paragraphAt(state: EditorState, pos: number): { from: number; to: number } {
  const doc = state.doc;
  const here = doc.lineAt(pos);
  if (!here.text.trim()) return { from: here.number, to: here.number };
  let from = here.number;
  let to = here.number;
  while (from > 1 && doc.line(from - 1).text.trim()) from--;
  while (to < doc.lines && doc.line(to + 1).text.trim()) to++;
  return { from, to };
}

/** Dims the visible lines outside the cursor's paragraph. Only visible lines, so a long draft costs nothing. */
const focusDim = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet || u.viewportChanged) this.decorations = this.build(u.view);
    }
    build(view: EditorView): DecorationSet {
      const b = new RangeSetBuilder<Decoration>();
      const { from, to } = paragraphAt(view.state, view.state.selection.main.head);
      for (const r of view.visibleRanges) {
        for (let pos = r.from; pos <= r.to; ) {
          const line = view.state.doc.lineAt(pos);
          if (line.number < from || line.number > to) b.add(line.from, line.from, dim);
          pos = line.to + 1;
        }
      }
      return b.finish();
    }
  },
  { decorations: (v) => v.decorations },
);

/** After each edit or move, scroll so the cursor's line sits mid-window. Next frame: not inside an update. */
// Typewriter scrolling: the line being typed sits about a third of the way down, as on paper in a typewriter.
// Only typing and the keys move it; a click never scrolls the page under the mouse. The space under the text
// lets the last line reach that height too.
const typewriterScroll = [
  EditorView.updateListener.of((u) => {
    if (!u.docChanged && !u.selectionSet) return;
    if (u.transactions.some((t) => t.isUserEvent("select.pointer"))) return;
    const view = u.view;
    requestAnimationFrame(() => {
      if (!view.dom.isConnected) return;
      const margin = Math.round(innerHeight * 0.36);
      view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: "start", yMargin: margin }) });
    });
  }),
  EditorView.editorAttributes.of({ class: "cm-typewriter" }),
];

// A blank line between paragraphs is drawn half as tall, as the space between paragraphs in a book: short
// paragraphs sit together instead of floating apart. Not inside code blocks, where a blank line is content.
const blankLine = Decoration.line({ class: "cm-blank" });
const blankLines = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged) this.decorations = this.build(u.view);
    }
    build(view: EditorView): DecorationSet {
      const b = new RangeSetBuilder<Decoration>();
      const tree = syntaxTree(view.state);
      for (const r of view.visibleRanges) {
        for (let pos = r.from; pos <= r.to; ) {
          const line = view.state.doc.lineAt(pos);
          if (!line.text.trim() && line.number > 1) {
            let inCode = false;
            for (let n: SyntaxNode | null = tree.resolveInner(line.from, 1); n; n = n.parent) {
              if (n.name === "FencedCode" || n.name === "CodeBlock") {
                inCode = true;
                break;
              }
            }
            if (!inCode) b.add(line.from, line.from, blankLine);
          }
          pos = line.to + 1;
        }
      }
      return b.finish();
    }
  },
  { decorations: (v) => v.decorations },
);

// Headings are heavier, not bigger: the first line is the title whether or not it starts with '#'.
const markdownHighlight = HighlightStyle.define([
  { tag: tags.heading, fontWeight: "650", color: "var(--ink)" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strong, fontWeight: "600" },
  { tag: tags.strikethrough, textDecoration: "line-through", color: "var(--faint)" },
  { tag: tags.link, color: "var(--accent)" },
  { tag: tags.url, color: "var(--accent)" },
  { tag: tags.monospace, fontFamily: "var(--font-mono)" },
  { tag: tags.quote, color: "var(--ink-2)" },
  // The marks (#, **, >, `) stay quiet so the text reads as text: light and thin, even inside a heading.
  { tag: tags.processingInstruction, color: "var(--faint)", fontWeight: "400" },
  { tag: tags.meta, color: "var(--faint)" },
  { tag: tags.contentSeparator, color: "var(--faint)" },
]);

const theme = EditorView.theme({
  "&": { height: "100%", fontSize: "var(--editor-size, 14px)", color: "var(--ink)", backgroundColor: "transparent" },
  ".cm-scroller": {
    fontFamily: "var(--editor-font, var(--font-ui))",
    lineHeight: "var(--editor-leading, 1.55)",
    padding: "var(--editor-top, var(--s-5)) 0 var(--s-6)",
  },
  ".cm-content": {
    maxWidth: "var(--editor-max)",
    margin: "0 auto",
    padding: "0 var(--s-5)",
    caretColor: "var(--accent)",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-line": { padding: "0" },
  ".cm-activeLine": { backgroundColor: "transparent" },
  ".cm-cursor": { borderLeftColor: "var(--accent)", borderLeftWidth: "2px" },
  // As long as the editor's own rule, or its pale violet wins while you write: on dark paper the words were gone in it.
  ".cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground": { backgroundColor: "var(--accent-soft)" },
  ".cm-placeholder": { color: "var(--faint)", fontStyle: "normal" },
  ".cm-panels": { backgroundColor: "var(--sunk)", color: "var(--ink-2)", borderColor: "var(--line)" },
  ".cm-panels-top": { borderBottom: "1px solid var(--line)" },
  ".cm-searchMatch": { backgroundColor: "var(--mark)" },
  ".cm-searchMatch-selected": { backgroundColor: "var(--accent-soft)" },
  ".cm-textfield, .cm-button": { font: "inherit", fontSize: "12px" },
  ".cm-dim": { opacity: "0.35", transition: "opacity var(--d-base) var(--ease)" },
});

export function createEditor(
  parent: HTMLElement,
  onChange: () => void,
  o: { placeholder?: string } = {},
): EditorHandle {
  const wrap = new Compartment();
  const extra = new Compartment();
  let extraExt: Extension = [];
  const readOnly = new Compartment();
  const focus = new Compartment();
  const typewriter = new Compartment();
  const modes = { focus: false, typewriter: false, marks: false, reading: false };
  const marks = new Compartment();
  const read = new Compartment();
  /** The modes as they are now. Reading hides the marks whatever the setting, and fades and moves nothing. */
  const configured = () => [
    focus.reconfigure(modes.focus && !modes.reading ? focusDim : []),
    typewriter.reconfigure(modes.typewriter && !modes.reading ? typewriterScroll : []),
    marks.reconfigure(modes.marks || modes.reading ? quietMarks : []),
    read.reconfigure(modes.reading ? reading : []),
  ];
  const state = EditorState.create({
    doc: "",
    extensions: [
      history(),
      drawSelection(),
      highlightActiveLine(),
      wrap.of(EditorView.lineWrapping),
      readOnly.of(EditorState.readOnly.of(false)),
      focus.of([]),
      typewriter.of([]),
      marks.of([]),
      read.of([]),
      blocks,
      blankLines,
      extra.of([]),
      markdown({ base: markdownLanguage }),
      syntaxHighlighting(markdownHighlight),
      taskExtensions,
      placeholder(o.placeholder ?? "Start writing. It saves as you type."),
      search({ top: true, createPanel: findBar }),
      // Petrel's own keys first. Alt ↑/↓ (move line), Shift Alt ↓ (duplicate line) and Enter continuing lists
      // come with the defaults and the Markdown language.
      keymap.of([
        { key: "Mod-Shift-x", run: toggleTask },
        { key: "Mod-Shift-8", run: toggleList },
        { key: "Mod-b", run: toggleBold },
        { key: "Mod-i", run: toggleItalic },
        { key: "Mod-Shift-k", run: insertLink },
      ]),
      keymap.of(stockKeys),
      theme,
      EditorView.updateListener.of((u) => {
        if (u.docChanged) onChange();
      }),
    ],
  });
  const view = new EditorView({ state, parent });
  return {
    view,
    load(text, cursor, take = true) {
      const pos = Math.min(Math.max(0, cursor), text.length);
      // A fresh state from the original (empty) one keeps the extensions and empties the undo history, so
      // undo can't walk back into the previous draft.
      view.setState(state.update({ changes: { from: 0, to: 0, insert: text }, selection: { anchor: pos } }).state);
      // The fresh state has the starting configuration; keep the modes the person turned on.
      view.dispatch({
        effects: [...configured(), extra.reconfigure(extraExt)],
      });
      if (take) view.focus();
    },
    text: () => view.state.doc.toString(),
    cursor: () => view.state.selection.main.head,
    selection: () => ({ anchor: view.state.selection.main.anchor, head: view.state.selection.main.head }),
    select(anchor, head) {
      const len = view.state.doc.length;
      const clamp = (n: number) => Math.min(Math.max(0, n), len);
      view.dispatch({ selection: { anchor: clamp(anchor), head: clamp(head) }, scrollIntoView: true });
    },
    setReadOnly: (on) => view.dispatch({ effects: readOnly.reconfigure(EditorState.readOnly.of(on)) }),
    insert(text, atStart) {
      const doc = view.state.doc;
      const at = atStart ? 0 : doc.length;
      // One newline between the old text and the new, unless there is one already.
      const glue = doc.length === 0 ? "" : atStart ? (text.endsWith("\n") ? "" : "\n") : doc.sliceString(at - 1, at) === "\n" ? "" : "\n";
      const insert = atStart ? text + glue : glue + text;
      view.dispatch({ changes: { from: at, insert }, selection: { anchor: at + (atStart ? 0 : insert.length) }, scrollIntoView: true });
    },
    setFocusMode(on) {
      modes.focus = on;
      view.dispatch({ effects: configured() });
    },
    setTypewriter(on) {
      modes.typewriter = on;
      view.dispatch({ effects: configured() });
    },
    setQuietMarks(on) {
      modes.marks = on;
      view.dispatch({ effects: configured() });
    },
    setReading(on) {
      if (modes.reading === on) return;
      modes.reading = on;
      view.dispatch({ effects: configured() });
    },
    setExtra(ext) {
      extraExt = ext;
      view.dispatch({ effects: extra.reconfigure(ext) });
    },
    destroy: () => view.destroy(),
  };
}
