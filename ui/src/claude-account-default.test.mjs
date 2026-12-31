import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { canSelectDefaultAccount, cardDefaultAccountAction } from "./claude-account-default.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("cardDefaultAccountAction shows an enabled action only for non-default ready Code accounts", () => {
  const ready = { id: "a", email: "a@example.test", status: "ready", code_unlinked: false };
  const unlinked = { id: "b", email: "b@example.test", status: "ready", code_unlinked: true };
  const signedOut = { id: "c", email: "c@example.test", status: "signed_out", code_unlinked: false };
  const draft = { id: "d", email: "", status: "pending", code_unlinked: false };

  assert.equal(canSelectDefaultAccount(ready), true);
  assert.equal(canSelectDefaultAccount(unlinked), false);
  assert.equal(canSelectDefaultAccount(signedOut), false);
  assert.equal(canSelectDefaultAccount(draft), false);

  // Ready non-default account can be promoted directly.
  assert.deepEqual(cardDefaultAccountAction(ready, false), { disabled: false, reason: "" });
  // Current default account already carries the default badge, no redundant button.
  assert.equal(cardDefaultAccountAction(ready, true), null);
  // Draft / unbound accounts cannot be set as default.
  assert.equal(cardDefaultAccountAction(draft, false), null);
  // Bound but unlinked or signed-out accounts stay visible as disabled with a clear reason.
  assert.deepEqual(cardDefaultAccountAction(unlinked, false), { disabled: true, reason: "code_unlinked" });
  assert.deepEqual(cardDefaultAccountAction(signedOut, false), { disabled: true, reason: "not_ready" });
});

test("ProfileCard settings panel exposes Set as default account wired to action default", () => {
  const source = read("./claude-accounts.jsx");
  assert.match(source, /cardDefaultAccountAction\(profile,\s*isDefault\)/);
  assert.match(source, /change\(\{\s*action:\s*"default",\s*id:\s*profile\.id\s*\}\)/);
  assert.match(source, /tr\("设为默认账号"\)/);
});
