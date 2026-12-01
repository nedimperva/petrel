// Minimal cursor-anchored popup for global `;triggers` that need a choice (multiple `##` versions or notes),
// inline `{{blanks}}` / choices, or a quick tweak before pasting straight back into the app you were typing in.
//
// Stays permanently mounted (never reloads on hide) so repeated triggers open immediately without a reload gap,
// and measures its rendered height before showing so it hugs its content with no scrollbar.
// - Choice list: 1–9, ↑/↓ + Enter, or click pastes immediately; E (or ✎) opens quick inline edit.
// - Blanks / choices: auto-focuses the first field; Tab steps fields; Alt ←/→ switches versions; Enter pastes.
// - Esc or clicking outside dismisses without touching the clipboard.

import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { api, type TriggerPopupItem, type TriggerPopupPayload } from "./api";
import { blanks, fill, todayText, type Blank } from "./blanks";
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

/** Long blanked prompts use compact labeled fields instead of a scrolling wall of text. */
function isLongTemplate(text: string): boolean {
  return text.length > 260 || text.split("\n").length > 5;
}

/** The next paint, or 50 ms at most: WebKitGTK runs no animation frames in a window that was never shown,
 * and the popup measures itself before its first show, so a bare rAF would wait forever. */
function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    const done = () => resolve();
    requestAnimationFrame(done);
    setTimeout(done, 50);
  });
}

