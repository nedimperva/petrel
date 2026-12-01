// The stage beside the workspace list for a thing to copy or an inbox capture. No modals.
// - To copy: the card holds everything: the text with its `{{blanks}}` filled in place (InlineTemplate), the
//   versions as words by the title, and Copy in the card's own foot. Tab steps through blanks, Alt ←/→ versions.
// - Inbox: the capture, and under it one tray pinned to the foot of the stage, always one line in the same
//   place. Its numbered slots hold the usual places; s asks Claude, whose picks take the first slots (✦)
//   rather than adding a row. Filing or deleting moves on to the next capture.

import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { api, errText, type AiSuggestion, type Note } from "../api";
import { withoutCopies } from "../notes/conflict";
import { createBlanks, keepVersion, lastVersions } from "../collection/BlankFields";
import InlineTemplate from "../collection/InlineTemplate";
import { copyFilled } from "../collection/copyItem";
import { copyBody } from "../collection/snippetText";
import { hasVersions, lastFirst, versionsOf } from "../collection/versions";
import { placeRows, type Row, type Target } from "../inbox/Destination";
import { filedCounts } from "../inbox/file";
import { ago, folderName, say, typing } from "../ui";
import { kindOf } from "./Card";
import { faces, hueClass } from "./Mark";
import { codePreview } from "./preview";

const QUICK_PLACES = 6;
const TRAY_SLOTS = 3;

