// The main window: one column on the left (Rail.tsx) and the page.
// - The column holds the places, or, in their place, the list you opened: a collection, the inbox, the open tasks.
//   ‹ or Esc goes back to the places. There is never a third column.
// - The page keeps one position and one width whatever is open beside it (`--col-left` in tokens.css).
// - Ctrl E reads the note in place; Ctrl . shows what is about it in the margin, Ctrl H its history.
// - Ctrl 0 hides the column; Ctrl K finds, runs commands, or asks Claude.

import "./styles/library.css";
import "./styles/day.css";
import "./styles/margin.css";
import "./styles/panels.css";
import "./styles/sidebar.css";
import "./styles/settings.css";

import { createEffect, createResource, createSignal, For, lazy, on, onCleanup, onMount, Show, Suspense } from "solid-js";
import { api, errText, inTauri, type AiStatus, type AiSuggestion, type Conflict, type Note, type NoteSummary, type ScanReport } from "./api";
import { copyBody } from "./collection/snippetText";
import { plainText } from "./copy";
import { forgetSnippets } from "./editor/snippets";
import { showSteps, startSteps, stepDone, STEPS_KEY } from "./firstSteps";
import Destination, { type Anchor, type Target } from "./inbox/Destination";
import { calledBy, fileCapture, isCapture } from "./inbox/file";
import { keepUntil, laterOf, parseLater } from "./inbox/later";
import { addDays, JOURNAL, listName, today } from "./journal/days";
import Petrel from "./joy/Petrel";
import { typingSound } from "./joy/sound";
import { keyLabel, matches, parseKeyMap, setCustomKeys, setSystemKeys } from "./keys";
import { loadLibrary } from "./library/data";
import FacePicker from "./library/FacePicker";
import { toCopy, topOf } from "./library/faces";
import { faces, loadFaces } from "./library/Mark";
import Sheet from "./library/Sheet";
import WorkspaceList from "./library/WorkspaceList";
import Beside, { type BesideHandle } from "./note/Beside";
import NotePage, { type NotePageHandle } from "./note/NotePage";
import { reveal, watchQuiet } from "./note/quiet";
import { flushBeforeLeaving } from "./notes/saver";
import CommandBar, { type Command } from "./palette/CommandBar";
import { pushRecent } from "./palette/match";
import Tasks from "./palette/Tasks";
import { applyPrefs, changePref, parsePrefs, prefs, setPrefs, stepSize } from "./settings/prefs";
import type { Section } from "./settings/Settings";
import Shortcuts from "./Shortcuts";
import { RailFoot, RailTop } from "./Rail";
import Sidebar, { type Place } from "./Sidebar";
import { syncStatus, watchSync } from "./sync";
import TitleBar from "./TitleBar";
import { folderName, say, ToastView, typing, undoLast } from "./ui";
import UpdateNotice from "./UpdateNotice";
import { setBeforeInstall, watchUpdates } from "./updates";

const Settings = lazy(() => import("./settings/Settings"));
const Week = lazy(() => import("./journal/Week"));
const Trash = lazy(() => import("./palette/Trash"));
const Settle = lazy(() => import("./library/Settle"));

type Pane = null | { kind: "tasks" } | { kind: "list"; place: string };
type Stage =
  | { kind: "note"; id: number | null; folder: string; day?: string; focus?: boolean }
  | { kind: "copy"; id: number; folder: string }
  | { kind: "settle"; conflict: Conflict }
  | { kind: "week" }
  | { kind: "inbox-clear" };

/** A page to come back to. */
interface Spot {
  id: number | null;
  folder: string;
  day?: string;
  week?: true;
  /** What it is called, for "Back to …". */
  name: string;
}

const NEW_FOLDER = "inbox";
const RESUME_MS = 10 * 60 * 1000;
const SIDEBAR_DOCK_PX = 900;
/** The window from which the margin has room beside the text, with the sidebar and without it (`margin.css`). */
const MARGIN_BESIDE_PX = 1192;
const MARGIN_ALONE_PX = 1180;
const RECENT_MAX = 12;
const SWITCH_SHOW_MS = 280;
const LATER_KEY = "ui.review.later";

const summaryOf = (n: Note): NoteSummary => ({
  id: n.id,
  path: n.path,
  folder: n.folder,
  title: n.title,
  preview: n.body.slice(0, 200),
  tags: n.tags,
  pinned: n.pinned,
  modifiedAt: n.modifiedAt,
});

async function summaries(ids: number[]): Promise<NoteSummary[]> {
  const s = await api();
  const ns = await Promise.all(ids.map((id) => s.peekNote(id).then(summaryOf, () => null)));
  return ns.filter((n): n is NoteSummary => !!n);
}

