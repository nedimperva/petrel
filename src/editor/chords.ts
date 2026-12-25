// A song in the editor: chords sit over the word they belong to, while writing and while reading. The file keeps them
// as typed, in brackets or on a line above the words; the line the cursor is on shows them that way, to change.

import type { Extension, Range } from "@codemirror/state";
import { Decoration, type DecorationSet, type EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import { bracketChords, type Chord, chordLine, isSong, overWords } from "../note/songs";
import { isReading, readingChanged } from "./reading";

/** Past this, a note is not looked through for chords on every key. */
const LONGEST = 40_000;

/** A line of chords over the words below: the same words, unseen, give each chord its place. */
class ChordRow extends WidgetType {
  constructor(
    readonly chords: Chord[],
    readonly words: string,
  ) {
    super();
  }
  eq(o: ChordRow) {
    return o.words === this.words && o.chords.length === this.chords.length && o.chords.every((c, i) => c.at === this.chords[i].at && c.chord === this.chords[i].chord);
  }
  toDOM() {
    const row = document.createElement("span");
    row.className = "cm-chord-row";
    const cell = (words: string, chord = "") => {
      const c = document.createElement("span");
      c.className = "cm-chord-cell";
      const under = document.createElement("span");
      under.className = "cm-chord-under";
      under.textContent = words;
      under.setAttribute("aria-hidden", "true");
      c.append(under);
      if (chord) {
        const b = document.createElement("span");
        b.className = "cm-chord";
        b.textContent = chord;
        c.append(b);
      }
      row.append(c);
    };
    if (this.chords[0].at > 0) cell(this.words.slice(0, this.chords[0].at));
    this.chords.forEach((c, i) => {
      const next = this.chords[i + 1]?.at ?? Math.max(c.at, this.words.length);
      cell(this.words.slice(c.at, next).padEnd(next - c.at), c.chord);
    });
    return row;
  }
  ignoreEvent() {
    return false;
  }
}

/** A chord in brackets: over the letter after it, taking no room in the line. */
class ChordAbove extends WidgetType {
  constructor(readonly chord: string) {
    super();
  }
  eq(o: ChordAbove) {
    return o.chord === this.chord;
  }
  toDOM() {
    const at = document.createElement("span");
    at.className = "cm-chord-above";
    const b = document.createElement("span");
    b.className = "cm-chord";
    b.textContent = this.chord;
    at.append(b);
    return at;
  }
  ignoreEvent() {
    return false;
  }
}

const chordsLine = Decoration.line({ class: "cm-chords" });
const typedLine = Decoration.line({ class: "cm-chords-typed" });
const chordedLine = Decoration.line({ class: "cm-chorded" });

function build(view: EditorView, song: boolean): DecorationSet {
  if (!song) return Decoration.none;
  const { state } = view;
  const out: Range<Decoration>[] = [];
  const at = view.hasFocus && !isReading(state) ? state.doc.lineAt(state.selection.main.head).number : -1;
  for (const r of view.visibleRanges) {
    for (let pos = r.from; pos <= r.to; ) {
      const line = state.doc.lineAt(pos);
      pos = line.to + 1;
      const row = chordLine(line.text);
      if (row) {
        const below = line.number < state.doc.lines ? state.doc.line(line.number + 1).text : "";
        const words = below.trim() && !chordLine(below) ? below : "";
        if (line.number === at || !words) out.push(typedLine.range(line.from));
        else {
          out.push(chordsLine.range(line.from));
          out.push(Decoration.replace({ widget: new ChordRow(overWords(row, words), words) }).range(line.from, line.to));
        }
        continue;
      }
      const inside = bracketChords(line.text);
      if (!inside.length) continue;
      out.push(chordedLine.range(line.from));
      if (line.number === at) continue;
      for (const c of inside) out.push(Decoration.replace({ widget: new ChordAbove(c.chord) }).range(line.from + c.at, line.from + c.to));
    }
  }
  return Decoration.set(out, true);
}

/** `folder`: where the note is; in Songs one chord is enough to read it as a song. */
export function chordExtensions(folder: () => string): Extension {
  return ViewPlugin.fromClass(
    class {
      song: boolean;
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.song = this.read(view);
        this.decorations = build(view, this.song);
      }
      read(view: EditorView) {
        return view.state.doc.length < LONGEST && isSong(view.state.doc.toString(), folder());
      }
      update(u: ViewUpdate) {
        if (u.docChanged) this.song = this.read(u.view);
        if (u.docChanged || u.viewportChanged || u.selectionSet || u.focusChanged || readingChanged(u)) this.decorations = build(u.view, this.song);
      }
    },
    { decorations: (v) => v.decorations },
  );
}
