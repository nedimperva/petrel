// Every shortcut in one place: what it does, where it works, and its key on Windows and on Omarchy (Linux). The
// app's own shortcuts can be changed in Settings › Keys; the changes live in the notes folder (`.petrel-keys.json`)
// so both computers see both columns. Global hotkeys (capture, picker) are the system's: Windows takes them from
// Settings, Hyprland from a `bind` line in its config. Pure apart from the signal, for `npm test`.

import { createSignal } from "solid-js";

export type Platform = "win" | "linux";
export const platform: Platform = typeof navigator !== "undefined" && navigator.userAgent.includes("Linux") ? "linux" : "win";

export type Group = "Anywhere" | "Writing" | "In a list" | "Quick Bar";
export const GROUPS: Group[] = ["Anywhere", "Writing", "In a list", "Quick Bar"];

export interface Shortcut {
  id: string;
  /** Short enough for one line on the sheet; what it cannot say is in `more`. */
  label: string;
  more?: string;
  group: Group;
  /** The key on each system, as `Ctrl+Shift+K`. */
  keys: Record<Platform, string>;
  /** Changeable in Settings. The rest are the grammar (Enter, Esc, arrows) or letters in a list. */
  editable?: boolean;
  /** Bound by the system, not the app: Windows registers it, Hyprland needs a `bind` line. */
  global?: "capture" | "picker";
}

const both = (k: string) => ({ win: k, linux: k });

