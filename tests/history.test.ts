import assert from "node:assert/strict";
import { test } from "node:test";
import { historyRows, reasonLabel } from "../src/versions/rows.ts";

const kept = [
  { id: 5, reason: "edit", createdAt: 505 },
  { id: 4, reason: "ai", createdAt: 501 },
  { id: 3, reason: "edit", createdAt: 402 },
  { id: 2, reason: "edit", createdAt: 401 },
  { id: 1, reason: "before_append", createdAt: 201 },
];
// A day is a hundred, and today is the fifth.
const name = { day: (ms: number) => `day ${Math.floor(ms / 100)}`, time: (ms: number) => `t${ms % 100}`, today: (ms: number) => ms >= 500 };
const lines = (at: number) => historyRows(kept, at, name).map((r) => `${r.under ? "  " : ""}${r.name}, ${r.side} (${r.at})`);

test("today is listed by time, a day before is one line", () => {
  assert.deepEqual(lines(0), ["t5, while writing (0)", "t1, before Claude (1)", "day 4, 2 texts (2)", "day 2, before a capture (4)"]);
});

test("a day with several texts opens when one of them is looked at", () => {
  assert.deepEqual(lines(3).slice(2), ["day 4, 2 texts (2)", "  t2, while writing (2)", "  t1, while writing (3)", "day 2, before a capture (4)"]);
});

test("looking at the page as it is now opens no day", () => {
  assert.equal(lines(-1).length, 4);
});

test("a reason nobody named says nothing", () => {
  assert.equal(reasonLabel("something new"), "");
});
