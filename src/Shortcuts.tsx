// Every shortcut on one screen, in four columns by where it works (Ctrl /, or ? when not typing). The keys shown are
// this computer's, changed or not; Settings › Keys changes them.

import { For, onCleanup, onMount } from "solid-js";
import { GROUPS, keyLabel, SHORTCUTS } from "./keys";

export default function Shortcuts(p: { onClose(): void; onSettings(): void }) {
  let panel!: HTMLDivElement;
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape" || e.key === "?" || ((e.ctrlKey || e.metaKey) && e.key === "/")) {
      e.preventDefault();
      e.stopPropagation();
      p.onClose();
    }
  };
  onMount(() => {
    document.addEventListener("keydown", key, true);
    panel.focus();
  });
  onCleanup(() => document.removeEventListener("keydown", key, true));

  return (
    <div class="scrim top" onMouseDown={(e) => e.target === e.currentTarget && p.onClose()}>
      <div class="panel shortcuts" role="dialog" aria-label="Shortcuts" tabIndex={-1} ref={panel}>
        <header class="shortcuts-head">
          <h2>Shortcuts</h2>
          <button type="button" class="act" onClick={p.onSettings}>
            <span class="act-name">Change them in Settings</span>
          </button>
        </header>
        <div class="shortcuts-grid">
          <For each={GROUPS}>
            {(g) => (
              <section aria-label={g}>
                <h3>{g}</h3>
                <For each={SHORTCUTS.filter((s) => s.group === g)}>
                  {(s) => (
                    <div class="shortcut-row" title={s.more}>
                      <span>{s.label}</span>
                      <span class="shortcut-key">{keyLabel(s.id)}</span>
                    </div>
                  )}
                </For>
              </section>
            )}
          </For>
        </div>
      </div>
    </div>
  );
}