export const SHORTCUTS: Shortcut[] = [
  { id: "capture", label: "Capture, from any app", group: "Anywhere", keys: { win: "Ctrl+Alt+Space", linux: "Super+N" }, editable: true, global: "capture" },
  { id: "picker", label: "Copy, from any app", group: "Anywhere", keys: { win: "Ctrl+Shift+Space", linux: "Super+V" }, editable: true, global: "picker" },
  { id: "find", label: "Find or ask", more: "Notes, commands and questions to Claude", group: "Anywhere", keys: both("Ctrl+K"), editable: true },
  { id: "notes", label: "Find a note", group: "Anywhere", keys: both("Ctrl+P"), editable: true },
  { id: "new", label: "New note", group: "Anywhere", keys: both("Ctrl+N"), editable: true },
  { id: "today", label: "Today", group: "Anywhere", keys: both("Ctrl+D"), editable: true },
  { id: "library", label: "Last collection", more: "The collection opened last. Esc goes back to all of them", group: "Anywhere", keys: both("Ctrl+L"), editable: true },
  { id: "sidebar", label: "Sidebar", more: "Show or hide it", group: "Anywhere", keys: both("Ctrl+0"), editable: true },
  { id: "back", label: "The note before", more: "Hold Ctrl and press Tab again for the ones before it", group: "Anywhere", keys: both("Ctrl+Tab") },
  { id: "beside", label: "A note beside", group: "Anywhere", keys: both("Ctrl+Shift+Enter"), editable: true },
  { id: "settings", label: "Settings", group: "Anywhere", keys: both("Ctrl+,"), editable: true },
  { id: "shortcuts", label: "This list", more: "Every shortcut. Also ? when you are not writing", group: "Anywhere", keys: both("Ctrl+/"), editable: true },
  { id: "ai", label: "Ask Claude", more: "About the selected text, or the note", group: "Writing", keys: both("Ctrl+J"), editable: true },
  { id: "inspector", label: "About the note", more: "Its headings, links and history", group: "Writing", keys: both("Ctrl+."), editable: true },
  { id: "history", label: "History", more: "How the note was before", group: "Writing", keys: both("Ctrl+H"), editable: true },
  { id: "read", label: "Read", more: "The note without its marks. Esc goes back to writing", group: "Writing", keys: both("Ctrl+E"), editable: true },
  { id: "move", label: "Move", more: "To a collection, a note or a day", group: "Writing", keys: both("Ctrl+M"), editable: true },
  { id: "findHere", label: "Find and replace", group: "Writing", keys: both("Ctrl+F") },
  { id: "copyMd", label: "Copy as Markdown", group: "Writing", keys: both("Ctrl+Shift+C"), editable: true },
  { id: "task", label: "Make or tick a task", group: "Writing", keys: both("Ctrl+Shift+X") },
  { id: "link", label: "Link a note", group: "Writing", keys: both("[[") },
  { id: "follow", label: "Follow a link", more: "Shift Enter opens it beside", group: "Writing", keys: both("Alt+Enter") },
  { id: "days", label: "Other days", more: "On a day's page", group: "Writing", keys: both("Alt+← / Alt+→") },
  { id: "moveLine", label: "Move the line", more: "With Shift it is copied", group: "Writing", keys: both("Alt+↑ / Alt+↓") },
  { id: "bigger", label: "Larger, smaller type", group: "Writing", keys: both("Ctrl++ / Ctrl+−") },
  { id: "slash", label: "The AI menu", more: "On an empty line", group: "Writing", keys: both("/") },
  { id: "libMove", label: "Move", more: "Also j and k", group: "In a list", keys: both("↑ / ↓") },
  { id: "libCopy", label: "Open, copy or file", more: "A note opens, a thing to copy is copied, a capture is filed", group: "In a list", keys: both("Enter") },
  { id: "backStep", label: "Back", more: "One step", group: "In a list", keys: both("Esc") },
  { id: "libEdit", label: "Edit", group: "In a list", keys: both("e") },
  { id: "libPin", label: "Pin", group: "In a list", keys: both("p") },
  { id: "libLook", label: "Look", more: "The collection's colour, and whether it holds pages or things to copy", group: "In a list", keys: both("t") },
  { id: "libFilter", label: "Filter", group: "In a list", keys: both("/") },
  { id: "libReview", label: "Inbox one at a time", group: "In a list", keys: both("r") },
  { id: "libUndo", label: "Undo", more: "The last thing moved, filed or deleted", group: "In a list", keys: both("z") },
  { id: "nextField", label: "Next field", group: "In a list", keys: both("Tab") },
  { id: "pick", label: "Pick by number", group: "In a list", keys: both("1 to 9") },
  { id: "pickPaste", label: "Paste", more: "Into the app you came from. Shift Enter for a terminal", group: "Quick Bar", keys: both("Enter") },
  { id: "pickCopy", label: "Only copy", group: "Quick Bar", keys: both("Ctrl+Enter") },
  { id: "pickVersion", label: "Other versions", group: "Quick Bar", keys: both("Alt+← / Alt+→") },
  { id: "pickOpen", label: "Open in Petrel", group: "Quick Bar", keys: both("Ctrl+O") },
  { id: "pickRun", label: "Run on the selection", more: "The prompt, on the text selected in the app you came from", group: "Quick Bar", keys: both("Ctrl+J") },
  { id: "capTab", label: "Copy or Capture", group: "Quick Bar", keys: both("Ctrl+Tab") },
  { id: "capWhere", label: "Say where it goes", more: "@recipes, @fri, @Groceries", group: "Quick Bar", keys: both("@") },
  { id: "capToday", label: "Today or Inbox", group: "Quick Bar", keys: both("Ctrl+D") },
  { id: "capNew", label: "A new capture", more: "Apart from the last one, or made from a scratch page", group: "Quick Bar", keys: both("Ctrl+Enter") },
  { id: "capScratch", label: "Scratch pages", more: "Kept here and never filed. The same number again goes back", group: "Quick Bar", keys: both("Ctrl+1 to 5") },
  { id: "capDone", label: "Done", group: "Quick Bar", keys: both("Esc") },
];

/** A key as the screens write it: `Ctrl+Shift+K` is `Ctrl Shift K`, and two keys with the same start share it
 * (`Alt+← / Alt+→` is `Alt ← →`). */
export function keyWords(k: string): string {
  const [first, ...rest] = k.split(" / ").map((x) => x.replace(/\+(?=.)/g, " ").split(" "));
  const start = first.slice(0, -1).join(" ");
  return [first.join(" "), ...rest.map((x) => (x.slice(0, -1).join(" ") === start ? x[x.length - 1] : x.join(" ")))].join(" ");
}

