// The stage beside the list for a thing to copy or an inbox capture. It looks like a page: the same column, the same
// title, and one line of words under the text for what can be done with it.
// - To copy: the text with its `{{blanks}}` filled in place (InlineTemplate), the versions as words by the title.
//   Tab steps through blanks, Alt ←/→ versions.
// - Inbox: the capture, and numbered places to file it; s asks Claude, whose picks take the first places (✦) rather
//   than adding a row. Filing or deleting moves on to the next capture.

import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { api, errText, type AiSuggestion, type Note } from "../api";
import { withoutCopies } from "../notes/conflict";
import { createBlanks, keepVersion, lastVersions } from "../collection/BlankFields";
import InlineTemplate from "../collection/InlineTemplate";
import { copyFilled } from "../collection/copyItem";
import { copyBody, snippetsOf, writtenTrigger } from "../collection/snippetText";
import { hasVersions, lastFirst, versionsOf } from "../collection/versions";
import { placeRows, type Row, type Target } from "../inbox/Destination";
import { filedCounts } from "../inbox/file";
import { Act, ago, folderName, say, typing } from "../ui";
import type { Anchor } from "../inbox/Destination";
import { kindOf } from "./faces";
import { faces } from "./Mark";
import { codePreview, looksLikeCode } from "./preview";

const QUICK_PLACES = 6;
const TRAY_SLOTS = 3;

