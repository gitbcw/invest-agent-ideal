import assert from "node:assert/strict";
import test from "node:test";

import { isSelfOrDescendantPath, isStrictDescendantPath } from "../src/lib/safe-path.js";

// 路径包含关系曾经有 6 份同名实现，其中一份把“目标就是根目录本身”算作在内、其余不算。
// 这里把两种边界行为固定下来，调用方按名字选，不再各写一份。
const ROOT = "/srv/workspace/user-1";

test("严格子孙路径：根目录之下的路径算在内，根目录本身不算", () => {
  assert.equal(isStrictDescendantPath(ROOT, "/srv/workspace/user-1/methods"), true);
  assert.equal(isStrictDescendantPath(ROOT, "/srv/workspace/user-1/a/b/c.md"), true);
  assert.equal(isStrictDescendantPath(ROOT, ROOT), false);
  assert.equal(isStrictDescendantPath(ROOT, "/srv/workspace/user-1/"), false);
});

test("根本身或子孙路径：根目录本身也算在内", () => {
  assert.equal(isSelfOrDescendantPath(ROOT, ROOT), true);
  assert.equal(isSelfOrDescendantPath(ROOT, "/srv/workspace/user-1/methods"), true);
  assert.equal(isSelfOrDescendantPath(ROOT, "/srv/workspace/user-1/"), true);
});

test("名字带相同前缀的兄弟目录、上级目录、向上穿越都不算在内", () => {
  for (const outside of [
    "/srv/workspace/user-10",
    "/srv/workspace/user-1-backup",
    "/srv/workspace",
    "/srv",
    "/etc/passwd",
    `${ROOT}/../../../etc/passwd`,
    "",
  ]) {
    assert.equal(isStrictDescendantPath(ROOT, outside), false, outside);
    assert.equal(isSelfOrDescendantPath(ROOT, outside), false, outside);
  }
});

test("两个入参基于同一相对基准时结论相同", () => {
  assert.equal(isStrictDescendantPath("workspace/user-1", "workspace/user-1/methods"), true);
  assert.equal(isStrictDescendantPath("workspace/user-1", "workspace/user-1"), false);
  assert.equal(isStrictDescendantPath("workspace/user-1", "workspace/user-10"), false);
});
