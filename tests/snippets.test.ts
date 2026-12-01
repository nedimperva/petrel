import { test } from "node:test";
import assert from "node:assert/strict";
import {
  copyBody,
  exactSnippets,
  isCopyFolder,
  matchSnippets,
  snippetOf,
  snippetsOf,
  stripTriggers,
  template,
} from "../src/collection/snippetText.ts";
import { versionsOf } from "../src/collection/versions.ts";

test("a line like ;sig is the trigger and leaves the text", () => {
  const s = snippetOf("Email sign-off", ";sig\nBest,\nNedim\n");
  assert.equal(s.trigger, "sig");
  assert.equal(s.explicit, true);
  assert.equal(s.body, "Best,\nNedim");
});

test("without one the title is the trigger", () => {
  const s = snippetOf("Meeting link", "https://meet.example/abc");
  assert.equal(s.trigger, "meetinglink");
  assert.equal(s.explicit, false);
});

test("isCopyFolder covers all copyable collections and respects .petrel overrides", () => {
  assert.equal(isCopyFolder("Snippets"), true);
  assert.equal(isCopyFolder("Prompts/Coding"), true);
  assert.equal(isCopyFolder("Templates"), true);
  assert.equal(isCopyFolder("Commands"), true);
  assert.equal(isCopyFolder("Notes"), false);
  assert.equal(isCopyFolder("inbox"), false);
  assert.equal(isCopyFolder("journal"), false);
  assert.equal(isCopyFolder("", { "": { copy: "yes" } }), false);
  assert.equal(isCopyFolder("Recipes", { Recipes: { copy: "yes" } }), true);
  assert.equal(isCopyFolder("Prompts", { Prompts: { copy: "no" } }), false);
});

test("multi-version ## headings share a top-level trigger", () => {
  const body = ";sig\n\n## Formal\nBest regards,\nNedim\n\n## Casual\nCheers,\nNedim\n";
  const list = snippetsOf("Email sign-off", body);
  assert.equal(list.length, 2);
  assert.deepEqual(
    list.map((s) => [s.trigger, s.version, s.body]),
    [
      ["sig", "Formal", "Best regards,\nNedim"],
      ["sig", "Casual", "Cheers,\nNedim"],
    ],
  );
  // Multiple exact matches: auto-expand must not guess.
  assert.equal(exactSnippets(list, "sig").length, 2);
});

test("multi-version ## headings support per-version triggers and mixed group trigger", () => {
  const body = ";sig\n\n## Formal\n;sigf\nBest regards,\n\n## Casual\n;sigc\nCheers,\n";
  const list = snippetsOf("Email sign-off", body);
  assert.equal(list.length, 2);
  assert.equal(list[0].trigger, "sigf");
  assert.equal(list[0].groupTrigger, "sig");
  assert.equal(list[0].body, "Best regards,");
  assert.equal(list[1].trigger, "sigc");
  assert.equal(list[1].groupTrigger, "sig");
  assert.equal(list[1].body, "Cheers,");

  // Single exact per-version trigger -> unique match for auto-expand.
  assert.deepEqual(
    exactSnippets(list, "sigf").map((s) => s.version),
    ["Formal"],
  );
  // Shared group trigger -> returns both versions for selection.
  assert.deepEqual(
    exactSnippets(list, "sig").map((s) => s.version),
    ["Formal", "Casual"],
  );
});

test("per-version triggers work without a top-level trigger", () => {
  const body = "## Short\n;rev\nReview briefly.\n\n## Deep\n;revd\nReview thoroughly.\n";
  const list = snippetsOf("Code review", body);
  assert.deepEqual(
    list.map((s) => [s.trigger, s.explicit, s.version, s.body]),
    [
      ["rev", true, "Short", "Review briefly."],
      ["revd", true, "Deep", "Review thoroughly."],
    ],
  );
  assert.equal(exactSnippets(list, "rev").length, 1);
});

test("triggers and ## headings inside fenced code blocks are ignored", () => {
  const body = ";code\n```sh\n;notatrigger\n## not a heading\n## still not\n```\n";
  const list = snippetsOf("Shell", body);
  assert.equal(list.length, 1);
  assert.equal(list[0].trigger, "code");
  assert.equal(list[0].version, undefined);
  assert.match(list[0].body, /;notatrigger/);
});

test("copyBody strips triggers for all copyable collections including per-version triggers", () => {
  const body = ";sig\n\n## Formal\n;sigf\nBest regards,\n\n## Casual\n;sigc\nCheers,\n";
  const cleaned = copyBody({ folder: "Prompts", title: "Sign-off", body });
  const vs = versionsOf(cleaned);
  assert.deepEqual(vs, [
    { name: "Formal", text: "Best regards," },
    { name: "Casual", text: "Cheers," },
  ]);

  // Custom collection marked copy: yes strips triggers too; regular pages do not.
  assert.equal(
    copyBody({ folder: "Emails", title: "Follow-up", body: ";fu\nChecking in." }, { Emails: { copy: "yes" } }),
    "Checking in.",
  );
  assert.equal(copyBody({ folder: "Notes", title: "Notes", body: ";fu\nKeep me." }), ";fu\nKeep me.");
  assert.equal(stripTriggers(";a\nHello\n"), "Hello");
});

test("exact triggers come first, then starts, then title/version words", () => {
  const list = [snippetOf("Signature long", ";sigl\nx"), snippetOf("Email sign-off", ";sig\ny"), snippetOf("A sigh", "z")];
  assert.deepEqual(
    matchSnippets(list, "sig").map((s) => s.trigger),
    ["sig", "sigl", "asigh"],
  );
  assert.deepEqual(matchSnippets(list, "zz"), []);
});

test("exactSnippets prefers explicit triggers over title fallbacks", () => {
  const list = [snippetOf("Fix", "Fallback note"), snippetOf("Quick fix prompt", ";fix\nExplicit prompt")];
  const exact = exactSnippets(list, "fix");
  assert.equal(exact.length, 1);
  assert.equal(exact[0].body, "Explicit prompt");
});

test("blanks become fields, the same one twice is one field, today is written", () => {
  const now = new Date(2026, 10, 19);
  const t = template("Hi {{name}}, see you {{when|Monday}}. Thanks {{name}}. {{today}} \\{{x}}", now);
  assert.ok(t);
  assert.match(t!, /^Hi \$\{name\}, see you \$\{Monday\}\. Thanks \$\{name\}\. .*2026.* \{\{x\}\}\$\{\}$/);
  assert.equal(template("no blanks"), null);
  assert.equal(template("costs ${5} {{x}}"), null);
});