export default function App() {
  const [pane, setPane] = createSignal<Pane>(null);
  const [lastPlace, setLastPlace] = createSignal<string>("inbox");
  const [stage, setStage] = createSignal<Stage>({ kind: "note", id: null, folder: NEW_FOLDER, focus: true });
  /** The open task picked last in Open tasks, shown on its note's page when that loads. */
  let taskLine: string | null = null;
  const [readMode, setReadMode] = createSignal(false);
  const [inspector, setInspector] = createSignal<"about" | "history" | null>(null);
  /** The history lies over the margin: closing it shows the margin again when that was open. */
  let underHistory = false;
  /** The margin, remembered for the next start. */
  const showMargin = (what: "about" | "history" | null) => {
    if (what === "history") underHistory = inspector() === "about";
    else if (what === null && inspector() === "history" && underHistory) what = "about";
    setInspector(what);
    if (what !== "history") void api().then((s) => s.setUiSetting("ui.about", what ? "1" : "0")).catch(() => {});
  };
  /** Beside the text, where it is part of the page; else it lies over the text, and Esc puts it away. */
  const marginFits = () => innerWidth >= (docked() ? MARGIN_BESIDE_PX : MARGIN_ALONE_PX);
  /** The margin on or off. A note beside has its place, so asking for the margin puts that note away. */
  const toggleMargin = async (what: "about" | "history") => {
    const covered = beside() !== null;
    if (covered) await closeBeside(false);
    if (!covered || inspector() !== what) showMargin(inspector() === what ? null : what);
  };
  const toggleAbout = () => void toggleMargin("about");
  const findRelated = async () => {
    if (beside() !== null) await closeBeside(false);
    showMargin("about");
    page?.findRelated();
  };
  const [bar, setBar] = createSignal<"all" | "notes" | "beside" | "about" | null>(null);
  const [asking, setAsking] = createSignal<{ id: number; title: string; ask?: string } | null>(null);
  const [askAll, setAskAll] = createSignal("");
  /** What Ctrl K opens with, when the Quick Bar sent it on. */
  const [findWith, setFindWith] = createSignal("");
  const [beside, setBeside] = createSignal<number | null>(null);
  const [besidePlace, setBesidePlace] = createSignal("");

  const [sideOn, setSideOn] = createSignal(innerWidth >= SIDEBAR_DOCK_PX);
  const [wide, setWide] = createSignal(innerWidth >= SIDEBAR_DOCK_PX);
  // An open list is beside the page even on a narrow window: it is what you are working through.
  const docked = () => sideOn() && (wide() || pane() !== null);
  let sidePref = true;
  /** Hidden by you, shown for now because you asked for a list. */
  let lent = false;
  let stayOpen = false;
  const showList = (next: Pane) => {
    if (!sideOn()) {
      lent = true;
      setSideOn(true);
    }
    setPane(next);
    // Asked for while the rest is faded by typing: it comes up whole.
    reveal("side");
  };
  createEffect(
    on(
      () => pane() !== null,
      (open) => {
        if (open) return;
        if ((lent || !wide()) && !stayOpen) setSideOn(false);
        lent = stayOpen = false;
      },
      { defer: true },
    ),
  );
  const toggleSide = () => {
    const on = !sideOn();
    if (on) reveal("side");
    lent = false;
    setSideOn(on);
    if (wide()) {
      sidePref = on;
      void api().then((s) => s.setUiSetting("ui.sidebar", on ? "1" : "0")).catch(() => {});
    }
  };

  /** The page you were on when you opened the list beside it: Esc puts it back. */
  const [cameFrom, setCameFrom] = createSignal<Spot | null>(null);
  /** The page beside the list was picked with a click or Enter. One the list only showed gives way on Esc. */
  let picked = false;

  let besideH: BesideHandle | undefined;
  let page: NotePageHandle | undefined;
  const [recent, setRecent] = createSignal<number[]>([]);
  const [noteFolder, setNoteFolder] = createSignal<string | null>(null);
  const [switcher, setSwitcher] = createSignal<{ ids: number[]; i: number; shown: boolean; notes: NoteSummary[] } | null>(null);
  const [settings, setSettings] = createSignal<false | Section | "all">(false);
  const [moving, setMoving] = createSignal<{ note: Note; anchor?: Anchor } | null>(null);
  const [movingMany, setMovingMany] = createSignal<NoteSummary[] | null>(null);
  const [facing, setFacing] = createSignal<string | null>(null);
  const [trashOpen, setTrash] = createSignal(false);
  const [keysOpen, setKeysOpen] = createSignal(false);
  const [laterMap, setLaterMap] = createSignal<Record<string, number>>({});
  const snoozed = () => laterOf(laterMap(), Date.now());

  const [notice, setNotice] = createSignal<string | null>(null);
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  const tell = (text: string) => {
    setNotice(text);
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => setNotice(null), 5000);
  };
  const [ai, setAi] = createSignal<AiStatus>({ ready: false, model: "", fastModel: "", error: null });
  const [root, setRoot] = createSignal("");
  const [rev, setRev] = createSignal(0);
  const [pinRev, setPinRev] = createSignal(0);

  // Load collection/inbox data whenever the list pane is open.
  const [lib] = createResource(() => (pane()?.kind === "list" ? rev() + 1 : false), loadLibrary);

  let barClosedAt = 0;
  let lastGo = 0;
  const panels = { trash: false };
  const openPanel = (which: keyof typeof panels, set: (on: boolean) => void) => {
    panels[which] = Date.now() - barClosedAt < 400;
    set(true);
  };
  const closePanel = (which: keyof typeof panels, set: (on: boolean) => void) => {
    set(false);
    const back = panels[which];
    const at = Date.now();
    setTimeout(() => {
      if (back && lastGo < at) setBar("all");
      else page?.focus();
    });
  };

  const current = () => (stage().kind === "note" ? (page?.note() ?? null) : null);
  const onNote = () => stage().kind === "note" && !!current();

  const onDay = () => {
    const st = stage();
    if (st.kind !== "note") return null;
    if (st.day) return st.day;
    const n = page?.note();
    return n && n.folder === JOURNAL && /^\d{4}-\d{2}-\d{2}$/.test(n.title) ? n.title : null;
  };

  const notSaved = () => say("Could not save the note. It is still open; try again.", { error: true });
  const flushPage = () => flushBeforeLeaving(stage().kind === "note" ? page : undefined, notSaved);
  const flushBeside = () => flushBeforeLeaving(stage().kind === "note" ? besideH : undefined, notSaved);
  const flushVisible = async () => await flushPage() && await flushBeside();

  async function setNoteStage(next: { id: number | null; folder: string; day?: string; focus?: boolean }) {
    lastGo = Date.now();
    if (!(await flushPage())) return;
    if (next.id !== null && next.id === beside() && !(await closeBeside(false))) return;
    // The history was asked for one note: the next one opens as it is, not as it was.
    if (inspector() === "history" && next.id !== current()?.id) showMargin(null);
    setReadMode(false);
    setStage({ kind: "note", ...next });
    setRev((r) => r + 1);
  }

  /** Called before a list opens: what is on the page now is what Esc comes back to. From one list to another it stays
   * the page the first one was opened from. */
  const markPage = async () => {
    const st = stage();
    if (!(await flushVisible())) return false;
    picked = false;
    if (pane() !== null) return true;
    if (st.kind === "week") {
      setCameFrom({ id: null, folder: JOURNAL, week: true, name: "This week" });
      return true;
    }
    const n = current();
    const day = onDay() ?? undefined;
    if (st.kind === "note") setCameFrom({ id: n?.id ?? null, folder: n?.folder ?? st.folder, day, name: day ? (day === today() ? "Today" : listName({ folder: JOURNAL, title: day })) : (n && listName(n)) || "the new page" });
    return true;
  };

  /** Back to the page the list was opened from, the cursor where it was. */
  const goBack = async () => {
    const to = cameFrom();
    setCameFrom(null);
    if (to?.week) return showWeek();
    if (to && stage().kind === "note" && (current()?.id ?? null) === to.id && (onDay() ?? undefined) === to.day) return page?.focus();
    if (to?.day) return openDay(to.day);
    if (to && to.id === null) return newNote(to.folder);
    return openBefore(to?.id ?? null);
  };

  /** The note given, or the one open before it, whichever is still there. A new page only when there is none. */
  const openBefore = async (first: number | null, but?: number) => {
    const s = await api();
    for (const id of [first, ...recent()]) {
      if (id === null || id === but) continue;
      const n = await s.peekNote(id).catch(() => null);
      if (n && (id === first || n.folder !== "inbox")) return setNoteStage({ id, folder: n.folder, focus: true });
    }
    return newNote();
  };

  const openNote = (id: number, keepPane = false) => {
    if (!keepPane) setPane(null);
    return setNoteStage({ id, folder: "", focus: true });
  };

  /** Opens a note with the face its list gives it, its list beside it: a thing to copy as its card, a capture with its
   * filing line. A page opens as itself. */
  const open = async (id: number, keepPane = false) => {
    const n = await (await api()).peekNote(id).catch(() => null);
    if (!n) return openNote(id, keepPane);
    const place = isCapture(n) && !snoozed().has(n.path) ? "inbox" : toCopy(n.folder, faces()) ? `c:${topOf(n.folder)}` : null;
    if (!place) return openNote(id, keepPane);
    const pn = pane();
    if (pn?.kind !== "list" || pn.place !== place) {
      if (!(await openPlace(place))) return;
    }
    if (!(await flushVisible())) return;
    setStage({ kind: "copy", id, folder: n.folder });
  };

  const openSettle = async (c: Conflict) => {
    if (!(await flushVisible())) return;
    if (pane()?.kind !== "list" || (pane() as { place: string }).place !== "inbox") {
      if (!(await openPlace("inbox"))) return;
    }
    setStage({ kind: "settle", conflict: c });
  };

  const newNote = (folder?: string) => {
    if (!folder) setPane(null);
    return setNoteStage({ id: null, folder: folder ?? NEW_FOLDER, focus: true });
  };

  const openDay = async (day: string) => {
    setPane(null);
    const n = await (await api()).dayNote(day).catch(() => null);
    return setNoteStage({ id: n?.id ?? null, folder: JOURNAL, day, focus: true });
  };

  /** The week, as a page. Esc on it goes back to the page it was opened from, also after a look at one of its lists. */
  let beforeWeek: Spot | null = null;
  const [weekBack, setWeekBack] = createSignal("the page");
  const showWeek = () => {
    lastGo = Date.now();
    setPane(null);
    setReadMode(false);
    setStage({ kind: "week" });
  };
  const openWeek = async () => {
    if (stage().kind === "week" && pane() === null) return;
    if (!(await markPage())) return;
    const from = cameFrom();
    if (!from?.week) (beforeWeek = from), setWeekBack(from?.name ?? "the page");
    setCameFrom(null);
    showWeek();
  };
  const leaveWeek = () => {
    setCameFrom(beforeWeek);
    beforeWeek = null;
    void goBack();
  };

  const openPlace = async (place: string) => {
    if (!(await markPage())) return false;
    setLastPlace(place);
    showList({ kind: "list", place });
    setReadMode(false);
    setRev((r) => r + 1);
    return true;
  };

  const openTasksPane = async () => {
    if (!(await markPage())) return;
    showList({ kind: "tasks" });
    setReadMode(false);
    setRev((r) => r + 1);
  };

  /** From the open list back to the places, and to the page it was opened from. A page you picked in the list, or are
   * writing on, stays. */
  const leaveList = (keepSide = false) => {
    stayOpen = keepSide;
    const stays = stage().kind === "note" && picked;
    setPane(null);
    if (stays) (setCameFrom(null), page?.focus());
    else void goBack();
  };

  // Auto-select the first relevant item in a newly opened list (or after filing/deleting the active item).
  createEffect(() => {
    const pn = pane();
    const d = lib();
    if (pn?.kind !== "list" || !d) return;
    const isInbox = pn.place === "inbox";
    const folder = pn.place.startsWith("c:") ? pn.place.slice(2) : "";
    const isCopy = !isInbox && toCopy(folder, faces());
    const sn = snoozed();
    const list = isInbox
      ? d.notes.filter((n) => n.folder === "inbox" && !sn.has(n.path)).sort((a, b) => b.modifiedAt - a.modifiedAt)
      : d.notes
          .filter((n) => (folder === "" ? n.folder === "" : n.folder === folder || n.folder.startsWith(`${folder}/`)))
          .sort((a, b) =>
            isCopy
              ? Number(b.pinned) - Number(a.pinned) || (d.copies[b.path] ?? 0) - (d.copies[a.path] ?? 0) || b.modifiedAt - a.modifiedAt
              : Number(b.pinned) - Number(a.pinned) || b.modifiedAt - a.modifiedAt,
          );

    const st = stage();
    // Background library refreshes must not replace an editor with unwritten text.
    if (st.kind === "note" && (page?.dirty() || besideH?.dirty())) return;
    if (isInbox) {
      // A note changed in two places waits here too: it stays while it is not settled, and comes after the last capture.
      if (st.kind === "settle" && d.conflicts.some((c) => c.copy === st.conflict.copy)) return;
      if (!list.length) {
        if (d.conflicts.length) setStage({ kind: "settle", conflict: d.conflicts[0] });
        else if (st.kind !== "inbox-clear") setStage({ kind: "inbox-clear" });
        return;
      }
      if ((st.kind === "copy" || st.kind === "note") && st.id !== null && list.some((n) => n.id === st.id)) return;
      setStage({ kind: "copy", id: list[0].id, folder: "inbox" });
      return;
    }

    if (isCopy) {
      if (!list.length) return;
      if ((st.kind === "copy" || st.kind === "note") && st.id !== null && list.some((n) => n.id === st.id)) return;
      setStage({ kind: "copy", id: list[0].id, folder });
      return;
    }

    // Pages collection: live editable NotePage right beside the list!
    // A new page that belongs here stays; one from elsewhere gives way, so the page is always one of the list.
    const inside = (f: string) => f === folder || (folder !== "" && f.startsWith(`${folder}/`));
    if (st.kind === "note" && (st.id === null ? inside(st.folder) : list.some((n) => n.id === st.id))) return;
    if (list.length) setStage({ kind: "note", id: list[0].id, folder, focus: false });
    else setStage({ kind: "note", id: null, folder, focus: false });
  });

  const selectFromList = async (n: NoteSummary, chosen = false) => {
    const pn = pane();
    picked = chosen;
    if (pn?.kind !== "list") return void openNote(n.id);
    const isInbox = pn.place === "inbox";
    const isCopy = !isInbox && toCopy(pn.place.slice(2), faces());
    if (isInbox || isCopy) {
      if (!(await flushVisible())) return;
      setStage({ kind: "copy", id: n.id, folder: n.folder });
    } else {
      void setNoteStage({ id: n.id, folder: n.folder, focus: false });
    }
  };

  const remember = async () => {
    const n = current();
    await (await api()).setUiSetting("last.note", n ? `${n.id}:${Date.now()}` : "").catch(() => {});
  };

  const here = (): Place => {
    const pn = pane();
    if (pn?.kind === "tasks") return "tasks";
    if (pn?.kind === "list") return pn.place === "inbox" ? "inbox" : (pn.place as Place);
    const st = stage();
    if (st.kind === "week") return `c:${JOURNAL}`;
    if (st.kind === "note" && (st.day === today() || onDay() === today())) return "today";
    const f = noteFolder() ?? (st.kind === "note" && st.folder !== NEW_FOLDER ? st.folder || null : null);
    if (f === "inbox") return "inbox";
    // The top of the folder is a collection too, "Notes", with an empty name.
    return f === null ? null : `c:${f}`;
  };

  async function folderMoved(from: string, to: string | null) {
    const pn = pane();
    const inside = (f: string) => f === from || f.startsWith(`${from}/`);
    if (pn?.kind === "list" && pn.place.startsWith("c:") && inside(pn.place.slice(2))) {
      if (to) await openPlace(`c:${to}${pn.place.slice(2 + from.length)}`);
      else setPane(null);
    } else if (stage().kind === "note" && inside(noteFolder() ?? "")) {
      if (to) await page?.reload();
      else await openBefore(null);
    }
    setRev((r) => r + 1);
  }

  // ---- a note beside, and Back -------------------------------------------------------------------------------

  async function openBeside(id: number) {
    if (current()?.id === id) return say("That note is already open here");
    if (stage().kind !== "note") await setNoteStage({ id: null, folder: NEW_FOLDER, focus: true });
    if (!(await flushBeside())) return;
    if (inspector() === "history") showMargin(null);
    setBeside(id);
  }
  async function closeBeside(refocus = true) {
    if (!(await flushBeside())) return false;
    besideH = undefined;
    setBeside(null);
    if (refocus) page?.focus();
    return true;
  }
  async function swapBeside(id: number) {
    const main = current()?.id ?? null;
    if (!(await flushPage()) || !(await closeBeside(false))) return;
    await openNote(id, pane() !== null);
    if (main !== null && main !== id) setBeside(main);
  }

  let recentTimer: ReturnType<typeof setTimeout> | undefined;
  const seen = (id: number | null) => {
    if (id === null) return;
    setRecent(pushRecent(recent().map(String), String(id), RECENT_MAX).map(Number));
    clearTimeout(recentTimer);
    recentTimer = setTimeout(() => void api().then((s) => s.setUiSetting("ui.recent", JSON.stringify(recent()))).catch(() => {}), 1000);
  };
  const others = () => recent().filter((id) => id !== current()?.id);

  function switchStep(back: boolean) {
    const s = switcher();
    if (s) return setSwitcher({ ...s, i: (s.i + (back ? s.ids.length - 1 : 1)) % s.ids.length });
    const h = current()?.id;
    const ids = h !== undefined ? [h, ...others()] : others();
    if (ids.length < (h !== undefined ? 2 : 1)) return say("No other note yet");
    const start = h !== undefined ? 1 : 0;
    setSwitcher({ ids, i: back ? ids.length - 1 : start, shown: false, notes: [] });
    void summaries(ids.slice(0, 8)).then((notes) => switcher() && setSwitcher({ ...switcher()!, notes }));
    setTimeout(() => switcher() && setSwitcher({ ...switcher()!, shown: true }), SWITCH_SHOW_MS);
  }
  function switchDone(go = true) {
    const s = switcher();
    setSwitcher(null);
    if (go && s && s.ids[s.i] !== current()?.id) void openNote(s.ids[s.i]);
  }

  // ---- note & list actions -----------------------------------------------------------------------------------

  async function copy(how: "plain" | "markdown" | "html") {
    const n = current();
    if (!n || !page) return;
    const text = page.selectedText();
    const whole = text === page.text();
    const md = how !== "plain" && whole ? `# ${n.title}\n\n${text}` : text;
    try {
      await (await api()).copyText(how === "plain" ? plainText(text) : md, how === "html");
      say(how === "plain" ? "Copied as text" : how === "markdown" ? "Copied as Markdown" : "Copied with formatting");
    } catch (e) {
      say(errText(e), { error: true });
    }
  }

  async function fileOne(n: Note, t: Target) {
    setMoving(null);
    if (current()?.id === n.id && !(await flushPage())) return;
    try {
      const { change, text, to } = await fileCapture(n, t);
      const s = await api();
      say(text, {
        to: {
          name: to.name,
          go: () => {
            if (to.day) return openDay(to.day);
            if (to.folder !== undefined) return openFiled(to.folder, to.note!);
            return openNote(to.note!);
          },
        },
        undo: () =>
          s.undo(change.token.token).then(() => {
            setRev((r) => r + 1);
            // Still open: read it again, or it would go on showing the place it was moved to.
            if (current()?.id === n.id) void page?.reload();
            else if (stage().kind === "note") void openNote(n.id, pane() !== null);
          }),
      });
      if (stage().kind === "note" && current()?.id === n.id) {
        if (t.kind === "folder") await page?.reload();
        else await openNote(change.note.id, pane() !== null);
      }
      setRev((r) => r + 1);
    } catch (e) {
      say(errText(e), { error: true });
    }
  }

  /** A note just filed, open in its collection's list. */
  async function openFiled(folder: string, id: number) {
    if (!(await openPlace(`c:${folder}`))) return;
    if (toCopy(folder, faces())) setStage({ kind: "copy", id, folder });
    else await setNoteStage({ id, folder, focus: false });
  }

  async function fileMany(ns: NoteSummary[], t: Target) {
    setMovingMany(null);
    try {
      const s = await api();
      const whole = await s.peekNotes(ns.map((x) => x.id));
      const tokens: string[] = [];
      for (const n of whole) {
        const { change } = await fileCapture(n, t);
        tokens.push(change.token.token);
      }
      if (tokens.length) {
        say(`Moved ${tokens.length} ${tokens.length === 1 ? "note" : "notes"}`, {
          undo: async () => {
            for (const tok of [...tokens].reverse()) await s.undo(tok);
            setRev((r) => r + 1);
          },
        });
        setRev((r) => r + 1);
      }
    } catch (e) {
      say(errText(e), { error: true });
    }
  }

  const fileSuggested = (n: Note, sg: AiSuggestion) =>
    fileOne(n, sg.kind === "merge" && sg.noteId != null ? { kind: "note", id: sg.noteId, title: sg.title } : { kind: "folder", folder: sg.folder });

  function keepLater(n: Note) {
    const next = keepUntil(laterMap(), n.path);
    setLaterMap(next);
    void api().then((s) => s.setUiSetting(LATER_KEY, JSON.stringify(next)).catch(() => {}));
    say(`${calledBy(n)} waits until tomorrow`, {
      undo: () => {
        const undoMap = { ...laterMap() };
        delete undoMap[n.path];
        setLaterMap(undoMap);
        return api().then((s) => s.setUiSetting(LATER_KEY, JSON.stringify(undoMap)));
      },
    });
  }

  async function trashNote(n: Note) {
    if (current()?.id === n.id && !(await flushPage())) return;
    const s = await api();
    try {
      const t = await s.trashNote(n.id);
      say(`${calledBy(n)} is in the trash`, {
        undo: () =>
          s.undo(t.token).then(() => {
            setRev((r) => r + 1);
            if (pane() === null) void openNote(n.id);
          }),
      });
      if (pane() === null) void openBefore(null, n.id);
      else setRev((r) => r + 1);
    } catch (e) {
      say(errText(e), { error: true });
    }
  }

  async function removeMany(ns: NoteSummary[]) {
    try {
      const s = await api();
      const tokens: string[] = [];
      for (const n of ns) tokens.push((await s.trashNote(n.id)).token);
      if (tokens.length) {
        say(`Deleted ${tokens.length} ${tokens.length === 1 ? "note" : "notes"}`, {
          undo: async () => {
            for (const tok of [...tokens].reverse()) await s.undo(tok);
            setRev((r) => r + 1);
          },
        });
        setRev((r) => r + 1);
      }
    } catch (e) {
      say(errText(e), { error: true });
    }
  }

  async function pinOne(n: Pick<Note, "id" | "pinned">) {
    await (await api()).pinNote(n.id, !n.pinned);
    if (current()?.id === n.id) await page?.reload();
    setPinRev((p) => p + 1);
    setRev((r) => r + 1);
    say(n.pinned ? "Unpinned" : "Pinned in the sidebar");
  }

  async function pinMany(ns: NoteSummary[]) {
    const s = await api();
    const wantPin = ns.some((n) => !n.pinned);
    for (const n of ns) await s.pinNote(n.id, wantPin);
    setPinRev((p) => p + 1);
    setRev((r) => r + 1);
    say(`${wantPin ? "Pinned" : "Unpinned"} ${ns.length} ${ns.length === 1 ? "note" : "notes"}`);
  }

  async function copyMany(ns: NoteSummary[]) {
    const s = await api();
    const whole = await s.peekNotes(ns.map((n) => n.id));
    const joined = whole.map((n) => copyBody(n, faces())).filter(Boolean).join("\n\n---\n\n");
    if (!joined) return;
    await s.copyText(joined, false);
    say(`Copied ${whole.length} ${whole.length === 1 ? "item" : "items"}`);
  }

  const commands: Command[] = [
    { id: "new", label: "New note", says: "An empty page. It waits in the Inbox until you move it.", get keys() { return keyLabel("new"); }, run: () => void newNote() },
    { id: "capture", label: "Capture", says: "The Quick Bar, to write something down from any app.", also: "quick bar", get keys() { return keyLabel("capture"); }, run: () => void api().then((s) => s.openCapture()) },
    { id: "picker", label: "Quick Bar", says: "Find a prompt or snippet, and paste it into the app you came from.", also: "copy paste prompt snippet picker", get keys() { return keyLabel("picker"); }, run: () => void api().then((s) => s.openPicker()) },
    { id: "library", label: "Last collection", says: "The collection you opened last, in the sidebar.", also: "list library", get keys() { return keyLabel("library"); }, run: () => void (pane()?.kind === "list" ? leaveList() : openPlace(lastPlace())) },
    { id: "today", label: "Today", says: "Today’s page in the journal.", also: "journal day", get keys() { return keyLabel("today"); }, run: () => void openDay(today()) },
    { id: "inbox", label: "Inbox", says: "Captures waiting to be filed.", also: "captures review file", run: () => void openPlace("inbox") },
    { id: "tasks", label: "Open tasks", says: "Every box not ticked yet, from all your notes.", also: "todo", run: () => void openTasksPane() },
    { id: "week", label: "This week", says: "What you wrote, what is still open, and a look back by Claude if you ask.", also: "review look back", run: () => void openWeek() },
    { id: "trash", label: "Trash", says: "Put back a deleted note, or empty the old ones.", also: "deleted restore bin", run: () => openPanel("trash", setTrash) },
    { id: "copy", label: "Copy as text", says: "This note without its Markdown marks, for a chat box or a form.", also: "plain", when: onNote, run: () => void copy("plain") },
    { id: "copy-md", label: "Copy as Markdown", says: "This note as it is written, with its title.", get keys() { return keyLabel("copyMd"); }, when: onNote, run: () => void copy("markdown") },
    { id: "copy-html", label: "Copy formatted", says: "With its bold, lists and links, for mail and docs.", also: "html rich", when: onNote, run: () => void copy("html") },
    { id: "tidy", label: "Tidy", says: "Claude mends spelling and wording. You see it before anything changes.", also: "ai claude fix spelling", when: onNote, run: () => page?.ai("tidy") },
    { id: "continue", label: "Continue writing", says: "Claude writes the next lines. You see them before anything changes.", also: "ai claude", when: onNote, run: () => page?.ai("continue") },
    { id: "summarize", label: "Summarize", says: "Claude says the note in a few lines.", also: "ai claude short", when: onNote, run: () => page?.ai("summarize") },
    { id: "title", label: "Suggest a title", says: "Claude reads the note and offers a name for it.", also: "ai claude rename", when: onNote, run: () => page?.ai("title") },
    { id: "related", label: "Related notes", says: "Claude finds the notes that go with this one, in the margin.", also: "ai claude find", when: onNote, run: () => void findRelated() },
    { id: "move", label: "Move", says: "To a collection, onto the end of another note, or to a day.", also: "file", get keys() { return keyLabel("move"); }, when: onNote, run: () => current() && setMoving({ note: current()! }) },
    { id: "task", label: "Make or tick a task", says: "On the line you are on.", also: "todo checkbox", get keys() { return keyLabel("task"); }, when: () => stage().kind === "note", run: () => page?.task() },
    { id: "beside", label: "A note beside", says: "Opens another note next to this one.", also: "split side", get keys() { return keyLabel("beside"); }, run: () => setTimeout(() => setBar("beside")) },
    { id: "beside-close", label: "Close the note beside", says: "Leaves this page alone in the window.", when: () => beside() !== null, run: () => void closeBeside() },
    { id: "back", label: "The note before", says: "Goes back to the note you were in before this one.", also: "back previous", get keys() { return keyLabel("back"); }, when: () => others().length > 0, run: () => void openNote(others()[0]) },
    {
      id: "focus",
      label: "Paragraph focus", says: "Fades every paragraph but the one you are writing. Again turns it off.", also: "fade",
      run: () => {
        const on = !prefs().focus;
        void changePref("focus", on, async (k, v) => (await api()).setUiSetting(k, v));
        say(on ? "Paragraph focus is on" : "Paragraph focus is off");
      },
    },
    { id: "pin", label: "Pin", says: "Keeps this note in the sidebar, or takes it out again.", also: "unpin", when: onNote, run: () => current() && void pinOne(current()!) },
    { id: "inspector", label: "About this note", says: "Its headings and links, beside the text.", also: "margin outline", get keys() { return keyLabel("inspector"); }, when: () => stage().kind === "note", run: toggleAbout },
    { id: "history", label: "History", says: "Earlier texts of this note, to look at or bring back.", also: "versions restore", get keys() { return keyLabel("history"); }, when: onNote, run: () => void toggleMargin("history") },
    { id: "read", label: "Read", says: "The same page with nothing to type on.", also: "reading view", get keys() { return keyLabel("read"); }, when: onNote, run: () => setReadMode(!readMode()) },
    { id: "delete", label: "Delete", says: "Puts this note in the trash. z puts it back.", also: "remove trash", when: onNote, run: () => current() && void trashNote(current()!) },
    { id: "rescan", label: "Look for changes", says: "Reads the folder again, for files changed outside Petrel.", also: "scan refresh sync", run: () => void rescan(true) },
    { id: "settings", label: "Settings", says: "Sync, writing, look, capture, keys and AI.", also: "preferences options", get keys() { return keyLabel("settings"); }, run: () => setSettings("all") },
    { id: "first-steps", label: "First steps", says: "Five things to try.", also: "help start", run: () => (showSteps(), void newNote()) },
    { id: "shortcuts", label: "Shortcuts", says: "Every key on one page.", also: "keys help", get keys() { return keyLabel("shortcuts"); }, run: () => setKeysOpen(true) },
  ];

  async function folderChanged(r: ScanReport) {
    setRev((v) => v + 1);
    const n = current();
    if (!n || !r.paths.includes(n.path) || page?.dirty()) return;
    if (await page?.refresh()) tell(/google drive|googledrive|my drive/i.test(root()) ? "Updated from Drive" : "Updated from the folder");
  }

  let lastScan = 0;
  async function rescan(loud = false) {
    if (!loud && Date.now() - lastScan < 5000) return;
    lastScan = Date.now();
    try {
      await page?.flush();
      const r = await (await api()).scanNotes();
      const n = r.added + r.changed + r.removed;
      await folderChanged(r);
      if (loud) say(n ? `${r.added} new, ${r.changed} changed, ${r.removed} gone` : "Up to date");
    } catch (e) {
      if (loud) say(errText(e), { error: true });
    }
  }

  const overlay = () => !!(bar() || settings() || moving() || movingMany() || facing() || trashOpen() || keysOpen());

  const earlyKey = (e: KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key === "Tab" && !overlay()) {
      e.preventDefault();
      e.stopPropagation();
      switchStep(e.shiftKey);
    } else if (switcher() && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      switchDone(false);
    } else if ((matches(e, "beside") || (mod && !e.altKey && !e.shiftKey && (e.key === "\\" || e.code === "Backslash"))) && !overlay()) {
      e.preventDefault();
      e.stopPropagation();
      if (beside() !== null) void closeBeside();
      else setBar("beside");
    }
  };
  const keyUp = (e: KeyboardEvent) => {
    if (switcher() && (e.key === "Control" || e.key === "Meta")) switchDone();
  };

  /** In the note's own text, where Esc is free once the editor has nothing to close with it. */
  const inText = (e: KeyboardEvent) => !!(e.target as HTMLElement | null)?.closest(".page .cm-content");

  const key = (e: KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey;
    if (matches(e, "find")) setBar(bar() ? null : "all");
    else if (matches(e, "notes")) setBar(bar() ? null : "notes");
    else if (matches(e, "shortcuts") || (e.key === "?" && !typing(e) && !overlay())) setKeysOpen(!keysOpen());
    else if (overlay()) return;
    else if (matches(e, "sidebar")) toggleSide();
    else if (matches(e, "new")) void newNote();
    else if (matches(e, "library")) void (pane()?.kind === "list" ? leaveList() : openPlace(lastPlace()));
    else if (matches(e, "settings")) setSettings("all");
    else if (matches(e, "inspector") && stage().kind === "note") toggleAbout();
    else if (matches(e, "history") && onNote()) void toggleMargin("history");
    else if (matches(e, "read") && onNote()) setReadMode(!readMode());
    else if (matches(e, "move") && onNote()) setMoving({ note: current()! });
    else if (e.altKey && !mod && (e.key === "ArrowLeft" || e.key === "ArrowRight") && onDay()) {
      void openDay(addDays(onDay()!, e.key === "ArrowLeft" ? -1 : 1));
    } else if (matches(e, "copyMd") && onNote()) void copy("markdown");
    else if (mod && !e.altKey && ["=", "+", "-", "_"].includes(e.key) && stage().kind === "note") {
      const size = stepSize(prefs().editorSize, e.key === "-" || e.key === "_" ? -1 : 1);
      void changePref("editorSize", size, async (k, v) => (await api()).setUiSetting(k, v));
      say(`Type ${size} px`);
    } else if (e.key === "Escape" && readMode()) {
      setReadMode(false);
      page?.focus();
    } else if (e.key === "Escape" && inspector() !== null && stage().kind === "note" && beside() === null && !marginFits() && !typing(e)) {
      showMargin(null);
      page?.focus();
    } else if (e.key === "Escape" && beside() !== null && !e.defaultPrevented && !document.querySelector(".scrim, .menu, .explain")) {
      void closeBeside();
    } else if (e.key === "Escape" && sideOn() && !docked() && !e.defaultPrevented) {
      setSideOn(false);
      page?.focus();
    } else if (e.key === "Escape" && pane() !== null && !e.defaultPrevented && (!typing(e) || inText(e)) && !document.querySelector(".scrim, .menu, .explain, .ws-list-rows.selecting")) {
      // With notes picked, the first Esc is the list's own: it lets go of them.
      leaveList();
    } else if (!mod && !typing(e) && e.key === "z") {
      if (!undoLast()) return;
    } else return;
    e.preventDefault();
  };

  const dayKey = (e: KeyboardEvent) => {
    if (matches(e, "today") && !overlay()) {
      e.preventDefault();
      e.stopPropagation();
      if (onDay() !== today() || pane() !== null) void openDay(today());
    }
  };
  const stopSound = typingSound(() => prefs().sound);
  onCleanup(stopSound);
  onCleanup(watchQuiet());
  setBeforeInstall(async () => (await page?.flush(), await remember()));

  onMount(async () => {
    void watchSync();
    void api()
      .then((s) => s.desktopSettings())
      .then((d) => d.hotkeySupported !== false && setSystemKeys({ capture: d.hotkey, picker: d.pickerHotkey }), () => {});
    document.addEventListener("keydown", key);
    document.addEventListener("keydown", dayKey, true);
    document.addEventListener("keydown", earlyKey, true);
    document.addEventListener("keyup", keyUp, true);
    window.addEventListener("resize", () => {
      const w = innerWidth >= SIDEBAR_DOCK_PX;
      if (w !== wide()) setSideOn(pane() !== null ? sideOn() : w && sidePref);
      setWide(w);
    });
    window.addEventListener("blur", () => switcher() && switchDone(false));
    void loadFaces();
    const s = await api();
    try {
      const p = parsePrefs(await s.uiSettings());
      setPrefs(p);
      applyPrefs(p);
    } catch {
      applyPrefs(prefs());
    }
    await s.showWindow();
    setRoot((await s.notesInfo().catch(() => ({ root: "" }))).root);
    watchUpdates(() => prefs().updates);
    const stored = await s.uiSettings().catch(() => ({}) as Record<string, string>);
    sidePref = stored["ui.sidebar"] !== "0";
    setSideOn(sidePref && innerWidth >= SIDEBAR_DOCK_PX);
    // The margin as it was left, when it has room of its own: over the text it only comes when asked for.
    if (stored["ui.about"] === "1" && marginFits()) setInspector("about");
    setCustomKeys(parseKeyMap(stored["ui.keys"] ?? "{}"));
    setLaterMap(parseLater(stored[LATER_KEY]));
    startSteps(stored[STEPS_KEY], (k, v) => s.setUiSetting(k, v));
    try {
      const r = JSON.parse(stored["ui.recent"] ?? "[]");
      if (Array.isArray(r)) setRecent(r.filter((x) => typeof x === "number").slice(0, RECENT_MAX));
    } catch {
      // ignore
    }
    const [lastId, at] = ((stored["last.note"] ?? "") as string).split(":").map(Number);
    if (lastId && Date.now() - at < RESUME_MS) void setNoteStage({ id: lastId, folder: "", focus: true });
    void s.aiStatus().then(setAi, () => {});
    await s.scanNotes().catch((e) => say(`The Petrel folder cannot be read: ${errText(e)}`, { error: true }));
    setRev((r) => r + 1);
    await s.listen({
      quit: async () => {
        await page?.flush();
        await remember();
        await s.closeWindow();
      },
      openNote: (id) => void open(id),
      find: (query) => {
        // Closed first, so an open Ctrl K starts again with these words.
        setBar(null);
        setSettings(false);
        setFindWith(query);
        setBar("all");
      },
      lastSync: () => {
        void page?.flush();
        say("Sending the last changes to Drive before closing…");
      },
      focus: () => {
        void rescan();
        if (syncStatus()?.on) void api().then((s) => s.syncNow());
      },
      folder: (r) => (forgetSnippets(), void folderChanged(r)),
      changed: () => (forgetSnippets(), stepDone("capture"), setRev((r) => r + 1)),
    });
    if (inTauri) {
      const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
      await getCurrentWebviewWindow().onCloseRequested(async (e) => {
        e.preventDefault();
        if (page && !(await page.flush())) {
          const path = await s.rescueText(page.text()).catch(() => null);
          if (path) say(`Saved to ${path}`);
        }
        await remember();
        await s.closeWindow();
      });
    }
  });
  onCleanup(() => {
    document.removeEventListener("keydown", key);
    document.removeEventListener("keydown", dayKey, true);
    document.removeEventListener("keydown", earlyKey, true);
    document.removeEventListener("keyup", keyUp, true);
  });

  const noteStage = () => {
    const st = stage();
    return st.kind === "note" ? st : null;
  };
  const settleStage = () => {
    const st = stage();
    return st.kind === "settle" ? st.conflict : null;
  };
  const copyStage = () => {
    const st = stage();
    return st.kind === "copy" ? st : null;
  };

  /** The one thing the title bar says: where the open note is. */
  const place = () => {
    // The rail says "Settings" already.
    if (settings()) return "";
    const st = stage();
    if (st.kind === "inbox-clear") return "Inbox";
    if (st.kind === "copy") return folderName(st.folder);
    if (st.kind === "settle") return folderName(st.conflict.folder);
    if (st.kind === "week") return folderName(JOURNAL);
    return folderName(onDay() ? JOURNAL : (noteFolder() ?? st.folder));
  };

  // Where + makes a note: the open collection, or the inbox.
  const [listFolder, setListFolder] = createSignal("");
  const inCollection = () => {
    const pn = pane();
    return pn?.kind === "list" && pn.place !== "inbox";
  };
  const newHere = () => (inCollection() ? void setNoteStage({ id: null, folder: listFolder(), focus: true }) : void newNote());

  return (
    <div class="app" classList={{ railed: docked(), "in-settings": !!settings() }}>
      <Show when={sideOn()}>
        <Show when={!docked()}>
          <div class="side-scrim" onMouseDown={() => setSideOn(false)} />
        </Show>
        <nav class="sidebar" classList={{ docked: docked() }} aria-label="Sidebar">
          <RailTop
            newLabel={inCollection() ? `New in ${folderName(listFolder())} (n)` : `New note (${keyLabel("new")})`}
            onHide={toggleSide}
            onNew={() => {
              newHere();
              if (!docked()) setSideOn(false);
            }}
          />
          {/* Kept while a list is open in its place, so going back is instant. */}
          <div class="rail-part" classList={{ away: pane() !== null }}>
            <Sidebar
              rev={rev()}
              pinRev={pinRev()}
              noteId={stage().kind === "note" ? (current()?.id ?? null) : null}
              onNote={(id) => void openNote(id)}
              here={here()}
              docked={docked()}
              onFind={() => setBar("all")}
              onToday={() => void openDay(today())}
              onInbox={() => void openPlace("inbox")}
              onTasks={() => void openTasksPane()}
              onCollection={(f) => void openPlace(`c:${f}`)}
              onFolderChanged={(from, to) => void folderMoved(from, to)}
              onClose={() => setSideOn(false)}
            />
          </div>
          <Show when={pane()?.kind === "list"}>
            <WorkspaceList
              place={(pane() as { kind: "list"; place: string }).place}
              data={lib()}
              activeId={copyStage()?.id ?? noteStage()?.id ?? (noteStage() ? (current()?.id ?? null) : null)}
              snoozed={snoozed()}
              busy={overlay()}
              onSelect={selectFromList}
              onEnter={(n) => {
                picked = true;
                if (current()?.id === n.id) page?.focus();
                else void setNoteStage({ id: n.id, folder: n.folder, focus: true });
              }}
              onNew={(folder) => void setNoteStage({ id: null, folder, focus: true })}
              onFolder={setListFolder}
              onBack={() => leaveList(true)}
              onMoveMany={(ns) => setMovingMany(ns)}
              onPinMany={(ns) => void pinMany(ns)}
              onCopyMany={(ns) => void copyMany(ns)}
              onDeleteMany={(ns) => void removeMany(ns)}
              onSettle={(c) => void openSettle(c)}
              settling={settleStage()?.copy ?? null}
              onFace={(top) => setFacing(top)}
              onPin={(n) => void pinOne(n)}
            />
          </Show>
          <Show when={pane()?.kind === "tasks"}>
            <Tasks
              rev={rev()}
              activeNoteId={stage().kind === "note" ? (current()?.id ?? null) : null}
              onBack={() => leaveList(true)}
              onSelect={(id, text, how) => {
                picked = !!how;
                taskLine = text ?? null;
                if (current()?.id !== id) return void setNoteStage({ id, folder: "", focus: how === "enter" });
                if (taskLine) (page?.showTask(taskLine), (taskLine = null));
                if (how === "enter") page?.focus();
              }}
              onTicked={(id) => {
                setRev((r) => r + 1);
                if (current()?.id === id) void page?.refresh();
              }}
            />
          </Show>
          <RailFoot root={root()} onSync={() => setSettings("sync")} onSettings={() => setSettings("all")} />
        </nav>
      </Show>

      <div class="app-main">
        <TitleBar
          place={place()}
          onMove={onNote() && !onDay() && !settings() ? (anchor) => current() && setMoving({ note: current()!, anchor }) : undefined}
          sidebar={docked()}
          onSidebar={toggleSide}
          onNew={() => void newNote()}
          onNote={onNote() && !settings()}
          besideOpen={beside() !== null && stage().kind === "note"}
          besidePlace={besidePlace()}
          onBeside={() => (beside() !== null ? void closeBeside() : setBar("beside"))}
          aboutOpen={inspector() !== null && beside() === null}
          onAbout={toggleAbout}
        />

        {/* Main Direct Stage */}
        {/* Writing on the page beside a list makes it yours, as picking it does. */}
        <main
          class="view"
          classList={{ split: beside() !== null && stage().kind === "note" }}
          onFocusIn={(e) => pane() !== null && e.target.closest(".cm-content, .title-input") && (picked = true)}
        >
          <Suspense>
            <Show when={stage().kind === "inbox-clear"}>
              <div class="sheet-inline">
                <div class="lsheet direct-sheet">
                  <div class="direct-sheet-body">
                    <Petrel />
                    <p class="review-clear-title">Nothing left to file.</p>
                  </div>
                  <footer class="stage-foot">
                    <button type="button" class="act" onClick={() => leaveList()}>
                      <span class="act-key">Esc</span>
                      <span class="act-name back-to">Back to {cameFrom()?.name ?? "the page"}</span>
                    </button>
                  </footer>
                </div>
              </div>
            </Show>

            <Show when={copyStage()} keyed>
              {(c) => (
                <Sheet
                  inline
                  id={c.id}
                  copies={lib()?.copies[lib()?.notes.find((x) => x.id === c.id)?.path ?? ""] ?? 0}
                  aiReady={ai().ready}
                  onClose={() => {}}
                  onCopied={() => setRev((r) => r + 1)}
                  onEdit={(id) => void setNoteStage({ id, folder: c.folder, focus: true })}
                  onMove={(n, anchor) => setMoving({ note: n, anchor })}
                  onFileTarget={(n, t) => void fileOne(n, t)}
                  onFile={(n, sg) => void fileSuggested(n, sg)}
                  onLater={c.folder === "inbox" ? keepLater : undefined}
                  onDelete={(n) => void trashNote(n)}
                  onAiSetup={() => setSettings("ai")}
                />
              )}
            </Show>

            <Show when={stage().kind === "week"}>
              <Week
                rev={rev()}
                aiReady={ai().ready}
                disabled={overlay()}
                back={weekBack()}
                onBack={leaveWeek}
                onOpen={(id) => void open(id)}
                onPlace={(place) => void (place === "tasks" ? openTasksPane() : openPlace(place))}
                onAiSetup={() => setSettings("ai")}
                onChanged={() => setRev((r) => r + 1)}
              />
            </Show>

            <Show when={settleStage()} keyed>
              {(c) => (
                <Settle
                  conflict={c}
                  disabled={overlay()}
                  onLater={() => leaveList()}
                  onDone={() => setRev((r) => r + 1)}
                />
              )}
            </Show>

            <Show when={noteStage()}>
              {(v) => (
                <NotePage
                  id={v().id}
                  folder={v().folder}
                  root={root()}
                  aiReady={ai().ready}
                  autoFocus={v().focus}
                  readMode={readMode()}
                  onExitRead={() => (setReadMode(false), page?.focus())}
                  inspector={inspector()}
                  onInspector={showMargin}
                  onOpen={(id) => void open(id, pane() !== null)}
                  onHome={() => void newNote()}
                  onHistory={() => showMargin("history")}
                  onAiSetup={() => setSettings("ai")}
                  day={v().day ?? null}
                  onDay={(d) => void openDay(d)}
                  onWeek={() => void openWeek()}
                  onNoteId={(id, folder) => {
                    seen(id);
                    setNoteFolder(folder);
                    // A page just made in the open list joins it.
                    if (id !== null && pane()?.kind === "list" && lib() && !lib()!.notes.some((n) => n.id === id)) setRev((r) => r + 1);
                    // Picked from Open tasks: show the task's line once the note is in.
                    if (taskLine && id !== null) queueMicrotask(() => (page?.showTask(taskLine!), (taskLine = null)));
                  }}
                  onBeside={(id) => void openBeside(id)}
                  onAsk={(about) => (setAsking(about), setBar("about"))}
                  onAskNotes={(q) => (setAskAll(q ?? ""), setBar("all"))}
                  besideOpen={beside() !== null}
                  notice={notice()}
                  ref={(h) => (page = h)}
                />
              )}
            </Show>

            <Show when={stage().kind === "note" && beside()}>
              {(id) => (
                <Beside
                  id={id()}
                  onClose={() => void closeBeside()}
                  onSwap={(i) => void swapBeside(i)}
                  onFollow={(i) => void openBeside(i)}
                  onPlace={setBesidePlace}
                  ref={(h) => (besideH = h)}
                />
              )}
            </Show>
          </Suspense>
        </main>
        {/* Over the line at the foot of the page, never on it: that line is where the keys are said. */}
        <div class="toast-spot">
          <div class="toast-col">
            <ToastView />
          </div>
        </div>
      </div>

      {/* Ctrl Tab Recent Switcher */}
      <Show when={switcher()?.shown && switcher()}>
        {(s) => (
          <div class="switcher" role="listbox" aria-label="Recent notes">
            <For each={s().ids.slice(0, 8)}>
              {(id, k) => {
                const n = () => s().notes.find((x) => x.id === id);
                return (
                  <div class="switcher-row" role="option" aria-selected={k() === s().i} classList={{ on: k() === s().i }} onMouseDown={(e) => (e.preventDefault(), setSwitcher({ ...s(), i: k() }), switchDone())}>
                    <span class="row-label">{n() ? (n()!.folder === "inbox" ? n()!.preview.split("\n")[0] : listName(n()!)) : "…"}</span>
                    <span class="row-sub">{n() ? folderName(n()!.folder) : ""}</span>
                  </div>
                );
              }}
            </For>
            <p class="muted small">Tab next · Shift Tab back · let go of Ctrl to open</p>
          </div>
        )}
      </Show>

      {/* Single Omnibox (Ctrl K) */}
      <Show when={bar()}>
        <CommandBar
          commands={commands}
          notesOnly={bar() === "notes" || bar() === "beside"}
          placeholder={bar() === "beside" ? "Open a note beside this one…" : undefined}
          recent={others()}
          aiReady={ai().ready}
          about={bar() === "about" ? (asking() ?? undefined) : undefined}
          ask={bar() === "about" ? asking()?.ask : bar() === "all" ? askAll() || undefined : undefined}
          start={findWith()}
          copies={bar() !== "beside"}
          onOpen={bar() === "beside" ? (id) => void openBeside(id) : (id, fresh) => void (fresh ? openNote(id) : open(id))}
          onAiSetup={() => setSettings("ai")}
          onSettle={(c) => void openSettle(c)}
          onClose={() => {
            barClosedAt = Date.now();
            setAskAll("");
            setFindWith("");
            setBar(null);
            page?.focus();
          }}
        />
      </Show>

      {/* Keyed: Destination reads these while it closes, and an accessor from an unkeyed Show throws by then. */}
      <Show when={moving()} keyed>
        {(m) => (
          <Destination
            exclude={m.note.id}
            what={m.note.folder === "inbox" ? "this capture" : m.note.title}
            from={m.note.folder === "inbox" ? undefined : m.note.folder}
            anchor={m.anchor}
            onPick={(t) => void fileOne(m.note, t)}
            onClose={() => setMoving(null)}
          />
        )}
      </Show>
      <Show when={movingMany()} keyed>
        {(ns) => (
          <Destination
            exclude={ns.map((n) => n.id)}
            what={`${ns.length} selected ${ns.length === 1 ? "note" : "notes"}`}
            onPick={(t) => void fileMany(ns, t)}
            onClose={() => setMovingMany(null)}
          />
        )}
      </Show>
      <Show when={facing()}>{(top) => <FacePicker top={top()} onClose={() => (setFacing(null), setRev((r) => r + 1))} />}</Show>

      <Suspense>
        <Show when={settings()}>
          <Settings
            section={settings() || undefined}
            onClose={() => setSettings(false)}
            onRoot={(r) => (setRoot(r), setRev((v) => v + 1))}
            onAi={setAi}
            onOpen={(id) => (setSettings(false), void openNote(id))}
          />
        </Show>
        <Show when={trashOpen()}>
          <Trash onClose={() => closePanel("trash", setTrash)} onOpen={(id) => void open(id)} onChanged={() => setRev((r) => r + 1)} />
        </Show>
        <Show when={keysOpen()}>
          <Shortcuts onClose={() => setKeysOpen(false)} onSettings={() => (setKeysOpen(false), setSettings("keys"))} />
        </Show>
      </Suspense>
      <UpdateNotice />
    </div>
  );
}
