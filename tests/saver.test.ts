import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createNoteSaver, flushBeforeLeaving, NOTE_SAVE_MS, type NoteSaver, type SaveState } from "../src/notes/saver.ts";
import type { Api, Note, SavedNote } from "../src/api.ts";
import type { EditorHandle } from "../src/editor/editor.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const drain = () => new Promise<void>((resolve) => setImmediate(resolve));
const note = (id = 1, body = "old", hash = "original"): Note => ({
  id, title: `Note ${id}`, path: `Note ${id}.md`, folder: "", body, hash,
  tags: [], pinned: false, createdAt: 1, modifiedAt: 1, versionCount: 0,
});
const written = (hash: string, conflict: string | null = null): SavedNote => ({ hash, modifiedAt: 2, conflict });

function harness(t: TestContext, initial: Note | null = note(), clean?: (text: string) => string) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let current = initial;
  let text = initial?.body ?? "";
  let state: SaveState = "saved";
  let saver!: NoteSaver;
  const conflicts: string[] = [];
  const saves: [number, string, string][] = [];
  const creates: [string, string, string, string[]][] = [];
  const store: Pick<Api, "saveNote" | "createNote"> = {
    async saveNote(...args) {
      saves.push(args);
      return written(`hash-${saves.length}`);
    },
    async createNote(...args) {
      creates.push(args);
      return { ...note(42, args[2], "created"), folder: args[0], title: args[1] };
    },
  };
  const editor = {
    text: () => text,
    load: (body: string) => {
      text = body;
      saver.changed(); // Editor updates while loading must not dirty the incoming note.
    },
  } as EditorHandle;
  const fresh = { folder: "Travel", title: "  Draft  " };
  saver = createNoteSaver({
    store: async () => store,
    editor: () => editor,
    note: () => current,
    setNote: (n) => { current = n; },
    setSave: (s) => { state = s; },
    fresh: () => fresh,
    conflict: (path) => conflicts.push(path),
    clean,
  });
  const edit = (body: string) => { text = body; saver.changed(); };
  return { saver, edit, store, fresh, saves, creates, conflicts, current: () => current, state: () => state, text: () => text };
}

test("coalesces typing during the autosave interval and writes the newest text", async (t) => {
  const h = harness(t);
  h.edit("one");
  t.mock.timers.tick(NOTE_SAVE_MS - 1);
  h.edit("one two");
  await drain();
  assert.equal(h.state(), "dirty");
  assert.deepEqual(h.saves, []);
  t.mock.timers.tick(1);
  await drain();
  assert.deepEqual(h.saves, [[1, "one two", "original"]]);
  assert.equal(h.state(), "saved");
  assert.equal(h.saver.dirty(), false);
  assert.equal(h.current()?.body, "one two");
});

test("edits during an in-flight save wait, then use the hash returned by that write", async (t) => {
  const h = harness(t);
  const first = deferred<SavedNote>();
  let active = 0;
  h.store.saveNote = async (...args) => {
    assert.equal(++active, 1, "never overlap writes");
    h.saves.push(args);
    const result = h.saves.length === 1 ? await first.promise : written("second");
    active--;
    return result;
  };
  h.edit("draft");
  t.mock.timers.tick(NOTE_SAVE_MS);
  await drain();
  h.edit("draft with another edit");
  t.mock.timers.tick(NOTE_SAVE_MS);
  await drain();
  assert.deepEqual(h.saves, [[1, "draft", "original"]]);
  assert.equal(h.saver.dirty(), true);
  first.resolve(written("first"));
  assert.equal(await h.saver.flush(), true);
  assert.deepEqual(h.saves, [[1, "draft", "original"], [1, "draft with another edit", "first"]]);
  assert.equal(h.current()?.hash, "second");
  assert.equal(h.state(), "saved");
});

test("the first write creates one file, including edits while creation is in flight", async (t) => {
  const h = harness(t, null);
  const first = deferred<Note>();
  h.store.createNote = async (...args) => {
    h.creates.push(args);
    return first.promise;
  };
  h.edit("first paragraph");
  t.mock.timers.tick(NOTE_SAVE_MS);
  await drain();
  h.edit("second paragraph");
  t.mock.timers.tick(NOTE_SAVE_MS);
  await drain();
  assert.deepEqual(h.creates, [["Travel", "Draft", "first paragraph", []]]);
  first.resolve(note(42, "first paragraph", "created"));
  assert.equal(await h.saver.flush(), true);
  assert.deepEqual(h.saves, [[42, "second paragraph", "created"]]);
  assert.equal(h.current()?.body, "second paragraph");
});

