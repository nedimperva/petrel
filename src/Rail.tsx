// The one column on the left. It holds the places (Sidebar.tsx), or, once a collection, the inbox or the open tasks
// is opened, that list in their place (‹ or Esc goes back). The top and the foot stay the same for all of them.

import { createSignal, onCleanup, Show } from "solid-js";
import { keyLabel } from "./keys";
import { syncLine, syncStatus } from "./sync";

/** Made anew at each place: one element can only be in one. */
export const RailIcon = {
  sidebar: () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M9 5v14" />
    </svg>
  ),
  x: () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  ),
  plus: () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  ),
};

/** Hide the column, and a new note (in the open collection, when one is open). The window is dragged by it too. */
export function RailTop(p: { newLabel: string; onHide(): void; onNew(): void }) {
  return (
    <div class="rail-top" data-tauri-drag-region="deep">
      <button type="button" class="icon-btn" title={`Hide the sidebar (${keyLabel("sidebar")})`} aria-label="Hide the sidebar" onClick={p.onHide}>
        {RailIcon.sidebar()}
      </button>
      <button type="button" class="icon-btn" title={p.newLabel} aria-label={p.newLabel} onClick={p.onNew}>
        {RailIcon.plus()}
      </button>
    </div>
  );
}

/** ‹ and the name of the open list. */
export function RailBack(p: { name: string; onBack(): void }) {
  return (
    <button type="button" class="rail-back" title="Back to all places (Esc)" onClick={p.onBack}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="m15 6-6 6 6 6" />
      </svg>
      <h2>{p.name}</h2>
    </button>
  );
}

export function RailFoot(p: { root: string; onSync(): void; onSettings(): void }) {
  // "Synced 2 min ago" stays true: the foot is redrawn every half minute.
  const [tick, setTick] = createSignal(0);
  const ticker = setInterval(() => setTick((n) => n + 1), 30_000);
  onCleanup(() => clearInterval(ticker));
  return (
    <footer class="side-foot">
      <Show
        when={(tick(), syncLine(syncStatus()))}
        fallback={
          <span class="side-root" title={p.root}>
            {/google drive|googledrive|my drive/i.test(p.root) ? "Google Drive" : p.root.split(/[\\/]/).filter(Boolean).pop() ?? ""}
          </span>
        }
      >
        {(line) => (
          <button type="button" class={`side-sync ${line().tone}`} title={syncStatus()?.message ?? `${p.root}, synced with Google Drive`} onClick={p.onSync}>
            <span class="sync-dot" aria-hidden="true" />
            {line().text}
          </button>
        )}
      </Show>
      <button type="button" class="icon-btn" title={`Settings (${keyLabel("settings")})`} aria-label="Settings" onClick={p.onSettings}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">
          <path d="M4 8h9M19 8h1M4 16h1M11 16h9" />
          <circle cx="16" cy="8" r="2.5" />
          <circle cx="8" cy="16" r="2.5" />
        </svg>
      </button>
    </footer>
  );
}