export default function TriggerPopup() {
  let rootEl: HTMLDivElement | undefined;
  let editEl: HTMLTextAreaElement | undefined;
  let closing = true;
  let hadFocus = false;
  let openedAt = 0;
  let activeSeq = 0;
  let lastSize = "";

  const [payload, setPayload] = createSignal<TriggerPopupPayload | null>(null);
  const [items, setItems] = createSignal<TriggerPopupItem[]>([]);
  const [idx, setIdx] = createSignal(0);
  const [editing, setEditing] = createSignal(false);
  const [draft, setDraft] = createSignal("");
  const [focusedField, setFocusedField] = createSignal<string | null>(null);
  const [memPos, setMemPos] = createSignal<Record<string, number>>({});

  const selected = () => items()[idx()] ?? items()[0];
  const anyBlanks = createMemo(() => items().some((it) => hasInteractive(it.body)));
  const selectedText = () => selected()?.body ?? "";
  const blankState = createBlanks(selectedText);
  const selectedBlanks = () => (selected() ? blankState.list() : []);
  const interactiveBlanks = createMemo(() =>
    selectedBlanks().filter((b) => !b.auto || b.auto === "selection"),
  );
  const useCompactFields = createMemo(
    () => interactiveBlanks().length > 0 && isLongTemplate(selectedText()),
  );

  /** Whether all items belong to the same note (so the note title sits once in the quiet top line). */
  const sameNote = createMemo(() => {
    const list = items();
    return list.length > 0 && list.every((it) => it.noteId === list[0].noteId);
  });

  const labelOf = (it: TriggerPopupItem) =>
    sameNote() ? (it.version ?? it.title) : it.version ? `${it.title} · ${it.version}` : it.title;

  const targetWidth = () => (editing() || anyBlanks() ? 356 : 300);

  /** Sums natural heights of direct children so shrinking AND growing fit tightly without a scrollbar. */
  const measureHeight = (): number => {
    if (!rootEl) return 140;
    let total = 2; // 1px top + bottom border
    for (const child of Array.from(rootEl.children)) {
      const el = child as HTMLElement;
      total += Math.ceil(el.scrollHeight);
    }
    return Math.max(76, Math.min(380, total));
  };

  async function fitWindow(force = false) {
    await nextFrame();
    if (closing || !rootEl) return;
    const w = targetWidth();
    const h = measureHeight();
    const key = `${w}x${h}`;
    if (!force && key === lastSize) return;
    lastSize = key;
    await (await api()).resizeTriggerPopup(w, h).catch(() => {});
  }

  const focusFirstBlank = () => {
    const el = rootEl?.querySelector<HTMLElement>("[data-inline-blank]");
    if (el) {
      el.focus();
      if (el instanceof HTMLInputElement) el.select();
      return true;
    }
    return false;
  };

  async function resolvePlainText(it: TriggerPopupItem): Promise<string> {
    let clip = "";
    if (blanks(it.body).some((b) => b.auto === "clipboard")) {
      clip = (await (await api()).readClipboard().catch(() => "")).replace(/\s+$/, "");
    }
    return fill(it.body, { today: todayText(), clipboard: clip });
  }

  async function enterEdit(it: TriggerPopupItem | undefined) {
    if (!it || closing) return;
    const initial =
      anyBlanks() && selectedBlanks().length ? blankState.out() : await resolvePlainText(it);
    setDraft(initial);
    setEditing(true);
    await fitWindow(true);
    setTimeout(() => {
      if (!editEl) return;
      editEl.focus();
      editEl.setSelectionRange(editEl.value.length, editEl.value.length);
    }, 15);
  }

  async function dismiss() {
    if (closing) return;
    closing = true;
    hadFocus = false;
    setEditing(false);
    await (await api()).closeTriggerPopup().catch(() => {});
  }

  async function pasteText(it: TriggerPopupItem | undefined, text: string) {
    const p = payload();
    if (!it || !p || closing) return;
    closing = true;
    hadFocus = false;
    setEditing(false);
    if (it.version) void keepVersion(it.path, it.version);
    await (await api())
      .completeTriggerPopup(p.seq, text, it.noteId, p.shift, p.app)
      .catch((e) => console.warn("trigger paste", e));
  }

  async function pasteItem(it: TriggerPopupItem | undefined, fromCurrent = false) {
    if (!it || closing) return;
    if (editing()) {
      await pasteText(it, draft());
      return;
    }
    let text: string;
    if (fromCurrent && selectedBlanks().length) {
      text = blankState.out();
      void blankState.keep();
    } else {
      text = await resolvePlainText(it);
    }
    await pasteText(it, text);
  }

  function step(by: number) {
    const n = items().length;
    if (n < 2) return;
    setIdx((idx() + by + n) % n);
  }

  function stepFieldMemory(b: Blank, by: number): boolean {
    const past = blankState.memory()[b.name] ?? [];
    if (!past.length) return false;
    const cur = memPos()[b.name] ?? (past[0] === blankState.value(b) ? 0 : -1);
    const next = Math.min(past.length - 1, Math.max(-1, cur + by));
    setMemPos({ ...memPos(), [b.name]: next });
    blankState.set(b.name, next < 0 ? "" : past[next]);
    return true;
  }

  const pastOf = (b: Blank) => (blankState.memory()[b.name] ?? []).filter((m) => m !== blankState.value(b));

  const onKey = (e: KeyboardEvent) => {
    if (closing) return;
    const target = e.target as HTMLElement | null;
    const inBlank = !!target?.hasAttribute("data-inline-blank");

    if (editing()) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (items().length > 1 || anyBlanks()) {
          setEditing(false);
          void fitWindow(true);
          setTimeout(() => (anyBlanks() ? focusFirstBlank() : rootEl?.focus()), 15);
        } else {
          void dismiss();
        }
      }
      return;
    }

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

    // Pure choice list (no blanks): 1–9 pastes immediately, arrows/Tab navigate, Enter pastes, E edits inline.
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
      if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === "e" || e.key === "E")) {
        e.preventDefault();
        e.stopPropagation();
        void enterEdit(selected());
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

    // Blank/input mode: when focus isn't inside an input, 1–9 switches versions, E edits, Enter pastes.
    if (!inBlank) {
      const digit = !e.ctrlKey && !e.metaKey && !e.altKey && /^[1-9]$/.test(e.key) ? Number(e.key) : 0;
      if (digit >= 1 && digit <= items().length && items().length > 1) {
        e.preventDefault();
        e.stopPropagation();
        setIdx(digit - 1);
        return;
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === "e" || e.key === "E")) {
        e.preventDefault();
        e.stopPropagation();
        void enterEdit(selected());
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        void pasteItem(selected(), true);
      }
    }
  };

  // Focus the first blank and refit height when switching versions in blank mode.
  createEffect(() => {
    const cur = selected();
    const isEdit = editing();
    if (!cur || closing || isEdit) return;
    if (anyBlanks()) {
      void fitWindow();
      setTimeout(() => {
        if (!focusFirstBlank()) rootEl?.focus();
      }, 15);
    }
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
    lastSize = "";
    setEditing(false);
    setDraft("");
    setFocusedField(null);
    setMemPos({});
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

    // Measure rendered content and size the window BEFORE showing so it opens crisp with no scrollbar.
    await fitWindow(true);
    if (closing || p.seq !== activeSeq) return;
    await s.showWindow();
    openedAt = Date.now();
    if (document.hasFocus()) hadFocus = true;
    if (list.some((it) => hasInteractive(it.body))) {
      setTimeout(() => {
        if (!focusFirstBlank()) rootEl?.focus();
      }, 25);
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
    await s.listen({
      quit: () => void dismiss(),
      openNote: () => {},
      focus: () => !closing && (hadFocus = true),
      changed: () => {},
    });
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

  const showSubmitAction = () => editing() || anyBlanks();

  return (
    <div class="trigger-pop" ref={rootEl} tabindex="-1" role="dialog" aria-label="Expand trigger">
      <header class="tp-head" data-tauri-drag-region>
        <code class="tp-code">;{payload()?.trigger ?? ""}</code>
        <span class="tp-title">
          {sameNote() ? (selected()?.title ?? "") : `${items().length} matches`}
        </span>
        <Show when={showSubmitAction()}>
          <button
            type="button"
            class="tp-go"
            title="Paste (Enter)"
            onClick={() => void pasteItem(selected(), anyBlanks())}
          >
            ↵
          </button>
        </Show>
      </header>

      <Show
        when={!editing()}
        fallback={
          <div class="tp-edit">
            <textarea
              ref={editEl}
              class="tp-edit-input"
              rows={Math.min(8, Math.max(3, draft().split("\n").length + 1))}
              value={draft()}
              onInput={(e) => {
                setDraft(e.currentTarget.value);
                void fitWindow();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  e.stopPropagation();
                  void pasteItem(selected(), false);
                }
              }}
              aria-label="Edit text before pasting"
            />
          </div>
        }
      >
        <Show
          when={anyBlanks()}
          fallback={
            <div class="tp-list" role="listbox" aria-label="Trigger options">
              <For each={items()}>
                {(it, k) => (
                  <div
                    role="option"
                    aria-selected={k() === idx()}
                    class="tp-row"
                    classList={{ on: k() === idx() }}
                    onMouseEnter={() => setIdx(k())}
                    onClick={() => void pasteItem(it, false)}
                  >
                    <Show when={k() < 9}>
                      <span class="tp-num">{k() + 1}</span>
                    </Show>
                    <span class="tp-row-main">
                      <span class="tp-row-label">{labelOf(it)}</span>
                      <span class="tp-row-preview">{oneLine(it.body)}</span>
                    </span>
                    <button
                      type="button"
                      class="tp-edit-btn"
                      tabindex="-1"
                      title="Edit before pasting (E)"
                      aria-label={`Edit ${labelOf(it)}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setIdx(k());
                        void enterEdit(it);
                      }}
                    >
                      ✎
                    </button>
                  </div>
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

          <Show
            when={interactiveBlanks().length > 0}
            fallback={
              <div class="tp-body">
                <div class="tp-plain">{selectedText()}</div>
              </div>
            }
          >
            <Show
              when={useCompactFields()}
              fallback={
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
              }
            >
              <div class="tp-fields">
                <For each={interactiveBlanks()}>
                  {(b) => (
                    <div class="tp-field">
                      <label class="tp-field-label">{b.name}</label>
                      <Show
                        when={b.choices}
                        fallback={
                          <input
                            type="text"
                            data-inline-blank={b.name}
                            class="tp-field-input"
                            placeholder={b.value || b.name}
                            value={blankState.value(b)}
                            onFocus={() => setFocusedField(b.name)}
                            onBlur={() => setTimeout(() => focusedField() === b.name && setFocusedField(null), 150)}
                            onInput={(e) => blankState.set(b.name, e.currentTarget.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                e.stopPropagation();
                                void pasteItem(selected(), true);
                              } else if (e.key === "Escape") {
                                e.preventDefault();
                                e.stopPropagation();
                                void dismiss();
                              } else if (e.key === "ArrowUp" && stepFieldMemory(b, 1)) {
                                e.preventDefault();
                                e.stopPropagation();
                              } else if (e.key === "ArrowDown" && stepFieldMemory(b, -1)) {
                                e.preventDefault();
                                e.stopPropagation();
                              }
                            }}
                          />
                        }
                      >
                        <div class="tp-choices" role="radiogroup" aria-label={b.name}>
                          <For each={b.choices}>
                            {(choice) => (
                              <button
                                type="button"
                                role="radio"
                                data-inline-blank={b.name}
                                aria-checked={blankState.value(b) === choice}
                                class="inline-choice"
                                classList={{ on: blankState.value(b) === choice }}
                                onClick={() => blankState.set(b.name, choice)}
                                onKeyDown={(e) => {
                                  const n = Number(e.key);
                                  if (n >= 1 && n <= b.choices!.length) {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    blankState.set(b.name, b.choices![n - 1]);
                                  } else if (e.key === "Enter") {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    void pasteItem(selected(), true);
                                  } else if (e.key === "Escape") {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    void dismiss();
                                  }
                                }}
                              >
                                {choice}
                              </button>
                            )}
                          </For>
                        </div>
                      </Show>
                      <Show when={focusedField() === b.name && pastOf(b).length > 0}>
                        <div class="tp-past">
                          <For each={pastOf(b).slice(0, 3)}>
                            {(m) => (
                              <button
                                type="button"
                                class="tp-past-chip"
                                onMouseDown={(e) => {
                                  e.preventDefault();
                                  blankState.set(b.name, m);
                                }}
                              >
                                {m.length > 28 ? `${m.slice(0, 28)}…` : m}
                              </button>
                            )}
                          </For>
                        </div>
                      </Show>
                    </div>
                  )}
                </For>
                <div class="tp-field-preview">{oneLine(blankState.out())}</div>
              </div>
            </Show>
          </Show>
        </Show>
      </Show>
    </div>
  );
}