export default function Sheet(p: {
  id: number;
  copies: number;
  aiReady: boolean;
  onClose(): void;
  onEdit(id: number): void;
  /** `from`: the button pressed, so the list of places opens beside it. */
  onMove(note: Note, from?: Anchor): void;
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
  /** "Copy as…" is open. */
  const [ways, setWays] = createSignal(false);
  let hostEl: HTMLDivElement | undefined;
  let moveBtn: HTMLButtonElement | undefined;
  const move = (n: Note) => {
    const r = moveBtn?.getBoundingClientRect();
    p.onMove(n, r && { x: r.left, y: r.top - 8, up: true });
  };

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
        setWays(false);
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
    return !!n && !inbox() && kindOf(n.folder) === "code" && looksLikeCode(text());
  };
  /** The `;trigger` that pastes what is shown, from any app when that is on. */
  const trigger = () => {
    const n = note();
    return n && !inbox() ? writtenTrigger(snippetsOf(n.title, n.body), version()?.name) : "";
  };
  const [everywhere, setEverywhere] = createSignal(true);
  onMount(() => void api().then((s) => s.triggerStatus()).then((t) => setEverywhere(t.active), () => {}));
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
    else move(n);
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
    if (ways()) {
      // The small list has the keys while it is open: its buttons take Enter and Tab themselves.
      if (e.key === "Escape") setWays(false);
      else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const all = [...(hostEl?.querySelectorAll<HTMLElement>(".copy-ways button") ?? [])];
        const at = all.indexOf(document.activeElement as HTMLElement);
        all[(at + (e.key === "ArrowDown" ? 1 : all.length - 1) + all.length) % all.length]?.focus();
      } else return;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (p.inline && document.querySelector(".scrim, .scrim-clear")) return;
    if (e.key === "Escape") {
      if (p.inline) return;
      p.onClose();
    } else if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight") && versions().length > 1) {
      stepVersion(e.key === "ArrowLeft");
    } else if (e.key === "Enter" && !typing(e) && !e.ctrlKey && !e.metaKey) {
      // Enter on a button reached with Tab presses that button.
      if ((e.target as HTMLElement | null)?.closest(".stage-foot, .qb-versions")) return;
      if (inbox() && !(slots()[0]?.ai && file(n, slots()[0]))) move(n);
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
    else if (e.key === "m") move(n);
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
            class="lsheet direct-sheet" classList={{ "kind-code": isCode() }}
            role={p.inline ? "region" : "dialog"}
            aria-label={n().title}
          >
            <Show
              when={!inbox()}
              fallback={
                <>
                  <div class="direct-sheet-body">
                    <p class="stage-when">{ago(n().modifiedAt)}</p>
                    <div class="inbox-capture-text">{n().body.trim() || "(empty capture)"}</div>
                  </div>
                  <footer class="stage-foot" role="group" aria-label="File this capture">
                    <span>File to</span>
                    <For each={slots()}>
                      {(sl, k) => (
                        <button type="button" class="act" classList={{ ai: sl.ai }} onClick={() => file(n(), sl)} title={sl.ai ? sl.s.why : undefined}>
                          <span class="act-key">{k() + 1}</span>
                          <Show when={sl.ai}>
                            <span class="spark" aria-label="Claude's pick">
                              ✦
                            </span>
                          </Show>
                          <span class="act-name">{sl.label}</span>
                        </button>
                      )}
                    </For>
                    <Act key="m" name="More" ref={(el) => (moveBtn = el)} onClick={() => move(n())} />
                    <span class="acts-end">
                      <Show when={sugg() !== "loading"} fallback={<span class="ai-thinking small">Claude is looking…</span>}>
                        <Show when={!Array.isArray(sugg())}>
                          <Act key="s" name="Suggest" onClick={suggest} />
                        </Show>
                      </Show>
                      <Act key="e" name="Edit" onClick={() => p.onEdit(n().id)} />
                      <Show when={p.onLater}>
                        <Act key="l" name="Later" onClick={() => p.onLater?.(n())} />
                      </Show>
                      <Act key="d" name="Delete" onClick={() => p.onDelete(n())} />
                    </span>
                  </footer>
                </>
              }
            >
              <div class="direct-sheet-body">
                <header class="copy-head">
                  <h1 class="lsheet-title">{n().title}</h1>
                  <Show when={trigger()}>
                    <span class="card-trigger">
                      Type <span class="trigger">;{trigger()}</span> {everywhere() ? "in any app" : "while you write in Petrel"}
                    </span>
                  </Show>
                  <Show when={versions().length > 1}>
                    <div class="qb-versions" role="tablist" aria-label="Versions" title="Alt ← →">
                      <For each={versions()}>
                        {(v, i) => (
                          <button type="button" role="tab" class="qb-ver" aria-selected={i() === vi()} classList={{ on: i() === vi() }} onClick={() => setVi(i())}>
                            {v.name}
                          </button>
                        )}
                      </For>
                    </div>
                  </Show>
                </header>
                <div class="copy-text">
                  <Show when={isCode() && cp().lang}>
                    <div class="picker-peek-lang">{cp().lang}</div>
                  </Show>
                  <InlineTemplate text={isCode() ? cp().text : text()} state={state} code={isCode()} onSubmit={() => void copy("plain")} />
                </div>
              </div>
              <footer class="stage-foot" role="group" aria-label={`What to do with ${n().title}`}>
                <button type="button" class="btn primary main-act" onClick={() => void copy("plain")}>
                  {flashed() ? "Copied" : "Copy"} <span class="main-key">↵</span>
                </button>
                <span class="copy-as">
                  <button type="button" class="act" aria-haspopup="menu" aria-expanded={ways()} onClick={() => (setWays(!ways()), queueMicrotask(() => hostEl?.querySelector<HTMLElement>(".copy-ways button")?.focus()))}>
                    <span class="act-name">Copy as…</span>
                  </button>
                  <Show when={ways()}>
                    <div class="scrim-clear" onMouseDown={() => setWays(false)} />
                    <div class="menu mini copy-ways" role="menu">
                      <button type="button" role="menuitem" class="mini-row" onClick={() => (setWays(false), void copy("markdown"))}>
                        Markdown, with its title
                      </button>
                      <Show when={fields().length}>
                        <button type="button" role="menuitem" class="mini-row" onClick={() => (setWays(false), void copy("raw"))}>
                          With the blanks unfilled
                        </button>
                      </Show>
                    </div>
                  </Show>
                </span>
                <span class="acts-end">
                  <Act key="e" name="Edit" onClick={() => p.onEdit(n().id)} />
                  <Act key="m" name="Move" ref={(el) => (moveBtn = el)} onClick={() => move(n())} />
                  <Act key="d" name="Delete" onClick={() => p.onDelete(n())} />
                </span>
              </footer>
            </Show>
          </div>
        )}
      </Show>
    </div>
  );
}
