// What changed between two texts, as one text on the page (`npm test`).

import { test } from "node:test";
import assert from "node:assert/strict";
import { changes, lineDiff, said, type Changes, type Part } from "../src/versions/diff.ts";

/** The woven text with the marks written in: `-gone-` and `+new+`. */
const show = (c: Changes) => {
  let out = "";
  let at = 0;
  for (const m of c.marks) {
    out += c.text.slice(at, m.from) + (m.kind === "del" ? "-" : "+") + c.text.slice(m.from, m.to) + (m.kind === "del" ? "-" : "+");
    at = m.to;
  }
  return out + c.text.slice(at);
};
const side = (parts: Part[], keep: "add" | "del") => parts.filter((p) => p.kind === "same" || p.kind === keep).map((p) => p.text).join("");

test("both lines can be rebuilt from a line's parts", () => {
  for (const [from, to] of [
    ["", ""],
    ["", "new text"],
    ["old text", ""],
    ["the quick brown fox", "the slow brown fox"],
    ["a b c d e", "a c d x e f"],
    ["see [[Petrel ideas]] for it", "see [[Petrel notes]] for it, soon"],
  ]) {
    const parts = lineDiff(from, to);
    assert.equal(side(parts, "del"), from);
    assert.equal(side(parts, "add"), to);
  }
});

test("a changed word is one word that goes and one that comes", () => {
  assert.equal(show(changes("Next is the Windows build.", "Next is the macOS build.")), "Next is the -Windows-+macOS+ build.");
  assert.deepEqual([changes("Next is the Windows build.", "Next is the macOS build.").add], [1]);
});

test("what stays between two changes is a word, never a space or a comma", () => {
  assert.equal(show(changes("we go red blue home now", "we go green pink home now")), "we go -red blue-+green pink+ home now");
});

test("a line that became part of the one above is struck, and the words are new where they are", () => {
  const from = "- [[Petrel ideas]] has the icon notes.\nOne more line about the icon.\n";
  const to = "- [[Petrel ideas]] has the icon notes, and one more line about the icon.\n";
  assert.equal(show(changes(from, to)), "- [[Petrel ideas]] has the icon notes+, and one more line about the icon+.\n-One more line about the icon.-");
});

test("a whole line is marked from its first word, not from its dot or box", () => {
  assert.equal(show(changes("- milk\n- eggs", "- milk")), "- milk\n- -eggs-");
  assert.equal(show(changes("Buy milk", "Buy milk\n- [ ] Call the bank")), "Buy milk\n- [ ] +Call the bank+");
});

test("a paragraph made into a list is not one line changed", () => {
  assert.equal(show(changes("Milk and eggs", "- Milk\n- Eggs")), "-Milk and eggs-\n- +Milk+\n- +Eggs+");
});

test("links and blanks change as a whole", () => {
  assert.equal(show(changes("Review this {{language}} code well", "Review this {{lang}} code well")), "Review this -{{language}}-+{{lang}}+ code well");
});

test("one end of a code block does not turn the page into code", () => {
  const c = changes("```\nls\n```\nafter", "```sh\nls\n```\nafter");
  assert.equal(c.text.split("\n").filter((l) => l.startsWith("```")).length, 2);
});

test("a text all new after a long one comes first", () => {
  const old = Array.from({ length: 8 }, (_, i) => `line ${"abcdefgh"[i]}`).join("\n");
  assert.ok(show(changes(old, "Nothing shared")).startsWith("+Nothing shared+"));
});

test("the same text has nothing marked", () => {
  assert.deepEqual(changes("x y\n", "x y"), { text: "x y", marks: [], add: 0, del: 0 });
});

test("two long texts with nothing in common are quick", () => {
  const n = 2500;
  const from = Array.from({ length: n }, (_, i) => `a${i}`).join("\n");
  const to = Array.from({ length: n }, (_, i) => `b${i}`).join("\n");
  const t = Date.now();
  const c = changes(`start\n${from}\nend`, `start\n${to}\nend`);
  assert.ok(Date.now() - t < 800);
  assert.deepEqual([c.add, c.del], [n, n]);
});

test("said in words", () => {
  assert.equal(said({ add: 2, del: 6 }, true), "6 words go, 2 come back");
  assert.equal(said({ add: 1, del: 0 }), "1 word comes");
  assert.equal(said({ add: 0, del: 1 }), "1 word goes");
  assert.equal(said({ add: 0, del: 0 }), "");
});
