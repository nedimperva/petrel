import assert from "node:assert/strict";
import { test } from "node:test";
import { snippetsOf, writtenTrigger } from "../src/collection/snippetText.ts";

const of = (body: string, version?: string) => writtenTrigger(snippetsOf("Email sign-off", body), version);

test("a card shows the trigger that was written, not the one made from its title", () => {
  assert.equal(of(";sig\nThanks"), "sig");
  assert.equal(of("Thanks"), "");
});

test("versions share the note's trigger, and show their own when they have one", () => {
  const shared = ";sig\n## Formal\nBest regards\n## Casual\n;sigc\nCheers\n";
  assert.equal(of(shared), "sig");
  assert.equal(of(shared, "Formal"), "sig");
  assert.equal(of(shared, "Casual"), "sigc");
  assert.equal(of("## Formal\n;a\nBest\n## Casual\n;b\nCheers\n"), "");
  assert.equal(of("## Formal\nBest\n## Casual\nCheers\n", "Formal"), "");
});
