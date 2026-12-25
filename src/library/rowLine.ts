// The first words of a page, for the line under its name in a list. Pure, for `npm test`.

/** The first lines of a preview as one line of words: list items are told apart by commas, not by their marks. The
 * title, when the text starts with it, is not said twice. */
export function firstWordsOf(preview: string, title: string): string {
  const lines = preview
    .split("\n")
    .map((l) => l.replace(/^\s*[•☐☑]\s*/, "").trim())
    .filter(Boolean);
  if (lines[0]?.toLowerCase() === title.trim().toLowerCase()) lines.shift();
  return lines.reduce((out, l) => (!out ? l : /[.!?:;,…]$/.test(out) ? `${out} ${l}` : `${out}, ${l}`), "");
}
