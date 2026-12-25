// Songs: which lines are chords, and which word each chord stands over (`npm test`).

import { test } from "node:test";
import assert from "node:assert/strict";
import { bracketChords, chordLine, isSong, overWords, withoutChords } from "../src/note/songs.ts";

test("a line of chords is told from a line of words", () => {
  assert.deepEqual(chordLine("Am        Dm"), [
    { at: 0, chord: "Am" },
    { at: 10, chord: "Dm" },
  ]);
  assert.deepEqual(chordLine("| C  D/F# | Gsus4 x2")!.map((c) => c.chord), ["C", "D/F#", "Gsus4"]);
  assert.equal(chordLine("Kad ja pođoh"), null);
  assert.equal(chordLine("Am I late"), null);
  assert.equal(chordLine(""), null);
});

test("a song is a note with chords in brackets, or lines of them over the words", () => {
  assert.ok(isSong("[Am]Kad ja [C]pođoh\nna Bembašu"));
  assert.ok(isSong("Am   Dm\nKad ja pođoh\nE7   Am\nna vodu"));
  assert.ok(isSong("C\nOne line", "Songs"));
  assert.ok(!isSong("C\nOne line"));
  assert.ok(!isSong("A\nfirst\nB\nsecond"), "single letters alone are a list, not chords");
  assert.ok(!isSong("A [link](x) and [[a note]]"));
});

test("each chord moves to the start of the word it stands over", () => {
  assert.deepEqual(overWords(chordLine("Am        Dm")!, "Kad ja pođoh na Bembašu"), [
    { at: 0, chord: "Am" },
    { at: 7, chord: "Dm" },
  ]);
  // Over a space: the word after it. Past the words: where it was. Two over one word: the second stays.
  assert.deepEqual(overWords([{ at: 3, chord: "C" }], "Kad ja"), [{ at: 4, chord: "C" }]);
  assert.deepEqual(overWords([{ at: 12, chord: "C" }], "Kad ja"), [{ at: 12, chord: "C" }]);
  assert.deepEqual(overWords([{ at: 0, chord: "C" }, { at: 3, chord: "G" }], "Bembašu"), [
    { at: 0, chord: "C" },
    { at: 3, chord: "G" },
  ]);
});

test("chords in brackets keep their place on the line", () => {
  assert.deepEqual(bracketChords("[Am]Kad [C]ja"), [
    { at: 0, to: 4, chord: "Am" },
    { at: 8, to: 11, chord: "C" },
  ]);
});

test("a preview of a song is its words", () => {
  assert.equal(withoutChords("Capo 2\n\nAm        Dm\nKad ja [Am]pođoh\nE7   Am\nna vodu", "Songs"), "Capo 2\n\nKad ja pođoh\nna vodu");
  assert.equal(withoutChords("C\nOne line"), "C\nOne line");
});
