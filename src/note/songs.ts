// Songs: which lines of a note are chords, and which word each chord stands over. Chords are written in brackets
// before their syllable (`[Am]Kad ja`) or on a line of their own above the words (`Am      Dm`). Pure, for `npm test`.

const NAME = "[A-H](?:#|b)?(?:maj|min|dim|aug|sus|add|m)?\\d{0,2}(?:(?:sus|add|maj)\\d{1,2})?(?:/[A-H](?:#|b)?)?";
const CHORD = new RegExp(`^${NAME}$`);
const BRACKET = new RegExp(`\\[(${NAME})\\]`, "g");

export interface Chord {
  /** Where it is on its line, in characters. */
  at: number;
  chord: string;
}

/** The chords of a line that holds nothing but chords (bars and `x2` may stand between them), or null. */
export function chordLine(line: string): Chord[] | null {
  const out: Chord[] = [];
  for (const m of line.matchAll(/\S+/g)) {
    if (CHORD.test(m[0])) out.push({ at: m.index!, chord: m[0] });
    else if (!/^(\|+:?|:?\|+|x\d|-)$/i.test(m[0])) return null;
  }
  return out.length ? out : null;
}

/** The chords in brackets on a line, each with where its `[` is. */
export function bracketChords(line: string): (Chord & { to: number })[] {
  return [...line.matchAll(BRACKET)].map((m) => ({ at: m.index!, to: m.index! + m[0].length, chord: m[1] }));
}

const songFolder = (folder: string) => /(^|\/)songs?$/i.test(folder.split("/")[0]);

/** Whether a note is read as a song: chords in brackets twice, or two lines of chords that cannot be plain letters.
 * In a Songs collection one chord is enough. */
export function isSong(body: string, folder = ""): boolean {
  const brackets = (body.match(BRACKET) ?? []).length;
  if (brackets >= 2) return true;
  const rows = body.split("\n").map(chordLine).filter((r) => r !== null);
  if (songFolder(folder)) return brackets + rows.length > 0;
  return rows.length >= 2 && rows.flat().some((c) => c.chord.length > 1);
}

/** Moves each chord of a line to the start of the word it stands over. They were lined up in letters of one width,
 * and the words are drawn in letters of many. */
export function overWords(chords: Chord[], words: string): Chord[] {
  let last = -1;
  return chords.map((c) => {
    let at = c.at;
    if (at < words.length) {
      while (at < words.length && /\s/.test(words[at])) at++;
      if (at === words.length) at = c.at;
      else while (at > 0 && /\S/.test(words[at - 1])) at--;
    }
    // Two chords over one word: the second stays where it was written.
    if (at <= last) at = Math.max(c.at, last + 1);
    last = at;
    return { at, chord: c.chord };
  });
}

/** The words alone: lines of chords gone, chords in brackets taken out. What a preview or a list row shows. */
export function withoutChords(body: string, folder = ""): string {
  if (!isSong(body, folder)) return body;
  return body
    .split("\n")
    .filter((l) => !chordLine(l))
    .map((l) => l.replace(BRACKET, ""))
    .join("\n");
}