export type KeyMap = Partial<Record<Platform, Record<string, string>>>;

const [custom, setCustom] = createSignal<KeyMap>({});
export { custom as customKeys, setCustom as setCustomKeys };

/** The global hotkeys as the system has them (Windows registers them; Settings may have changed them). Unset where
 * the compositor binds them (Hyprland), so the key list's own default is shown. */
const [systemKeys, setSystemKeys] = createSignal<Partial<Record<"capture" | "picker", string | null>>>({});
export { setSystemKeys };

/** A shortcut as the screen shows it (`Ctrl K`), never typed by hand: it follows Settings › Keys. */
export function keyLabel(id: string): string {
  const s = SHORTCUTS.find((x) => x.id === id);
  const sys = s?.global ? systemKeys()[s.global] : undefined;
  const k = sys === undefined ? keyOf(id) : (sys ?? "");
  return keyWords(k);
}

/** The key for a shortcut on a system: the owner's, else the default. */
export function keyOf(id: string, on: Platform = platform, map: KeyMap = custom()): string {
  const s = SHORTCUTS.find((x) => x.id === id);
  return map[on]?.[id] ?? s?.keys[on] ?? "";
}

/** A key press as the shortcut names write it: `Ctrl+Shift+K`, `Ctrl+,`, `Ctrl+Enter`. */
export function comboOf(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">): string {
  const mods: string[] = [];
  if (e.ctrlKey || e.metaKey) mods.push("Ctrl");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  let k = e.key;
  if (k === " ") k = "Space";
  else if (k.length === 1) k = k.toUpperCase();
  // Shift turns some keys into others (`/` into `?`): name the key by its unshifted face where it matters.
  if (e.shiftKey && k === "?") k = "/";
  return [...mods, k].join("+");
}

/** Whether a key press is this shortcut here. Only modifier shortcuts are matched: the rest belong to their screen. */
export function matches(e: KeyboardEvent, id: string): boolean {
  const want = keyOf(id);
  if (!want.includes("+")) return false;
  return comboOf(e).toLowerCase() === want.toLowerCase();
}

/** Ctrl+Alt with a letter, digit or sign is AltGr+that key on Windows, which types a character on many layouts. */
export function typesCharacter(hotkey: string): boolean {
  const parts = hotkey.split("+").map((x) => x.trim().toLowerCase());
  const key = parts[parts.length - 1] ?? "";
  const mods = parts.slice(0, -1);
  const altGr = mods.includes("alt") && (mods.includes("ctrl") || mods.includes("control"));
  return altGr && !mods.includes("shift") && (key.length === 1 || /^(key|digit)[a-z0-9]$/.test(key));
}

/** Shortcuts on one system that share a key with another changeable one. */
export function conflicts(on: Platform, map: KeyMap = custom()): Record<string, string> {
  const out: Record<string, string> = {};
  const seen = new Map<string, string>();
  for (const s of SHORTCUTS.filter((x) => x.editable)) {
    const k = keyOf(s.id, on, map).toLowerCase();
    const other = seen.get(k);
    if (other) {
      out[s.id] = other;
      out[other] = s.id;
    } else seen.set(k, s.id);
  }
  return out;
}

/** The Hyprland line for a global shortcut: Hyprland, not Petrel, owns keys on Wayland. */
export function hyprBind(s: Shortcut, key: string): string {
  const parts = key.split("+");
  const k = parts.pop() ?? "";
  const mods = parts.map((m) => (m === "Ctrl" ? "CTRL" : m.toUpperCase())).join(" ");
  return `bind = ${mods}, ${k.toUpperCase()}, exec, petrel --${s.global}`;
}

/** The keys file's text, read leniently: anything unreadable is no change. */
export function parseKeyMap(text: string): KeyMap {
  try {
    const v = JSON.parse(text);
    const out: KeyMap = {};
    for (const on of ["win", "linux"] as const) {
      const m = v?.[on];
      if (m && typeof m === "object") out[on] = Object.fromEntries(Object.entries(m).filter(([, k]) => typeof k === "string")) as Record<string, string>;
    }
    return out;
  } catch {
    return {};
  }
}
