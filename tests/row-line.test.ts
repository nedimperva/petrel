// The line under a page's name in a list (`npm test`).

import { test } from "node:test";
import assert from "node:assert/strict";
import { firstWordsOf } from "../src/library/rowLine.ts";

test("a page's first words read as one line", () => {
  assert.equal(firstWordsOf("The Linux beta is out. Next is the Windows build.\nOpen questions", "Tern release"), "The Linux beta is out. Next is the Windows build. Open questions");
  assert.equal(firstWordsOf("• The Peregrine\n• H is for Hawk\n• The Seabird’s Cry", "Reading list"), "The Peregrine, H is for Hawk, The Seabird’s Cry");
  assert.equal(firstWordsOf("Monday\n☑ Tern changelog\n☐ Petrel inbox screen", "Week plan"), "Monday, Tern changelog, Petrel inbox screen");
  assert.equal(firstWordsOf("Garden\nTomatoes need sun", "garden"), "Tomatoes need sun");
  assert.equal(firstWordsOf("", "Empty"), "");
});
