// The shortcut registry: key names, changes, clashes and Hyprland lines (`npm test`).

import { test } from "node:test";
import assert from "node:assert/strict";
import { comboOf, conflicts, hyprBind, keyOf, keyWords, parseKeyMap, SHORTCUTS, typesCharacter } from "../src/keys.ts";

const ev = (key: string, o: Partial<KeyboardEvent> = {}) => ({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...o });

test("key presses are named the way shortcuts are written", () => {
  assert.equal(comboOf(ev("k", { ctrlKey: true })), "Ctrl+K");
  assert.equal(comboOf(ev("C", { ctrlKey: true, shiftKey: true })), "Ctrl+Shift+C");
  assert.equal(comboOf(ev(" ", { ctrlKey: true, shiftKey: true })), "Ctrl+Shift+Space");
  assert.equal(comboOf(ev("?", { ctrlKey: true, shiftKey: true })), "Ctrl+Shift+/");
  assert.equal(comboOf(ev(",", { metaKey: true })), "Ctrl+,");
});

test("the owner's keys win, per system, and clashes are found", () => {
  const map = { win: { find: "Ctrl+Shift+F" }, linux: { find: "Ctrl+Space" } };
  assert.equal(keyOf("find", "win", map), "Ctrl+Shift+F");
  assert.equal(keyOf("find", "linux", map), "Ctrl+Space");
  assert.equal(keyOf("notes", "win", map), "Ctrl+P");
  const clash = conflicts("win", { win: { notes: "Ctrl+K" } });
  assert.equal(clash.notes, "find");
  assert.equal(Object.keys(conflicts("win", {})).length, 0);
  assert.deepEqual(parseKeyMap('{"win":{"find":"Ctrl+F","bad":3}}'), { win: { find: "Ctrl+F" } });
  assert.deepEqual(parseKeyMap("not json"), {});
});

test("AltGr keys are flagged; Hyprland gets a bind line", () => {
  assert.ok(typesCharacter("Ctrl+Alt+V"));
  assert.ok(!typesCharacter("Ctrl+Alt+Space") && !typesCharacter("Ctrl+Shift+V") && !typesCharacter("Ctrl+Alt+Shift+V"));
  const picker = SHORTCUTS.find((s) => s.id === "picker")!;
  assert.equal(hyprBind(picker, "Super+V"), "bind = SUPER, V, exec, petrel --picker");
  assert.equal(hyprBind(picker, "Ctrl+Shift+Space"), "bind = CTRL SHIFT, SPACE, exec, petrel --picker");
});

test("no stock editor key shares a press with a Petrel key", async () => {
  const { stockKeys, asCombo } = await import("../src/editor/stockKeys.ts");
  const arrows: Record<string, string> = { "←": "ArrowLeft", "→": "ArrowRight", "↑": "ArrowUp", "↓": "ArrowDown" };
  const ours = new Map<string, string>();
  for (const s of SHORTCUTS) {
    if (s.global || s.id === "findHere" || s.id === "moveLine") continue;
    for (const on of ["win", "linux"] as const)
      for (const k of s.keys[on].split(" / ")) {
        const c = k.trim().replace(/[←→↑↓]/g, (a) => arrows[a]);
        if (c.includes("+")) ours.set(c.toLowerCase(), s.id);
      }
  }
  const clash = stockKeys.filter((b) => b.key && /Mod|Ctrl|Alt/.test(b.key) && ours.has(asCombo(b.key).toLowerCase())).map((b) => `${b.key} = ${ours.get(asCombo(b.key!).toLowerCase())}`);
  assert.deepEqual(clash, []);
  assert.ok(!stockKeys.some((b) => b.key === "Mod-/"), "Ctrl / never comments a line out");
});

test("a key is written in words, and two that start the same share the start", () => {
  assert.equal(keyWords("Ctrl+Shift+Enter"), "Ctrl Shift Enter");
  assert.equal(keyWords("Alt+← / Alt+→"), "Alt ← →");
  assert.equal(keyWords("Ctrl++ / Ctrl+−"), "Ctrl + −");
  assert.equal(keyWords("↑ / ↓"), "↑ ↓");
  assert.equal(keyWords("/"), "/");
  assert.equal(keyWords("[["), "[[");
});
