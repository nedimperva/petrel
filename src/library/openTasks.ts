// The open tasks of each note: how many, and the first, from the engine (which reads every note whole), not from the
// short preview a row has: a task further down a page counts too.

import { createSignal } from "solid-js";
import { api } from "../api";

interface NoteTasks {
  count: number;
  /** The one highest on the page. */
  first: string;
}

const [tasks, setTasks] = createSignal<Record<number, NoteTasks>>({});

/** A note's open tasks; undefined when it has none, or until they are read. */
export const tasksOf = (id: number): NoteTasks | undefined => tasks()[id];

/** Reads them again: when a list opens, and after anything changes. */
export async function loadTasks() {
  try {
    const out: Record<number, NoteTasks> = {};
    // A note's tasks come in the order they are on its page.
    for (const t of await (await api()).openTasks()) {
      const had = out[t.noteId];
      if (had) had.count++;
      else out[t.noteId] = { count: 1, first: t.text };
    }
    setTasks(out);
  } catch {
    // No folder yet, or the engine is busy: no tasks rather than an error.
  }
}