export default function Sheet(p: {
  id: number;
  copies: number;
  aiReady: boolean;
  onClose(): void;
  onEdit(id: number): void;
  onMove(note: Note): void;
  onFileTarget?(note: Note, t: Target): void;
  onFile(note: Note, s: AiSuggestion): void;
  onLater?(note: Note): void;
  onDelete(note: Note): void;
  onAiSetup(): void;
  inline?: boolean;
  disabled?: boolean;
  onCopied?: () => void;
}) {
  const [note, setNote] = createSignal<Note | null>(null);
  const [last, setLast] = createSignal<Record<string, string>>({});
  const [vi, setVi] = createSignal(0);
  const [sugg, setSugg] = createSignal<AiSuggestion[] | "loading" | null>(null);
  const [places, setPlaces] = createSignal<Row[]>([]);
  const [flashed, setFlashed] = createSignal(false);
  let flashTimer: ReturnType<typeof setTimeout> | undefined;
  let hostEl: HTMLDivElement | undefined;

  onMount(() => void lastVersions().then(setLast, () => {}));

  async function loadPlaces(excludeId: number) {
    const s = await api();
    const [folders, recent, used] = await Promise.all([s.noteFolders(), s.listNotes({ limit: 8 }), filedCounts()]);
    const fs = folders.map((f) => f.path).filter((f) => f !== "inbox" && !f.startsWith("."));
    setPlaces(
      placeRows("", fs, recent.filter((n) => n.folder !== "inbox" && n.id !== excludeId), used, "").slice(0, QUICK_PLACES),
    );
  }

  createEffect(
    on(
      () => p.id,
      (id) => {
        setVi(0);
        setSugg(null);
        void api()
          .then((s) => s.peekNote(id))
          .then((n) => {
            if (p.id !== id) return;
            setNote(n);
            if (n.folder === "inbox") void loadPlaces(n.id);
          })
          .catch(() => {});
      },
    ),
  );

  const body = () => {
    const n = note();
    return n ? copyBody(n, faces()) : "";
  };
  const versions = createMemo(() => {
    const n = note();
    return n && hasVersions(n.folder, faces()) ? lastFirst(versionsOf(body()), last()[n.path]) : [];
  });
  const version = () => versions()[vi() % Math.max(1, versions().length)];
  const text = () => version()?.text ?? body();
  const state = createBlanks(text);
  const fields = state.list;
  const filled = state.out;
  const inbox = () => note()?.folder === "inbox";
  const isCode = () => {
    const n = note();
    return !!n && !inbox() && kindOf(n.folder) === "code";
  };
  const cp = () => codePreview(text());
  /** The tray's numbered slots: Claude's picks first once asked for (marked ✦), then the usual places. */
  type Slot = { ai: true; s: AiSuggestion; label: string } | { ai: false; r: Row; label: string };
  const slots = createMemo((): Slot[] => {
    const sg = Array.isArray(sugg()) ? withoutCopies(sugg() as AiSuggestion[]).slice(0, 2) : [];
    const taken = (r: Row) =>
      sg.some((s) => (s.kind === "merge" ? r.t.kind === "note" && r.t.id === s.noteId : r.t.kind === "folder" && r.t.folder === s.folder));
    return [
      ...sg.map((s): Slot => ({ ai: true, s, label: s.kind === "merge" ? s.title : folderName(s.folder) })),
      ...places()
        .filter((r) => !taken(r))
        .map((r): Slot => ({ ai: false, r, label: r.t.kind === "day" ? "Today" : r.label })),
    ].slice(0, TRAY_SLOTS);
  });
  function file(n: Note, slot: Slot | undefined) {
    if (!slot) return false;
    if (slot.ai) p.onFile(n, slot.s);
    else if (p.onFileTarget) p.onFileTarget(n, slot.r.t);
    else p.onMove(n);
    return true;
  }

  function stepVersion(back: boolean) {
    const n = versions().length;
    setVi((vi() + (back ? n - 1 : 1)) % n);
  }

  async function copy(mode: "plain" | "markdown" | "raw" = "plain") {
    const n = note();
    if (!n) return;
    const out = mode === "raw" ? text() : mode === "markdown" ? `# ${n.title}\n\n${filled()}` : filled();
    if (mode !== "raw") void state.keep();
    if (version()) void keepVersion(n.path, version()!.name);
    if (await copyFilled(n, out)) {
      setFlashed(true);
      clearTimeout(flashTimer);
      flashTimer = setTimeout(() => setFlashed(false), 900);
      p.onCopied?.();
      if (!p.inline) p.onClose();
    }
  }

  async function suggest() {
    const n = note();
    if (!n) return;
    if (!p.aiReady) return p.onAiSetup();
    setSugg("loading");
    try {
      setSugg(await (await api()).aiSuggestHome(n.id));
    } catch (e) {
      setSugg(null);
      say(errText(e), { error: true });
    }
  }

  const key = (e: KeyboardEvent) => {
    const n = note();
    if (!n || p.disabled) return;
    if (p.inline && document.querySelector(".scrim")) return;
    if (e.key === "Escape") {
      if (p.inline) return;
      p.onClose();
    } else if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight") && versions().length > 1) {
      stepVersion(e.key === "ArrowLeft");
    } else if (e.key === "Enter" && !typing(e) && !e.ctrlKey && !e.metaKey) {
      if (inbox() && !(slots()[0]?.ai && file(n, slots()[0]))) p.onMove(n);
      else void copy("plain");
    } else if (typing(e) || e.ctrlKey || e.metaKey || e.altKey) {
      return;
    } else if (e.key === "Tab" && !inbox() && fields().length) {
      const first = hostEl?.querySelector<HTMLElement>("[data-inline-blank]");
      if (first) {
        first.focus();
        if (first instanceof HTMLInputElement) first.select();
      } else return;
    } else if (e.key === "e") p.onEdit(n.id);
    else if (e.key === "c" && !inbox()) void copy("plain");
    else if (e.key === "m") p.onMove(n);
    else if (inbox() && e.key === "s") void suggest();
    else if (inbox() && e.key === "l" && p.onLater) p.onLater(n);
    else if (e.key === "d" || e.key === "Delete") p.onDelete(n);
    else if (inbox() && /^[1-9]$/.test(e.key)) {
      if (!file(n, slots()[Number(e.key) - 1])) return;
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };
  onMount(() => document.addEventListener("keydown", key, true));
  onCleanup(() => {
    clearTimeout(flashTimer);
    document.removeEventListener("keydown", key, true);
  });

  return (
    <div class={p.inline ? "sheet-inline" : "scrim sheet-scrim"} onMouseDown={(e) => !p.inline && e.target === e.currentTarget && p.onClose()}>
      <Show when={note()}>
        {(n) => (
          <div
            ref={hostEl}
            class={`lsheet direct-sheet ${hueClass(n().folder)} kind-${kindOf(n().folder)}`}
            classList={{ flash: flashed() }}
            role={p.inline ? "region" : "dialog"}
            aria-label={n().title}
          >
            <Show
              when={!inbox()}
              fallback={
                <>
                  <div class="direct-sheet-body">
                    <div class="inbox-meta">
                      <span>Captured {ago(n().modifiedAt)}</span>
                      <span class="grow" />
                      <button type="button" class="qb-key" onClick={() => p.onEdit(n().id)}>
                        <b>e</b> edit
                      </button>
                    </div>
                    <div class="inbox-capture-text">{n().body.trim() || "(empty capture)"}</div>
                  </div>
                  <footer class="inbox-tray" role="group" aria-label="File this capture">
                    <span class="muted">File to</span>
                    <For each={slots()}>
                      {(sl, k) => (
                        <button type="button" class="tray-slot" classList={{ ai: sl.ai }} onClick={() => file(n(), sl)} title={sl.ai ? sl.s.why : undefined}>
                          <span class="tray-num">{k() + 1}</span>
                          <Show when={sl.ai}>
                            <span class="spark" aria-label="Claude's pick">
                              ✦
                            </span>
                          </Show>
                          <span class="tray-label">{sl.label}</span>
                        </button>
                      )}
                    </For>
                    <button type="button" class="tray-slot" onClick={() => p.onMove(n())}>
                      <span class="tray-num">m</span>
                      <span class="tray-label">more…</span>
                    </button>
                    <span class="grow" />
                    <Show
                      when={sugg() !== "loading"}
                      fallback={<span class="ai-thinking small">Claude is looking…</span>}
                    >
                      <Show when={!Array.isArray(sugg())}>
                        <button type="button" class="qb-key" onClick={suggest}>
                          <b>s</b> suggest
                        </button>
                      </Show>
                    </Show>
                    <Show when={p.onLater}>
                      <button type="button" class="qb-key" onClick={() => p.onLater?.(n())}>
                        <b>l</b> later
                      </button>
                    </Show>
                    <button type="button" class="qb-key" onClick={() => p.onDelete(n())}>
                      <b>d</b> delete
                    </button>
                  </footer>
                </>
              }
            >
              <div class="direct-sheet-body">
                <header class="copy-head">
                  <div class="copy-head-line">
                    <h1 class="lsheet-title">{n().title}</h1>
                    <Show when={versions().length > 1}>
                      <div class="qb-versions" role="tablist" aria-label="Versions">
                        <For each={versions()}>
                          {(v, i) => (
                            <button type="button" role="tab" class="qb-ver" aria-selected={i() === vi()} classList={{ on: i() === vi() }} onClick={() => setVi(i())}>
                              {v.name}
                            </button>
                          )}
                        </For>
                      </div>
                    </Show>
                  </div>
                  <div class="copy-head-meta">
                    <span>
                      {p.copies ? `copied ${p.copies}× · ` : ""}edited {ago(n().modifiedAt)}
                    </span>
                    <span class="grow" />
                    <button type="button" class="qb-key" onClick={() => p.onEdit(n().id)}>
                      <b>e</b> edit
                    </button>
                    <button type="button" class="qb-key" onClick={() => p.onMove(n())}>
                      <b>m</b> move
                    </button>
                    <button type="button" class="qb-key" onClick={() => p.onDelete(n())}>
                      <b>d</b> delete
                    </button>
                  </div>
                </header>
                <div class="direct-copy-card" classList={{ code: isCode(), flash: flashed() }}>
                  <div class="copy-card-text">
                    <Show when={isCode() && cp().lang}>
                      <div class="picker-peek-lang">{cp().lang}</div>
                    </Show>
                    <InlineTemplate text={isCode() ? cp().text : text()} state={state} code={isCode()} onSubmit={() => void copy("plain")} />
                  </div>
                  <div class="copy-card-foot">
                    <button type="button" class="btn small primary" onClick={() => void copy("plain")}>
                      {flashed() ? "Copied" : "Copy"}
                    </button>
                    <button type="button" class="qb-link" onClick={() => void copy("markdown")}>
                      As Markdown
                    </button>
                    <Show when={fields().length}>
                      <button type="button" class="qb-link" onClick={() => void copy("raw")}>
                        With the blanks
                      </button>
                    </Show>
                    <span class="grow" />
                    <span class="muted small">
                      <Show when={fields().length}>Tab next blank · </Show>
                      <Show when={versions().length > 1}>Alt ← → version · </Show>Enter copy
                    </span>
                  </div>
                </div>
              </div>
            </Show>
          </div>
        )}
      </Show>
    </div>
  );
}
