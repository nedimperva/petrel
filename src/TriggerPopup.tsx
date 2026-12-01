// Compact cursor-anchored popup for global `;triggers` that need a choice (multiple `##` versions or notes)
// or inline `{{blanks}}` before pasting straight back into the app you were typing in.
//
// Stays permanently mounted (never reloads on hide) so repeated triggers open immediately without a reload gap.
// - Pure multi-version list (no blanks): 1–9 or ↑/↓ + Enter pastes immediately; click pastes immediately.
// - Blanked item (single or multi-version): first blank is auto-focused; Tab steps blanks; Alt ←/→ switches
//   versions; Enter pastes immediately.
// - Esc or clicking outside dismisses without touching the clipboard.

import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { api, type TriggerPopupItem, type TriggerPopupPayload } from "./api";
import { blanks, fill, todayText } from "./blanks";
import { createBlanks, keepVersion, lastVersions } from "./collection/BlankFields";
import InlineTemplate from "./collection/InlineTemplate";
import { applyPrefs, parsePrefs } from "./settings/prefs";

/** Preview one line of text cleanly for the compact version list. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Whether an item has any interactive blank (anything besides plain `{{today}}` / `{{clipboard}}`). */
function hasInteractive(text: string): boolean {
  return blanks(text).some((b) => !b.auto || b.auto === "selection");
}

