// Small pieces every screen uses: the toast (with Undo), relative times, key hints.

import { createSignal, For, type JSX, Show } from "solid-js";
import { dateShort, weekday } from "./journal/days";

export interface Toast {
  text: string;
  /** Where something went, after the text: a click goes there. */
  to?: { name: string; go(): unknown };
  undo?: () => unknown;
  error?: boolean;
}

const [toast, setToast] = createSignal<Toast | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;

export function say(text: string, o: Pick<Toast, "to" | "undo" | "error"> = {}) {
  clearTimeout(timer);
  setToast({ text, ...o });
  timer = setTimeout(() => setToast(null), o.undo ? 6000 : o.error ? 6000 : 2400);
}

/** `z` anywhere: the last change with an Undo, if its toast is still up. */
export function undoLast(): boolean {
  const t = toast();
  if (!t?.undo) return false;
  setToast(null);
  void t.undo();
  return true;
}

export function ToastView() {
  return (
    <Show when={toast()}>
      {(t) => (
        <div class="toast" classList={{ error: !!t().error }} role="status">
          <span class="toast-text">
            {t().text}
            <Show when={t().to}>
              {(to) => (
                <>
                  {" "}
                  <button type="button" class="toast-to" onClick={() => (setToast(null), void to().go())}>
                    {to().name}
                  </button>
                </>
              )}
            </Show>
          </span>
          <Show when={t().undo}>
            <button type="button" class="act" onClick={() => undoLast()}>
              <span class="act-key">z</span>
              <span class="act-name">Undo</span>
            </button>
          </Show>
        </div>
      )}
    </Show>
  );
}

/** The one-line key footer every screen ends with: `[keys, what]` pairs, in the same look everywhere. A false
 * entry is left out, so a screen can list keys that only apply now. */
export function KeyHints(p: { hints: ([string, string] | false | null | undefined)[] }) {
  // One line only: on a narrow window the hints at the end wrap out of sight (see .key-hints) instead of crowding.
  return (
    <span class="key-hints">
      <For each={p.hints.filter((h): h is [string, string] => !!h)}>
        {([keys, what]) => (
          <span class="key-hint">
            <Kbd keys={keys} /> {what}
          </span>
        )}
      </For>
    </span>
  );
}

export function Kbd(p: { keys: string }) {
  return (
    <span class="keys">
      <For each={p.keys.split(" ")}>{(k) => <kbd>{k}</kbd>}</For>
    </span>
  );
}

/** One thing to do, as a word with its key before it. The one shape every foot line has. */
export function Act(p: { key: string; name: string; onClick(): void; title?: string; ref?: (el: HTMLButtonElement) => void }) {
  return (
    <button type="button" class="act" title={p.title} ref={(el) => p.ref?.(el)} onClick={() => p.onClick()}>
      <Show when={p.key}>
        <span class="act-key">{p.key}</span>
      </Show>
      <span class="act-name">{p.name}</span>
    </button>
  );
}

export function ago(ms: number): string {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const d = new Date(ms);
  return s < 7 * 86400 ? weekday(d) : dateShort(d);
}

/** The same in a narrow list, where the column itself says it is a time: `3 h`, `Sun`. */
export function agoShort(ms: number): string {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "now";
  if (s < 86400) return ago(ms).replace(/ ago$/, "");
  if (s < 7 * 86400) return weekday(new Date(ms), true);
  return ago(ms);
}

/** A collection's display name: the folder's last part, `Notes` for the top of the folder. */
export function folderName(folder: string): string {
  if (!folder) return "Notes";
  if (folder === "inbox") return "Inbox";
  if (folder === "journal") return "Journal";
  return folder.split("/").pop() ?? folder;
}

export function Empty(p: { title: string; children?: JSX.Element }) {
  return (
    <div class="empty">
      <p class="empty-title">{p.title}</p>
      {p.children}
    </div>
  );
}

/** True when the key event comes from a text field, where letters type rather than command. */
export function typing(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  if (!t) return false;
  return t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || !!t.closest(".cm-editor");
}
