// What changed between two texts of a note, as one text to be shown on the page: the lines of both in reading order,
// with what goes and what comes marked. Claude's rewrite, the history and a note changed in two places are all shown
// this way (ChangeView.tsx). Lines are matched first and words inside a changed line after, so a paragraph that got one
// new word shows one new word, and a paragraph that went is struck as a whole. Pure, for `npm test`.

export type Part = { kind: "same" | "add" | "del"; text: string };

export interface Mark {
  from: number;
  to: number;
  kind: "add" | "del";
}

export interface Changes {
  /** Both texts woven together. Never written anywhere: only shown. */
  text: string;
  marks: Mark[];
  /** Words that come, and words that go. */
  add: number;
  del: number;
}

/** Cells of a comparison table we are willing to fill (about 16 MB of Uint32). Past it the middle shows as one removal
 * and one addition, which is still true, just coarse. */
export const MAX_CELLS = 4_000_000;

const WORD = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;
const words = (s: string) => s.match(WORD) ?? [];

// A link, an address, a blank, or words in bold or code are one piece: half of one would not be drawn as what it is.
const PIECE =
  /\[\[[^\]\n]*\]\]|!?\[[^\]\n]*\]\([^)\n]*\)|https?:\/\/\S+|\*\*[^*\n]+\*\*|`[^`\n]+`|\{\{[^{}\n]*\}\}|[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*|\s+|[^\s\p{L}\p{N}]/gu;

/** A line in pieces. Joined they are the line again. */
export const pieces = (s: string): string[] => s.match(PIECE) ?? [];

/** Longest common run of two lists, as steps through both. Common start and end are cut first, so the usual case (a
 * few words in a long note) compares only the middle. */
function align<T>(a: T[], b: T[]): { kind: Part["kind"]; item: T }[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const out: { kind: Part["kind"]; item: T }[] = a.slice(0, start).map((item) => ({ kind: "same", item }));
  const x = a.slice(start, endA);
  const y = b.slice(start, endB);
  const n = x.length;
  const m = y.length;
  let i = 0;
  let j = 0;
  if ((n + 1) * (m + 1) <= MAX_CELLS) {
    const w = m + 1;
    // t[i][j]: the longest run of x[i..] and y[j..].
    const t = new Uint32Array((n + 1) * w);
    for (let p = n - 1; p >= 0; p--)
      for (let q = m - 1; q >= 0; q--) t[p * w + q] = x[p] === y[q] ? t[(p + 1) * w + q + 1] + 1 : Math.max(t[(p + 1) * w + q], t[p * w + q + 1]);
    while (i < n && j < m) {
      if (x[i] === y[j]) (out.push({ kind: "same", item: x[i] }), i++, j++);
      else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) out.push({ kind: "del", item: x[i++] });
      else out.push({ kind: "add", item: y[j++] });
    }
  }
  while (i < n) out.push({ kind: "del", item: x[i++] });
  while (j < m) out.push({ kind: "add", item: y[j++] });
  for (const item of a.slice(endA)) out.push({ kind: "same", item });
  return out;
}

/** One line turned into another. A change is one removal and one addition, not a word here and a comma there: what
 * stays between two changes has to be a word. */
export function lineDiff(from: string, to: string): Part[] {
  const steps = align(pieces(from), pieces(to));
  const out: Part[] = [];
  let del = "";
  let add = "";
  const flush = () => {
    if (del) out.push({ kind: "del", text: del });
    if (add) out.push({ kind: "add", text: add });
    del = add = "";
  };
  for (let k = 0; k < steps.length; k++) {
    const s = steps[k];
    if (s.kind === "del") del += s.item;
    else if (s.kind === "add") add += s.item;
    else {
      let e = k;
      let same = "";
      while (e < steps.length && steps[e].kind === "same") same += steps[e++].item;
      if (e < steps.length && (del || add) && !words(same).length) {
        del += same;
        add += same;
      } else {
        flush();
        out.push({ kind: "same", text: same });
      }
      k = e - 1;
    }
  }
  flush();
  return out;
}

/** The marks a line starts with (`- `, `- [ ] `, `## `, `> `), which are drawn, not read. */
const LEAD = /^\s*(?:(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?|#{1,6}\s+|>\s?)*/;
const lead = (line: string) => LEAD.exec(line)![0];
const kindOfLead = (line: string) => lead(line).replace(/\d+/g, "1").trimEnd();
const FENCE = /^\s*(```|~~~)/;

/** How much two lines share, 0 to 1. Lines that start differently (a paragraph and a list item) are never one line. */
function alike(a: string, b: string): number {
  if (kindOfLead(a) !== kindOfLead(b)) return 0;
  const x = words(a.toLowerCase());
  const left = new Map<string, number>();
  for (const w of words(b.toLowerCase())) left.set(w, (left.get(w) ?? 0) + 1);
  const n = x.length + [...left.values()].reduce((s, v) => s + v, 0);
  if (!n) return 0;
  let both = 0;
  for (const w of x) {
    const c = left.get(w) ?? 0;
    if (c) (both++, left.set(w, c - 1));
  }
  return (2 * both) / n;
}

type Step = { del?: string; add?: string };

/** Lines that went and lines that came in one place: the ones that are the same line changed are put together. */
function pair(dels: string[], adds: string[]): Step[] {
  const n = dels.length;
  const m = adds.length;
  const apart: Step[] = [...dels.map((del) => ({ del })), ...adds.map((add) => ({ add }))];
  if (!n || !m || n * m > 40_000) return apart;
  const s = dels.map((d) => adds.map((a) => alike(d, a)));
  const w = m + 1;
  const t = new Float64Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      t[i * w + j] = Math.max(t[(i + 1) * w + j], t[i * w + j + 1], s[i][j] >= 0.5 ? t[(i + 1) * w + j + 1] + s[i][j] : 0);
  // Nothing in common and a long way down to what is new: that comes first.
  if (!t[0]) return n > 4 ? [...adds.map((add) => ({ add })), ...dels.map((del) => ({ del }))] : apart;
  const out: Step[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (s[i][j] >= 0.5 && t[i * w + j] === t[(i + 1) * w + j + 1] + s[i][j]) out.push({ del: dels[i++], add: adds[j++] });
    else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) out.push({ del: dels[i++] });
    else out.push({ add: adds[j++] });
  }
  while (i < n) out.push({ del: dels[i++] });
  while (j < m) out.push({ add: adds[j++] });
  return out;
}

/** The two texts as one, and what in it goes and comes. */
export function changes(from: string, to: string): Changes {
  const out: Changes = { text: "", marks: [], add: 0, del: 0 };
  const lines: string[] = [];
  let at = 0;
  const line = (parts: Part[], skip = 0) => {
    let text = "";
    for (const p of parts) {
      const a = at + text.length + (text ? 0 : skip);
      const b = at + text.length + p.text.length;
      if (p.kind !== "same") {
        out[p.kind] += words(p.text).length;
        if (b > a) out.marks.push({ from: a, to: b, kind: p.kind });
      }
      text += p.text;
    }
    lines.push(text);
    at += text.length + 1;
  };
  // A line that goes or comes as a whole is marked from its first word: its dot or box is only its shape.
  const whole = (kind: "add" | "del", text: string) => line([{ kind, text }], lead(text).length);

  const steps = align(from.replace(/\s+$/, "").split("\n"), to.replace(/\s+$/, "").split("\n"));
  for (let k = 0; k < steps.length; ) {
    if (steps[k].kind === "same") {
      line([{ kind: "same", text: steps[k++].item }]);
      continue;
    }
    const dels: string[] = [];
    const adds: string[] = [];
    for (; k < steps.length && steps[k].kind !== "same"; k++) (steps[k].kind === "del" ? dels : adds).push(steps[k].item);
    // One end of a code block that went would leave the rest of the page read as code.
    const oneEnd = dels.filter((d) => FENCE.test(d)).length % 2 === 1;
    for (const s of pair(oneEnd ? dels.filter((d) => !FENCE.test(d)) : dels, adds)) {
      if (s.del !== undefined && s.add !== undefined) line(lineDiff(s.del, s.add));
      else if (s.del !== undefined) whole("del", s.del);
      else whole("add", s.add!);
    }
  }
  out.text = lines.join("\n");
  return out;
}

/** `6 words go, 2 come back`; nothing for a side that has none. */
export function said(c: Pick<Changes, "add" | "del">, back = false): string {
  const come = back ? "back" : "";
  const n = (k: number) => (k === 1 ? "1 word" : `${k} words`);
  if (!c.add && !c.del) return "";
  if (!c.add) return `${n(c.del)} ${c.del === 1 ? "goes" : "go"}`;
  if (!c.del) return `${n(c.add)} ${c.add === 1 ? "comes" : "come"} ${come}`.trim();
  return `${n(c.del)} ${c.del === 1 ? "goes" : "go"}, ${c.add} ${c.add === 1 ? "comes" : "come"} ${come}`.trim();
}
