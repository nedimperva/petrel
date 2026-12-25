// The week in words: "You wrote 6 notes and 2 prompts, and 3 captures wait in the Inbox." The words that name
// something open it. Pure, for `npm test`.

/** `opens`: the place these words open. */
export interface Bit {
  text: string;
  opens?: string;
}

/** `6 notes`, `1 prompt`; a collection whose name is not a plural of things says `2 in Travel`. */
export function counted(name: string, n: number): string {
  const plural = /[^s]s$/.test(name) && !(n === 1 && /(ies|[sxz]es|[cs]hes)$/.test(name));
  if (!plural) return `${n} in ${name}`;
  const word = /^\p{Lu}\p{Lu}/u.test(name) ? name : name.charAt(0).toLowerCase() + name.slice(1);
  return `${n} ${n === 1 ? word.slice(0, -1) : word}`;
}

/** `wrote`: how many are new in each collection, by its name and its place. */
export function weekWords(wrote: { name: string; place: string; n: number }[], captures: number): Bit[] {
  const out: Bit[] = [];
  wrote.forEach((w, i) => {
    out.push({ text: i === 0 ? "You wrote " : i < wrote.length - 1 ? ", " : " and " });
    out.push({ text: counted(w.name, w.n), opens: w.place });
  });
  if (!captures) return [...out, { text: wrote.length ? "." : "Nothing new this week." }];
  out.push({ text: wrote.length ? ", and " : "Nothing new this week, and " });
  out.push({ text: captures === 1 ? "1 capture" : `${captures} captures`, opens: "inbox" });
  out.push({ text: ` ${captures === 1 ? "waits" : "wait"} in the Inbox.` });
  return out;
}