export default function TriggerPopup() {
  let rootEl: HTMLDivElement | undefined;
  let closing = true;
  let hadFocus = false;
  let openedAt = 0;
  let activeSeq = 0;

  const [payload, setPayload] = createSignal<TriggerPopupPayload | null>(null);
  const [items, setItems] = createSignal<TriggerPopupItem[]>([]);
  const [idx, setIdx] = createSignal(0);

  const selected = () => items()[idx()] ?? items()[0];
  const anyBlanks = createMemo(() => items().some((it) => hasInteractive(it.body)));
  const selectedText = () => selected()?.body ?? "";
  const blankState = createBlanks(selectedText);
  const selectedBlanks = () => (selected() ? blankState.list() : []);

  /** Whether all items belong to the same note (so the note title sits once in the header). */
  const sameNote = createMemo(() => {
    const list = items();
    return list.length > 0 && list.every((it) => it.noteId === list[0].noteId);
  });

  const labelOf = (it: TriggerPopupItem) =>
    sameNote() ? (it.version ?? it.title) : it.version ? `${it.title} · ${it.version}` : it.title;

  const focusFirstBlank = () => {
    const el = rootEl?.querySelector<HTMLElement>("[data-inline-blank]");
    if (el) {
      el.focus();
      if (el instanceof HTMLInputElement) el.select();
      return true;
    }
    return false;
  };

  async function dismiss() {
    if (closing) return;
    closing = true;
    hadFocus = false;
    await (await api()).closeTriggerPopup().catch(() => {});
  }

  async function pasteItem(it: TriggerPopupItem | undefined, fromCurrent = false) {
    const p = payload();
    if (!it || !p || closing) return;
    closing = true;
    hadFocus = false;
    let text: string;
    if (fromCurrent && selectedBlanks().length) {
      text = blankState.out();
      void blankState.keep();
    } else {
      let clip = "";
      if (blanks(it.body).some((b) => b.auto === "clipboard")) {
        clip = (await (await api()).readClipboard().catch(() => "")).replace(/\s+$/, "");
      }
      text = fill(it.body, { today: todayText(), clipboard: clip });
    }
    if (it.version) void keepVersion(it.path, it.version);
    await (await api())
      .completeTriggerPopup(p.seq, text, it.noteId, p.shift, p.app)
      .catch((e) => console.warn("trigger paste", e));
  }

  function step(by: number) {
    const n = items().length;
    if (n < 2) return;
    setIdx((idx() + by + n) % n);
  }

  const onKey = (e: KeyboardEvent) => {
    if (closing) return;
    const target = e.target as HTMLElement | null;
    const inBlank = !!target?.hasAttribute("data-inline-blank");

    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      void dismiss();
      return;
    }

    if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight") && items().length > 1) {
      e.preventDefault();
      e.stopPropagation();
      step(e.key === "ArrowLeft" ? -1 : 1);
      return;
    }

    // Pure list mode (no blanks): 1–9 pastes immediately, arrows/Tab navigate, Enter pastes.
    if (!anyBlanks()) {
      const digit = !e.ctrlKey && !e.metaKey && !e.altKey && /^[1-9]$/.test(e.key) ? Number(e.key) : 0;
      if (digit >= 1 && digit <= items().length) {
        e.preventDefault();
        e.stopPropagation();
        void pasteItem(items()[digit - 1], false);
        return;
      }
      if (e.key === "ArrowDown" || e.key === "j" || (e.key === "Tab" && !e.shiftKey)) {
        e.preventDefault();
        e.stopPropagation();
        step(1);
        return;
      }
      if (e.key === "ArrowUp" || e.key === "k" || (e.key === "Tab" && e.shiftKey)) {
        e.preventDefault();
        e.stopPropagation();
        step(-1);
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        void pasteItem(selected(), false);
        return;
      }
      return;
    }

    // Blank mode: Enter anywhere pastes; number keys outside inputs switch versions.
    if (!inBlank) {
      const digit = !e.ctrlKey && !e.metaKey && !e.altKey && /^[1-9]$/.test(e.key) ? Number(e.key) : 0;
      if (digit >= 1 && digit <= items().length && items().length > 1) {
        e.preventDefault();
        e.stopPropagation();
        setIdx(digit - 1);
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        void pasteItem(selected(), true);
      }
    }
  };

  // When switching versions in blank mode, focus the first blank of the newly selected version.
  createEffect(() => {
    const cur = selected();
    if (!cur || !anyBlanks() || closing) return;
    setTimeout(() => focusFirstBlank(), 15);
  });

  const onFocus = () => {
    if (!closing) hadFocus = true;
  };

  const onBlur = () => {
    // Only dismiss on click-outside once the popup has actually received focus and settled on screen.
    if (closing || !hadFocus || Date.now() - openedAt < 500) return;
    void dismiss();
  };

  async function openWith(p: TriggerPopupPayload | null) {
    if (!p || !p.items.length || p.seq === activeSeq) return;
    activeSeq = p.seq;
    closing = false;
    hadFocus = false;
    openedAt = Date.now();
    blankState.reset();

    const s = await api();
    const [settings, last] = await Promise.all([
      s.uiSettings().catch(() => ({}) as Record<string, string>),
      lastVersions().catch(() => ({}) as Record<string, string>),
    ]);
    if (closing || p.seq !== activeSeq) return;
    applyPrefs(parsePrefs(settings));

    // Float the last-used version to the top when all items belong to the same note.
    const list = p.items.slice();
    if (list.length > 1 && list.every((it) => it.noteId === list[0].noteId)) {
      const remembered = last[list[0].path];
      const hit = remembered ? list.findIndex((it) => it.version === remembered) : -1;
      if (hit > 0) {
        const [first] = list.splice(hit, 1);
        list.unshift(first);
      }
    }
    setPayload(p);
    setItems(list);
    setIdx(0);
    await s.showWindow();
    openedAt = Date.now();
    if (document.hasFocus()) hadFocus = true;
    if (list.some((it) => hasInteractive(it.body))) {
      setTimeout(() => focusFirstBlank(), 25);
    } else {
      setTimeout(() => rootEl?.focus(), 25);
    }
  }

  onMount(async () => {
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);

    const s = await api();
    await s.onTriggerPopup((p) => void openWith(p));
    await s.listen({ quit: () => void dismiss(), openNote: () => {}, focus: () => !closing && (hadFocus = true), changed: () => {} });
    if ("__TAURI_INTERNALS__" in window) {
      const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
      await getCurrentWebviewWindow().onCloseRequested((e) => {
        e.preventDefault();
        void dismiss();
      });
    }
    // If a trigger opened this window on first use (or browser dev preview `?trigger`), load its pending payload now.
    const pending = await s.triggerPopupPayload().catch(() => null);
    if (pending) void openWith(pending);
  });

  onCleanup(() => {
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("focus", onFocus);
    window.removeEventListener("blur", onBlur);
  });

  return (
    <div class="trigger-pop" ref={rootEl} tabindex="-1" role="dialog" aria-label="Expand trigger">
      <header class="tp-head" data-tauri-drag-region>
        <code class="tp-code">;{payload()?.trigger ?? ""}</code>
        <span class="tp-title">
          {sameNote() ? (selected()?.title ?? "") : `${items().length} matches`}
        </span>
        <button type="button" class="tp-close" aria-label="Close" onClick={() => void dismiss()}>
          ×
        </button>
      </header>

      <Show
        when={anyBlanks()}
        fallback={
          <div class="tp-list" role="listbox" aria-label="Trigger options">
            <For each={items()}>
              {(it, k) => (
                <button
                  type="button"
                  role="option"
                  aria-selected={k() === idx()}
                  class="tp-row"
                  classList={{ on: k() === idx() }}
                  onMouseEnter={() => setIdx(k())}
                  onClick={() => void pasteItem(it, false)}
                >
                  <Show when={k() < 9}>
                    <kbd class="tp-num">{k() + 1}</kbd>
                  </Show>
                  <span class="tp-row-main">
                    <span class="tp-row-label">{labelOf(it)}</span>
                    <span class="tp-row-preview">{oneLine(it.body)}</span>
                  </span>
                </button>
              )}
            </For>
          </div>
        }
      >
        <Show when={items().length > 1}>
          <div class="tp-tabs" role="tablist" aria-label="Versions">
            <For each={items()}>
              {(it, k) => (
                <button
                  type="button"
                  role="tab"
                  aria-selected={k() === idx()}
                  class="tp-tab"
                  classList={{ on: k() === idx() }}
                  onClick={() => setIdx(k())}
                >
                  {labelOf(it)}
                </button>
              )}
            </For>
          </div>
        </Show>
        <div class="tp-body">
          <Show when={selected()}>
            <InlineTemplate
              text={selectedText()}
              state={blankState}
              onSubmit={() => void pasteItem(selected(), true)}
              onEscape={() => void dismiss()}
            />
          </Show>
        </div>
      </Show>

      <footer class="tp-foot">
        <span class="tp-hints">
          <Show
            when={anyBlanks()}
            fallback={
              <>
                {items().length > 1 ? `1–${Math.min(9, items().length)} or ` : ""}Enter paste · Esc cancel
              </>
            }
          >
            <Show when={items().length > 1}>Alt ← → version · </Show>
            Tab next · Enter paste · Esc cancel
          </Show>
        </span>
        <button
          type="button"
          class="btn primary small"
          onClick={() => void pasteItem(selected(), anyBlanks())}
        >
          Paste
        </button>
      </footer>
    </div>
  );
}
