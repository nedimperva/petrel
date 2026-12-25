// Reading (Ctrl E): the same page, only it cannot be typed on. The editor stays where it is and draws every line as it
// draws the ones you are not on: no marks, no cursor, a click follows a link, and the arrows and Space move the page.

import { EditorState, type Extension, Prec } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";

/** Reading: no line is the one being edited, so all are drawn quietly. */
export const isReading = (state: EditorState) => !state.facet(EditorView.editable);

/** The page went from writing to reading, or back: what is drawn by the cursor's line is drawn again. */
export const readingChanged = (u: ViewUpdate) => isReading(u.startState) !== isReading(u.state);

/** What scrolls the page: the editor grows with its text, and the page around it moves. */
const scroller = (view: EditorView): HTMLElement => view.dom.closest<HTMLElement>(".page-main, .beside-page") ?? view.scrollDOM;

function scrollBy(view: EditorView, e: KeyboardEvent): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  const box = scroller(view);
  const page = box.clientHeight * 0.85;
  const by: Record<string, number> = {
    ArrowDown: 64,
    ArrowUp: -64,
    PageDown: page,
    PageUp: -page,
    " ": e.shiftKey ? -page : page,
    Home: -box.scrollHeight,
    End: box.scrollHeight,
  };
  const d = by[e.key];
  if (d === undefined) return false;
  box.scrollBy({ top: d });
  return true;
}

/** The address under a click: `[words](address)`, `<address>` or an address on its own. */
export function addressAt(state: EditorState, pos: number): string | null {
  for (let n = syntaxTree(state).resolveInner(pos, 0) as ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]> | null; n; n = n.parent) {
    const url = n.name === "URL" ? n : n.name === "Link" || n.name === "Autolink" ? n.getChild("URL") : null;
    if (!url) continue;
    const to = state.doc.sliceString(url.from, url.to);
    return /^(https?:\/\/|mailto:)/i.test(to) ? to : null;
  }
  return null;
}

/** Opens an address in the browser: a click on a link with a new window for its target, which the shell hands over. */
function openAddress(url: string) {
  const a = document.createElement("a");
  a.href = url;
  a.target = "_blank";
  a.rel = "noreferrer noopener";
  document.body.append(a);
  a.click();
  a.remove();
}

export const reading: Extension = [
  EditorView.editable.of(false),
  // First, or the editor's own "may be typed on" would win.
  Prec.highest(EditorState.readOnly.of(true)),
  EditorView.contentAttributes.of({ tabindex: "0" }),
  EditorView.editorAttributes.of({ class: "cm-reading" }),
  Prec.highest(
    EditorView.domEventHandlers({
      keydown: (e, view) => scrollBy(view, e),
      click(e, view) {
        if (!view.state.selection.main.empty) return false;
        const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
        const url = pos === null ? null : addressAt(view.state, pos);
        if (!url) return false;
        openAddress(url);
        return true;
      },
    }),
  ),
];
