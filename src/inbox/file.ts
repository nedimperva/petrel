// Filing a capture: into a note (added to its end, the capture goes to the trash), onto today's page under the
// time, or into a folder as a note of its own, titled from its first line. Each is one undo. Where it went is
// counted, so the review and the capture window offer the usual places first.

import { api, type Note, type NoteChange } from "../api";
import { dayShort, listName, today } from "../journal/days";
import { folderName } from "../ui";
import type { Target } from "./Destination";
import { bump, parseCounts, type Counts } from "./learn";
import { firstWords, titleFrom } from "../copy";
import { titleLine } from "./quote";

export interface Filed {
  change: NoteChange;
  /** What happened, up to the name of the place: `“Ask Amra if the Tern…” is now in`. */
  text: string;
  /** The place, to go to. */
  to: { name: string; note?: number; folder?: string; day?: string };
}

/** What a note is called in a message: its title, or a capture's first words (its title is only a time). */
export const calledBy = (n: { folder: string; title: string; body?: string; preview?: string }) =>
  `“${n.folder === "inbox" ? firstWords(titleLine(n.body ?? n.preview ?? "")) || "An empty capture" : listName(n)}”`;

/** Whether a note in the inbox is a capture (named by the time or by its own first line), not a page someone began there
 * and gave a name. */
export const isCapture = (n: { folder: string; title: string; body: string }) =>
  n.folder === "inbox" && (/^\d{4}-\d{2}-\d{2}/.test(n.title) || sameStart(titleFrom(titleLine(n.body)), n.title));

/** `Call the bank` and `Call the bank 2` are one name: a taken name gets a number. */
const sameStart = (words: string, title: string) => !words || title === words || title.replace(/ \d+$/, "") === words;

export async function fileCapture(n: Note, t: Target): Promise<Filed> {
  const s = await api();
  void remember(t);
  const what = calledBy(n);
  if (t.kind === "note") {
    const change = await s.mergeNote(n.id, t.id);
    return { change, text: `${what} is now in`, to: { name: t.title, note: t.id } };
  }
  if (t.kind === "day") {
    const date = t.date ?? today();
    const change = await s.fileIntoDay(n.id, date);
    return { change, text: `${what} is now ${date === today() ? "in" : "on"}`, to: { name: date === today() ? "Today" : dayShort(date), day: date } };
  }
  // A capture is named by its first line when it is filed; a note that already has a home keeps its name.
  const capture = n.folder === "inbox";
  const change = await s.moveNote(n.id, t.folder, capture ? titleFrom(titleLine(n.body)) : n.title);
  return { change, text: `${what} is now in`, to: { name: folderName(t.folder), folder: t.folder, note: change.note.id } };
}

export async function filedCounts(): Promise<Counts> {
  const s = await api();
  return parseCounts((await s.uiSettings().catch(() => ({}) as Record<string, string>))["ui.filed"]);
}

async function remember(t: Target) {
  const s = await api();
  const next = bump(await filedCounts(), t);
  await s.setUiSetting("ui.filed", JSON.stringify(next)).catch(() => {});
}
