import assert from "node:assert/strict";
import test from "node:test";

import {
  UNKNOWN_USER_PASSWORD_HASH,
  verifyLoginPassword,
  type PasswordCompare,
} from "../src/lib/auth/credentials";

function countingCompare(result: boolean) {
  const calls: Array<{ plain: string; hash: string }> = [];
  const compare: PasswordCompare = async (plain, hash) => {
    calls.push({ plain, hash });
    return result;
  };
  return { calls, compare };
}

test("unknown account and wrong password each run exactly one hash comparison", async () => {
  const existingHash = `$2a$10$existing-${process.pid}-${Date.now()}`;
  const missing = countingCompare(false);
  const verdictMissing = await verifyLoginPassword(null, "secret-1", missing.compare);

  const mismatch = countingCompare(false);
  const verdictMismatch = await verifyLoginPassword({ passwordHash: existingHash }, "secret-1", mismatch.compare);

  assert.deepEqual(missing.calls, [{ plain: "secret-1", hash: UNKNOWN_USER_PASSWORD_HASH }]);
  assert.deepEqual(mismatch.calls, [{ plain: "secret-1", hash: existingHash }]);
  assert.equal(missing.calls.length, mismatch.calls.length);
  assert.deepEqual([verdictMissing.ok, verdictMissing.failure], [false, "user_not_found"]);
  assert.deepEqual([verdictMismatch.ok, verdictMismatch.failure], [false, "password_mismatch"]);
});

test("correct password passes and no comparison is skipped", async () => {
  const matched = countingCompare(true);
  const verdict = await verifyLoginPassword({ passwordHash: "stored-hash" }, "secret-1", matched.compare);
  assert.equal(matched.calls.length, 1);
  assert.deepEqual(verdict, { ok: true, failure: null });
});

test("placeholder hash never matches the real bcrypt and costs a full hash", async () => {
  const verdict = await verifyLoginPassword(null, "secret-1");
  assert.deepEqual(verdict, { ok: false, failure: "user_not_found" });
  assert.match(UNKNOWN_USER_PASSWORD_HASH, /^\$2a\$10\$/);
});
