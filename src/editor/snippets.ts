// `;sig` in any Petrel editor (main note, beside note, capture, scratch): triggers from every copyable collection
// (Prompts, Snippets, Templates, Commands, or any collection marked `copy: yes`).
// - Pressing Space (or Tab/Enter) after an exact `;trigger` with a single match auto-expands it in place.
// - When multiple `## heading` versions (or multiple items) share the trigger, the completion list stays open to pick.
// - `{{blanks}}` become fields filled in place (`Tab` to the next, `Esc` leaves them).

import {
  acceptCompletion,
  closeCompletion,
  completionStatus,
  snippet,
  startCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { Prec, type Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { api } from "../api";
import { fill } from "../blanks";
import {
  exactSnippets,
  isCopyFolder,
  matchSnippets,
  snippetsOf,
  template,
  type Snippet,
} from "../collection/snippetText";

let cache: { at: number; list: Snippet[] } | null = null;
let loading: Promise<Snippet[]> | null = null;

const MATCH_AT_CURSOR = /(?:^|[\s(]);([\p{L}\p{N}_-]+)$/u;
const COMPLETE_AT_CURSOR = /(?:^|[\s(]);[\p{L}\p{N}_-]*$/u;

/** All notes in every copyable collection and its subfolders. Kept half a minute unless invalidated. */
async function load(): Promise<Snippet[]> {
  if (cache && Date.now() - cache.at < 30_000) return cache.list;
  if (loading) return loading;
  loading = (async () => {
    const s = await api();
    const [{ folders }, faces] = await Promise.all([
      s.sidebarCounts(),
      s.topicFaces().catch(() => ({})),
    ]);
    const copyFolders = folders.filter((f) => isCopyFolder(f.path, faces));
    let list: Snippet[] = [];
    if (copyFolders.length) {
      const sums = (await Promise.all(copyFolders.map((f) => s.listNotes({ folder: f.path, limit: 200 })))).flat();
      const notes = sums.length ? await s.peekNotes(sums.map((n) => n.id)) : [];
      list = notes.flatMap((n) =>
        snippetsOf(n.title, n.body).map((entry) => ({
          ...entry,
          noteId: n.id,
          path: n.path,
          folder: n.folder,
        })),
      );
    }
    cache = { at: Date.now(), list };
    return list;
  })().finally(() => {
    loading = null;
  });
  return loading;
}

/** Pre-loads triggers in the background so Space auto-expand is synchronous on the first trigger. */
export function warmSnippets(): void {
  void load().catch(() => {});
}

/** Forget the list, so a trigger just written or a collection switched to "to copy" is seen at the next `;`. */
export function forgetSnippets(): void {
  cache = null;
}

function applySnippet(view: EditorView, s: Snippet, from: number, to: number): void {
  const t = template(s.body);
  if (t) {
    snippet(t)(view, null, from, to);
  } else {
    const text = fill(s.body, {});
    view.dispatch({
      changes: { from, to, insert: text },
      selection: { anchor: from + text.length },
      userEvent: "input.complete",
    });
  }
}

/** Finds a `;trigger` ending right at `pos`, returning its start offset and trigger text. */
function triggerBefore(view: EditorView, pos: number): { from: number; typed: string } | null {
  const line = view.state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  const m = MATCH_AT_CURSOR.exec(before);
  if (!m) return null;
  const typed = m[1];
  return { from: pos - typed.length - 1, typed };
}

/** Expands a unique exact `;trigger` at the cursor, or opens the completion menu when multiple versions match. */
function tryExpand(view: EditorView, pos: number): boolean {
  const hit = triggerBefore(view, pos);
  if (!hit) return false;
  const list = cache?.list;
  if (!list?.length) return false;
  const exact = exactSnippets(list, hit.typed);
  if (exact.length === 1) {
    closeCompletion(view);
    applySnippet(view, exact[0], hit.from, pos);
    return true;
  }
  if (exact.length > 1) {
    startCompletion(view);
    return true;
  }
  return false;
}

/**
 * Auto-expand extension for CodeMirror editors:
 * - Space after an exact `;trigger` with a single match expands it immediately; if multiple versions match, opens
 *   the completion list to pick from.
 * - Tab accepts the highlighted completion item, or triggers the same exact-match expand / picker.
 */
export const snippetAutoExpand: Extension = [
  EditorView.inputHandler.of((view, from, to, text) => {
    if (text !== " " || from !== to) return false;
    return tryExpand(view, from);
  }),
  Prec.high(
    keymap.of([
      {
        key: "Tab",
        run: (view) => {
          if (completionStatus(view.state) === "active" && acceptCompletion(view)) return true;
          const sel = view.state.selection.main;
          if (!sel.empty) return false;
          return tryExpand(view, sel.head);
        },
      },
    ]),
  ),
];

export async function snippetCompletions(ctx: CompletionContext): Promise<CompletionResult | null> {
  // A `;` at the start of a line or after a space, so "a;b" and "&nbsp;" are left alone.
  const m = ctx.matchBefore(COMPLETE_AT_CURSOR);
  if (!m) return null;
  const from = m.from + m.text.indexOf(";");
  const typed = ctx.state.sliceDoc(from + 1, ctx.pos);
  if (!typed && !ctx.explicit) return null;
  const list = await load().catch(() => [] as Snippet[]);
  if (ctx.aborted || !list.length) return null;
  const options: Completion[] = matchSnippets(list, typed)
    .slice(0, 16)
    .map((s, i) => ({
      label: s.version ? `${s.title}, ${s.version}` : s.title,
      detail: `;${s.trigger}`,
      type: "trigger",
      info: s.body.length > 160 ? `${s.body.slice(0, 160)}…` : s.body,
      boost: 99 - i,
      apply: (view, _c, f, to) => applySnippet(view, s, f, to),
    }));
  return options.length ? { from, options, filter: false } : null;
}
