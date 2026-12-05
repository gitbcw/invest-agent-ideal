import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { openDatabaseAt } from "../src/lib/db";
import { UiPreferenceRepository } from "../src/lib/ui-preferences";

function freshDb() {
  const root = mkdtempSync(path.join(tmpdir(), "portal-ui-prefs-"));
  const db = openDatabaseAt(path.join(root, "portal.db"));
  return { db, cleanup: () => { db.close(); rmSync(root, { recursive: true, force: true }); } };
}

test("界面偏好按用户隔离，合并顶层键，null 删除键", () => {
  const { db, cleanup } = freshDb();
  try {
    const repo = new UiPreferenceRepository(db);
    assert.deepEqual(repo.read("usr_a"), {});
    const saved = repo.update("usr_a", { screenDefaults: { scope: "holding", limit: 10 } });
    assert.deepEqual(saved, { screenDefaults: { scope: "holding", limit: 10 } });
    repo.update("usr_a", { reviewDefaults: { range: "60d" } });
    assert.deepEqual(repo.read("usr_a"), { screenDefaults: { scope: "holding", limit: 10 }, reviewDefaults: { range: "60d" } });
    repo.update("usr_a", { screenDefaults: null });
    assert.deepEqual(repo.read("usr_a"), { reviewDefaults: { range: "60d" } });
    assert.deepEqual(repo.read("usr_b"), {}, "other users must not see anyone else's preferences");
  } finally {
    cleanup();
  }
});

test("界面偏好拒绝过大的内容", () => {
  const { db, cleanup } = freshDb();
  try {
    const repo = new UiPreferenceRepository(db);
    assert.throws(() => repo.update("usr_a", { screenDefaults: { basis: "x".repeat(20_000) } }), /偏好内容过大/);
    assert.deepEqual(repo.read("usr_a"), {});
  } finally {
    cleanup();
  }
});
