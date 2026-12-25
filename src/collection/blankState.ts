// The values of a text's blanks, shared by a card, the Quick Bar, a trigger's popup and a prompt run on a note
// (InlineTemplate draws them in the text). A blank starts with its default, or fills itself (`{{clipboard}}`,
// `{{today}}`, `{{selection}}`), or starts with the last answer given for that name. Answers are kept in the
// database's UI settings (`ui.blanks`), never in the notes.

import { createEffect, createMemo, createSignal } from "solid-js";
import { api } from "../api";
import { blanks, fill, rememberAnswers, startValue, todayText, type Auto, type Blank } from "../blanks";

const ANSWERS = "ui.blanks";
const VERSIONS = "ui.versions";

async function setting<T>(key: string, fallback: T): Promise<T> {
  try {
    const v = (await (await api()).uiSettings())[key];
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** The version of each note copied last, by path. */
export const lastVersions = () => setting<Record<string, string>>(VERSIONS, {});

export async function keepVersion(path: string, name: string) {
  const all = await lastVersions();
  if (all[path] === name) return;
  all[path] = name;
  await (await api()).setUiSetting(VERSIONS, JSON.stringify(all)).catch(() => {});
}

export type BlankKind = "unfilled" | "auto" | "typed";

export interface BlankState {
  list(): Blank[];
  value(b: Blank): string;
  /** Distinguishes empty, auto/default/remembered, and explicitly typed values for chip styling. */
  kind(b: Blank): BlankKind;
  set(name: string, v: string): void;
  /** The text with the blanks filled. */
  out(): string;
  memory(): Record<string, string[]>;
  /** Clears typed overrides and reloads remembered answers (used by persistent popups). */
  reset(): void;
  /** After a copy: keeps the answers for next time. */
  keep(): Promise<void>;
}

/** Values for the blanks of `text`, which may change (another version): what was typed stays per name. */
export function createBlanks(text: () => string, selection?: () => string | null | undefined): BlankState {
  const [memory, setMemory] = createSignal<Record<string, string[]>>({});
  const [auto, setAuto] = createSignal<Partial<Record<Auto, string>>>({ today: todayText() });
  const [typed, setTyped] = createSignal<Record<string, string>>({});
  const list = createMemo(() => blanks(text()));
  void setting<Record<string, string[]>>(ANSWERS, {}).then(setMemory);
  let clipboard = false;
  createEffect(() => {
    // The clipboard is read only when a blank asks for it.
    if (!clipboard && list().some((b) => b.auto === "clipboard")) {
      clipboard = true;
      void api()
        .then((s) => s.readClipboard())
        .then((c) => setAuto((a) => ({ ...a, clipboard: c.replace(/\s+$/, "") })), () => {});
    }
    const sel = selection?.() ?? "";
    setAuto((a) => ((a.selection ?? "") === sel ? a : { ...a, selection: sel }));
  });
  const value = (b: Blank) => typed()[b.name] ?? startValue(b, memory()[b.name], auto());
  const kind = (b: Blank): BlankKind => {
    const v = value(b);
    if (!v) return "unfilled";
    if (typed()[b.name] !== undefined) return "typed";
    return "auto";
  };
  const values = () => Object.fromEntries(list().map((b) => [b.name, value(b)]));
  return {
    list,
    value,
    kind,
    set: (name, v) => setTyped((t) => ({ ...t, [name]: v })),
    out: () => fill(text(), values()),
    memory,
    reset() {
      setTyped({});
      clipboard = false;
      setAuto({ today: todayText() });
      void setting<Record<string, string[]>>(ANSWERS, {}).then(setMemory);
    },
    async keep() {
      const next = rememberAnswers(await setting<Record<string, string[]>>(ANSWERS, {}), list(), values());
      setMemory(next);
      await (await api()).setUiSetting(ANSWERS, JSON.stringify(next)).catch(() => {});
    },
  };
}
