import assert from "node:assert/strict";
import { test } from "node:test";
import { counted, weekWords } from "../src/journal/lookBack.ts";
import { lastWeek } from "../src/journal/days.ts";

const say = (bits: { text: string; opens?: string }[]) => bits.map((b) => (b.opens ? `[${b.text}]` : b.text)).join("");

test("a collection is counted in its own words", () => {
  assert.equal(counted("Notes", 6), "6 notes");
  assert.equal(counted("Prompts", 1), "1 prompt");
  assert.equal(counted("Travel", 2), "2 in Travel");
  assert.equal(counted("Movies", 1), "1 in Movies");
  assert.equal(counted("Glass", 3), "3 in Glass");
  assert.equal(counted("APIs", 3), "3 APIs");
});

test("the week is one sentence, and its counts open their lists", () => {
  const wrote = [
    { name: "Notes", place: "c:", n: 6 },
    { name: "Prompts", place: "c:Prompts", n: 2 },
  ];
  assert.equal(say(weekWords(wrote, 3)), "You wrote [6 notes] and [2 prompts], and [3 captures] wait in the Inbox.");
  assert.equal(say(weekWords([...wrote, { name: "Travel", place: "c:Travel", n: 1 }], 0)), "You wrote [6 notes], [2 prompts] and [1 in Travel].");
  assert.equal(say(weekWords([], 1)), "Nothing new this week, and [1 capture] waits in the Inbox.");
  assert.equal(say(weekWords([], 0)), "Nothing new this week.");
});

test("the days of the week are said the way every day is", () => {
  assert.equal(lastWeek(new Date(2026, 11, 25, 12)).label, "Sat 19 to Fri 25 December");
  assert.equal(lastWeek(new Date(2026, 11, 2, 12)).label, "Thu 26 November to Wed 2 December");
});
