import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// 自动化任务服务按层组织：类型与纯函数在底层，行映射在其上，再往上是状态流转、运行租约与列表、纯调度计算，任务与运行编排在最上；
// 低层不依赖高层，任何子模块都不依赖入口文件（入口只做转出）。
const DIR = join(process.cwd(), "src", "services", "automation-tasks");
const LAYERS = ["types", "common", "rows", "definition", "status", "run-lease", "run-list", "schedule", "tasks", "runs", "audit"];
const rankOf = (name: string) => {
  const rank = LAYERS.indexOf(name);
  assert.ok(rank >= 0, `unknown module ${name}; add it to LAYERS in dependency order`);
  return rank;
};

test("automation task modules only import from the same or lower layers and never the entry file", () => {
  const files = readdirSync(DIR).filter((file) => file.endsWith(".ts"));
  assert.equal(files.length, LAYERS.length, "every module is placed in the layer order");
  for (const file of files) {
    const source = readFileSync(join(DIR, file), "utf8");
    const self = file.replace(/\.ts$/, "");
    for (const match of source.matchAll(/from\s+"\.\/([A-Za-z-]+)\.js"/g)) {
      const target = match[1]; assert.ok(target, `${file} has an import whose target the layer rule cannot read`);
      assert.notEqual(target, self, `${file} imports itself`);
      assert.ok(rankOf(target) <= rankOf(self), `${file} imports ${target}.js, which sits in a higher layer`);
    }
    assert.ok(!/from "\.\.\/automation-tasks\.js"/.test(source), `${file} must not import the entry file`);
  }
});

test("the entry file only re-exports the task service API", () => {
  const entry = readFileSync(join(process.cwd(), "src", "services", "automation-tasks.ts"), "utf8");
  assert.ok(!/\bfunction\b/.test(entry.replace(/export (type )?\{[^}]*\} from "[^"]+";/g, "")), "entry must not contain logic");
  const exported = new Set([...entry.matchAll(/export (?:type )?\{([^}]+)\} from/g)].flatMap((match) => {
    const names = match[1]; assert.ok(names, "an export list the boundary rule cannot read");
    return names.split(",").map((name) => name.trim());
  }));
  for (const name of ["createAutomationTask", "updateAutomationTask", "claimAutomationTaskRun", "finishAutomationTaskRun", "nextAutomationRunAt", "listDueAutomationTasks", "AutomationTaskError", "AutomationTaskRecord"]) {
    assert.ok(exported.has(name), `entry must keep exporting ${name}`);
  }
});