test("the saver reports a conflict copy and carries the new hash to the next save", async (t) => {
  const h = harness(t);
  h.store.saveNote = async (...args) => {
    h.saves.push(args);
    return h.saves.length === 1 ? written("updated", "Note 1 (conflict).md") : written("later");
  };
  h.edit("my text");
  assert.equal(await h.saver.flush(), true);
  assert.deepEqual(h.conflicts, ["Note 1 (conflict).md"]);
  assert.equal(h.current()?.body, "my text");
  h.edit("my next edit");
  assert.equal(await h.saver.flush(), true);
  assert.deepEqual(h.saves, [[1, "my text", "original"], [1, "my next edit", "updated"]]);
  assert.equal(h.current()?.hash, "later");
});

test("a failed write stays dirty, retains text and hash, and retries the latest draft", async (t) => {
  t.mock.method(console, "error", () => {});
  const h = harness(t);
  h.store.saveNote = async (...args) => {
    h.saves.push(args);
    if (h.saves.length === 1) throw new Error("disk full");
    return written("recovered");
  };
  h.edit("unsaved text");
  assert.equal(await h.saver.flush(), false);
  assert.equal(h.saver.error(), "disk full");
  assert.equal(h.saver.dirty(), true);
  assert.equal(h.state(), "error");
  assert.equal(h.current()?.hash, "original");
  h.edit("unsaved text, more");
  t.mock.timers.tick(1999);
  await drain();
  assert.equal(h.saves.length, 1);
  t.mock.timers.tick(1);
  await drain();
  assert.deepEqual(h.saves, [[1, "unsaved text", "original"], [1, "unsaved text, more", "original"]]);
  assert.equal(h.state(), "saved");
  assert.equal(h.saver.error(), null);
});

test("flush drains pending and in-flight edits before loading another note", async (t) => {
  const h = harness(t);
  const first = deferred<SavedNote>();
  h.store.saveNote = async (...args) => {
    h.saves.push(args);
    return first.promise;
  };
  h.edit("before switching");
  const flush = h.saver.flush();
  await drain();
  assert.deepEqual(h.saves, [[1, "before switching", "original"]]);
  first.resolve(written("done"));
  assert.equal(await flush, true);
  h.saver.load(note(2, "next note", "second-note"));
  assert.equal(h.text(), "next note");
  assert.equal(h.saver.dirty(), false);
  t.mock.timers.tick(10000);
  await drain();
  assert.equal(h.saves.length, 1);
  h.edit("second note edited");
  assert.equal(await h.saver.flush(), true);
  assert.deepEqual(h.saves[1], [2, "second note edited", "second-note"]);
});

test("an empty untitled capture or a cleaned bare journal stamp does not make a file", async (t) => {
  const h = harness(t, null, (s) => s === "12:30 " ? "" : s);
  h.fresh.title = "";
  h.edit("  ");
  assert.equal(await h.saver.flush(), true);
  h.fresh.title = "Today";
  h.edit("12:30 ");
  assert.equal(await h.saver.flush(), true);
  assert.deepEqual(h.creates, []);
  assert.equal(h.saver.dirty(), false);
});

test("navigation is blocked after a failed flush; retry saves the original before replacing it", async (t) => {
  t.mock.method(console, "error", () => {});
  const h = harness(t);
  let notices = 0;
  let fail = true;
  h.store.saveNote = async (...args) => {
    h.saves.push(args);
    if (fail) throw new Error("permission denied");
    return written("recovered");
  };
  const switchNote = async () => {
    if (!(await flushBeforeLeaving(h.saver, () => { notices++; }))) return false;
    h.saver.load(note(2, "next note", "next"));
    return true;
  };
  h.edit("keep this text");
  assert.equal(await switchNote(), false);
  assert.equal(notices, 1);
  assert.equal(h.current()?.id, 1);
  assert.equal(h.text(), "keep this text");
  assert.equal(h.state(), "error");
  fail = false;
  assert.equal(await switchNote(), true);
  assert.deepEqual(h.saves, [[1, "keep this text", "original"], [1, "keep this text", "original"]]);
  assert.equal(h.current()?.id, 2);
  assert.equal(h.text(), "next note");
  assert.equal(h.saver.dirty(), false);
});
