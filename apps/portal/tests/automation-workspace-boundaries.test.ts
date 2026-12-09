import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

// 自动化工作台按层组织：工具与基础部件在底层，其上是行与视图，入口只按视图分发。
// 低层不依赖高层，任何子模块都不依赖入口；含 JSX 或 Hook 的模块必须带 "use client" 指令。
// 路径相对本测试文件解析，不依赖运行目录。
const ROOT = new URL("../src/components/automation/", import.meta.url);
const ENTRY = new URL("AutomationWorkspace.tsx", ROOT);
const DIR = new URL("workspace/", ROOT);
const LAYERS = [
  "format",
  "query",
  "editor-state",
  "Primitives",
  "use-dialog-interactions",
  "AttachmentPickerDialog",
  "TaskRow",
  "RunRow",
  "TaskListView",
  "RunListView",
  "TemplatesView",
  "EditorView",
  "TaskDetailView",
  "RunDetailView",
  "AutomationHeader",
];
const VIEWS = [
  "AutomationHeader",
  "TaskListView",
  "RunListView",
  "TemplatesView",
  "EditorView",
  "TaskDetailView",
  "RunDetailView",
];
const moduleOf = (file: string) => file.replace(/\.tsx?$/, "");
const rankOf = (name: string) => {
  const rank = LAYERS.indexOf(name);
  assert.ok(rank >= 0, `unknown module ${name}; add it to LAYERS in dependency order`);
  return rank;
};

test("workspace modules only import from the same or lower layers and never the entry", () => {
  const files = readdirSync(DIR);
  assert.deepEqual(files.map(moduleOf).sort(), [...LAYERS].sort(), "every module is placed in the layer order");
  for (const file of files) {
    const source = readFileSync(new URL(file, DIR), "utf8");
    const self = moduleOf(file);
    for (const match of source.matchAll(/from\s+"\.\/([A-Za-z-]+)"/g)) {
      const target = match[1];
      assert.ok(target, `${file} has an import without a module name`);
      assert.notEqual(target, self, `${file} imports itself`);
      assert.ok(rankOf(target) <= rankOf(self), `${file} (rank ${rankOf(self)}) imports ${target} (rank ${rankOf(target)}): lower layers must not depend on higher ones`);
    }
    assert.ok(!/from\s+"\.\.\/AutomationWorkspace"/.test(source), `${file} must not import the entry file`);
  }
});

test("the entry only dispatches views and keeps the public surface", () => {
  const source = readFileSync(ENTRY, "utf8");
  assert.ok(source.startsWith('"use client";'), "the entry stays a client component module");
  assert.match(source, /export function AutomationWorkspace\(/);
  assert.equal((source.match(/^(?:export )?(?:async )?function \w+/gm) ?? []).length, 1, "the entry defines only AutomationWorkspace");
  for (const view of VIEWS) {
    assert.ok(source.includes(`from "./workspace/${view}"`), `the entry must render ${view}`);
  }
  assert.ok(!/from\s+"\.\.\/assets\/api"|from\s+"\.\/api"/.test(source), "the entry does not talk to the API directly");
});

test("every module with JSX or hooks carries the use client directive", () => {
  for (const file of readdirSync(DIR)) {
    const source = readFileSync(new URL(file, DIR), "utf8");
    const clientOnly = file.endsWith(".tsx") || /\buse[A-Z]\w*\(/.test(source);
    if (clientOnly) assert.ok(source.startsWith('"use client";'), `${file} uses JSX or hooks and must start with "use client"`);
    else assert.ok(!source.startsWith('"use client";'), `${file} is a plain helper and must not be marked as a client component module`);
  }
});
