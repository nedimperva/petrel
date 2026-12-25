// Triggers and snippets for copyable collections (Prompts, Snippets, Templates, Commands, or any collection marked
// `copy: yes` in `.petrel`). A `;trigger` on its own line names the trigger; otherwise the title in lower case
// without spaces is used as a fallback for autocomplete. Multi-version notes (`## headings`) can share one trigger
// at the top, give each `##` section its own `;trigger`, or combine both. Pure, for `node --test`.

// No imports: node runs the tests on this file as it is, and an import without its extension would not load.

export interface Snippet {
  trigger: string;
  /** True when the trigger came from an explicit `;trigger` line rather than the note's title. */
  explicit: boolean;
  /** Note-level explicit `;trigger` shared across versions when this version also has its own trigger. */
  groupTrigger?: string;
  title: string;
  /** The `## heading` name when this entry comes from a multi-version note. */
  version?: string;
  /** The text as written, without its `;trigger` line. */
  body: string;
  noteId?: number;
  path?: string;
  folder?: string;
}

const TRIGGER = /^;([\p{L}\p{N}_-]{1,24})\s*$/u;
const HEADING = /^##\s+(.+?)\s*#*\s*$/;
const FENCE = /^\s*(```|~~~)/;
const COPY_NAMES = /prompt|snippet|template|repl|command|signature|boilerplate|copy/i;

/** Whether a folder holds things to copy (same rule as src/library/faces.ts `toCopy`). */
export function isCopyFolder(folder: string, faces?: Record<string, { copy?: string }>): boolean {
  const top = folder.split("/")[0];
  if (!top || top === "inbox" || top === "journal") return false;
  const set = faces?.[top]?.copy;
  if (set === "yes") return true;
  if (set === "no") return false;
  return COPY_NAMES.test(top);
}

/** Lower-case alphanumeric slug from a title, used when no explicit `;trigger` line is present. */
function titleTrigger(title: string): string {
  return title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Finds and removes the first `;trigger` line outside fenced code blocks. */
function extractTrigger(lines: string[]): { trigger: string | null; lines: string[] } {
  let fence = false;
  for (let i = 0; i < lines.length; i++) {
    if (FENCE.test(lines[i])) {
      fence = !fence;
      continue;
    }
    if (fence) continue;
    const m = TRIGGER.exec(lines[i].trim());
    if (m) {
      const rest = lines.slice();
      rest.splice(i, 1);
      return { trigger: m[1].toLowerCase(), lines: rest };
    }
  }
  return { trigger: null, lines };
}

interface Section {
  name: string | null;
  lines: string[];
}

/** Splits lines into preamble + `## heading` sections, ignoring headings inside fenced code blocks. */
function splitSections(body: string): { heads: number; sections: Section[] } {
  const sections: Section[] = [];
  let name: string | null = null;
  let buf: string[] = [];
  let fence = false;
  let heads = 0;
  for (const line of body.replace(/\r\n?/g, "\n").split("\n")) {
    if (FENCE.test(line)) fence = !fence;
    const m = !fence && HEADING.exec(line);
    if (m) {
      sections.push({ name, lines: buf });
      name = m[1];
      buf = [];
      heads++;
    } else {
      buf.push(line);
    }
  }
  sections.push({ name, lines: buf });
  return { heads, sections };
}

function trimBlankLines(lines: string[]): string {
  return lines.join("\n").replace(/^\n+|\n+$/g, "");
}

/** Single-entry parser for a note (or the first version when multi-version). Kept for simple callers and tests. */
export function snippetOf(title: string, body: string): Snippet {
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  const { trigger, lines: rest } = extractTrigger(lines);
  return {
    trigger: trigger ?? titleTrigger(title),
    explicit: trigger !== null,
    title,
    body: trimBlankLines(rest),
  };
}

/**
 * All trigger entries from a copyable note.
 * - Fewer than two `## ` headings: one entry (explicit `;trigger` or title fallback).
 * - Two or more `## ` headings: one entry per version. A `;trigger` before the first `## ` applies to versions
 *   without their own; a `;trigger` inside a `## ` section overrides that version's trigger (and keeps the top-level
 *   explicit trigger as `groupTrigger` so typing the shared trigger still lists every version).
 */
export function snippetsOf(title: string, body: string): Snippet[] {
  const { heads, sections } = splitSections(body);
  if (heads < 2) {
    const one = snippetOf(title, body);
    return one.trigger && one.body ? [one] : [];
  }

  const preamble = sections[0];
  const pre = extractTrigger(preamble.lines);
  const noteTrigger = pre.trigger ?? titleTrigger(title);
  const noteExplicit = pre.trigger !== null;
  const out: Snippet[] = [];

  const preBody = trimBlankLines(pre.lines);
  if (preBody.trim() && noteTrigger) {
    out.push({ trigger: noteTrigger, explicit: noteExplicit, title, version: "First", body: preBody });
  }

  for (let i = 1; i < sections.length; i++) {
    const sec = sections[i];
    const ex = extractTrigger(sec.lines);
    const vBody = trimBlankLines(ex.lines);
    const vTrigger = ex.trigger ?? noteTrigger;
    const vExplicit = ex.trigger !== null || noteExplicit;
    if (!vBody || !vTrigger) continue;
    const entry: Snippet = {
      trigger: vTrigger,
      explicit: vExplicit,
      title,
      version: sec.name ?? "First",
      body: vBody,
    };
    if (ex.trigger !== null && noteExplicit && ex.trigger !== noteTrigger) {
      entry.groupTrigger = noteTrigger;
    }
    out.push(entry);
  }
  return out;
}

/** The `;trigger` written for a note, or for one of its versions. "" when none was: the one made from the title is a
 * help while typing, not something to learn. */
export function writtenTrigger(list: Snippet[], version?: string): string {
  const one = version ? list.find((s) => s.version === version) : list.length === 1 ? list[0] : undefined;
  if (one) return one.explicit ? one.trigger : "";
  const shared = list.find((s) => s.groupTrigger)?.groupTrigger;
  if (shared) return shared;
  return list.length && list.every((s) => s.explicit && s.trigger === list[0].trigger) ? list[0].trigger : "";
}

/** Exact trigger matches for auto-expansion. Explicit `;trigger` lines take precedence over title fallbacks. */
export function exactSnippets(list: Snippet[], typed: string): Snippet[] {
  const q = typed.toLowerCase();
  if (!q) return [];
  const hits = list.filter((s) => s.trigger === q || s.groupTrigger === q);
  const explicit = hits.filter((s) => s.explicit);
  return explicit.length ? explicit : hits;
}

/** Exact triggers first, then group triggers, then prefixes, then title/version words. */
export function matchSnippets(list: Snippet[], typed: string): Snippet[] {
  const q = typed.toLowerCase();
  const rank = (s: Snippet) => {
    if (s.trigger === q) return 0;
    if (s.groupTrigger === q) return 1;
    if (s.trigger.startsWith(q) || s.groupTrigger?.startsWith(q)) return 2;
    const words = `${s.title} ${s.version ?? ""}`.toLowerCase().split(/\s+/);
    if (words.some((w) => w.startsWith(q))) return 3;
    return -1;
  };
  return list
    .map((s) => [rank(s), s] as const)
    .filter(([r]) => r >= 0)
    .sort((a, b) => a[0] - b[0] || Number(b[1].explicit) - Number(a[1].explicit) || a[1].trigger.length - b[1].trigger.length)
    .map(([, s]) => s);
}

const BLANK = /(\\)?\{\{\s*([^{}|]+?)\s*(?:\|([^{}]*))?\}\}/g;

/**
 * The text as a CodeMirror snippet template: each blank a field named by its default (or its name), the same
 * blank twice one field. `{{today}}` is written out. Null when the text has `${` or `#{` of its own, which the
 * template would misread: then it goes in filled with its defaults instead.
 */
export function template(body: string, now = new Date()): string | null {
  if (/[#$]\{/.test(body)) return null;
  if (![...body.matchAll(BLANK)].some((m) => !m[1])) return null;
  // As in src/blanks.ts: a name, a default after `|`, or choices after `:` split by `/` (the first is shown).
  const first = new Map<string, string>();
  return `${body.replace(BLANK, (whole, esc: string | undefined, inner: string, dflt: string | undefined) => {
    if (esc) return whole.slice(1);
    const colon = inner.indexOf(":");
    const choices = colon > 0 ? inner.slice(colon + 1).split("/").map((c) => c.trim()).filter(Boolean) : [];
    const name = choices.length >= 2 ? inner.slice(0, colon).trim() : inner;
    if (name.toLowerCase() === "today" && dflt === undefined && choices.length < 2) return today(now);
    if (!first.has(name)) first.set(name, (dflt ?? choices[0] ?? "") || name);
    return `\${${first.get(name)!.replace(/[{}]/g, "")}}`;
  })}\${}`;
}

/** `{{today}}` as src/blanks.ts writes it: `19 November 2026`. */
function today(now: Date): string {
  return now.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
}

/** Removes `;trigger` lines (top-level and per `##` version) outside fenced code blocks. */
export function stripTriggers(body: string): string {
  const { heads, sections } = splitSections(body);
  if (heads < 2) {
    return trimBlankLines(extractTrigger(body.replace(/\r\n?/g, "\n").split("\n")).lines);
  }
  const out: string[] = [];
  const pre = trimBlankLines(extractTrigger(sections[0].lines).lines);
  if (pre.trim()) out.push(pre);
  for (let i = 1; i < sections.length; i++) {
    const sec = sections[i];
    const text = trimBlankLines(extractTrigger(sec.lines).lines);
    out.push(text ? `## ${sec.name}\n${text}` : `## ${sec.name}`);
  }
  return out.join("\n\n");
}

/** What copying a card gives: any copyable collection without its `;trigger` lines. */
export function copyBody(
  n: { folder: string; title: string; body: string },
  faces?: Record<string, { copy?: string }>,
): string {
  return (isCopyFolder(n.folder, faces) ? stripTriggers(n.body) : n.body).replace(/\n+$/, "");
}
