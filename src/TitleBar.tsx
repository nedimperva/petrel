// The line above the page. It says one thing: the place the open note is in, over the text's own left edge (a click
// moves the note). The title is on the page, so it is not repeated here. On the right: a note beside, what is about
// the note, and the window buttons on Windows. The sidebar's two buttons come here while it is hidden.

import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { inTauri } from "./api";
import { RailIcon } from "./Rail";
import { keyLabel } from "./keys";

export const ownFrame = inTauri && !navigator.userAgent.includes("Linux");

async function win() {
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  return getCurrentWindow();
}

const Icon = {
  beside: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M12 5v14" />
    </svg>
  ),
  about: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M15 5v14" />
    </svg>
  ),
};

export default function TitleBar(p: {
  /** Where the open note is: a collection, the inbox, the journal, or Settings. */
  place: string;
  /** Moves the open note, from under its place. Left out when there is nothing to move. */
  onMove?(anchor: { x: number; y: number }): void;
  /** The sidebar is beside the page and has its own buttons for hiding it and a new note. */
  sidebar: boolean;
  onSidebar(): void;
  onNew(): void;
  /** A saved note is open: it can have a note beside it and things about it. */
  onNote: boolean;
  besideOpen: boolean;
  /** Where the note beside is, over its own text. */
  besidePlace: string;
  onBeside(): void;
  aboutOpen: boolean;
  onAbout(): void;
}) {
  const [max, setMax] = createSignal(false);
  onMount(async () => {
    if (!ownFrame) return;
    const w = await win();
    const read = () => void w.isMaximized().then(setMax, () => {});
    read();
    const stop = await w.onResized(read);
    onCleanup(stop);
  });
  const button = (b: "min" | "max" | "close") =>
    void win().then((w) => (b === "min" ? w.minimize() : b === "max" ? w.toggleMaximize() : w.close()).catch(() => {}));

  return (
    <header class="titlebar" data-tauri-drag-region="deep">
      <Show when={!p.sidebar}>
        <div class="titlebar-rail">
          <button type="button" class="icon-btn" title={`Show the sidebar (${keyLabel("sidebar")})`} aria-label="Show the sidebar" onClick={p.onSidebar}>
            {RailIcon.sidebar()}
          </button>
          <button type="button" class="icon-btn" title={`New note (${keyLabel("new")})`} aria-label="New note" onClick={p.onNew}>
            {RailIcon.plus()}
          </button>
        </div>
      </Show>
      <div class="titlebar-place" data-tauri-drag-region>
        <Show when={p.onMove} fallback={<span>{p.place}</span>}>
          <button
            type="button"
            title={`Move the note (${keyLabel("move")})`}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              p.onMove?.({ x: r.left + 7, y: r.bottom + 4 });
            }}
          >
            {p.place}
          </button>
        </Show>
      </div>

      <Show when={p.besideOpen}>
        <span class="titlebar-beside">{p.besidePlace}</span>
      </Show>

      <div class="titlebar-right">
        <Show when={p.onNote}>
          <button
            type="button"
            class="icon-btn"
            classList={{ on: p.besideOpen && ownFrame }}
            onClick={p.onBeside}
            title={p.besideOpen ? `Close the note beside (${keyLabel("beside")})` : `A note beside this one (${keyLabel("beside")})`}
            aria-label={p.besideOpen ? "Close the note beside" : "A note beside"}
          >
            {/* The window's own × is next to it on Windows: there the button that opened the note puts it away. */}
            {p.besideOpen && !ownFrame ? RailIcon.x() : Icon.beside}
          </button>
          {/* The space it opens in is taken by a note beside. */}
          <Show when={!p.besideOpen}>
            <button
              type="button"
              class="icon-btn"
              classList={{ on: p.aboutOpen }}
              onClick={p.onAbout}
              title={`About this note: headings, links and history (${keyLabel("inspector")})`}
              aria-label="About this note"
              aria-pressed={p.aboutOpen}
            >
              {Icon.about}
            </button>
          </Show>
        </Show>
        <Show when={ownFrame}>
          <div class="window-buttons">
            <button type="button" onClick={() => button("min")} title="Minimize" aria-label="Minimize">
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                <path d="M0 5h10" stroke="currentColor" />
              </svg>
            </button>
            <button type="button" onClick={() => button("max")} title={max() ? "Restore" : "Maximize"} aria-label={max() ? "Restore" : "Maximize"}>
              <Show
                when={max()}
                fallback={
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                    <rect x="0.5" y="0.5" width="9" height="9" rx="1" stroke="currentColor" />
                  </svg>
                }
              >
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                  <rect x="0.5" y="2.5" width="7" height="7" rx="1" stroke="currentColor" />
                  <path d="M2.5 2.5V1.5a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-1" stroke="currentColor" />
                </svg>
              </Show>
            </button>
            <button type="button" class="close" onClick={() => button("close")} title="Close" aria-label="Close">
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                <path d="M0 0l10 10M10 0L0 10" stroke="currentColor" />
              </svg>
            </button>
          </div>
        </Show>
      </div>
    </header>
  );
}
