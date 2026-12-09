#!/usr/bin/env node
/**
 * lint 基线只减不增。
 *
 * eslint-suppressions.json 记着接入规则时已存在的违规。`npm run lint:baseline` 会把当前全部违规
 * 吸收进基线，手一滑存量就回来了，而 lint 照样通过。这里对比工作区与 HEAD 的基线总数：变多就失败。
 * 提交之后工作区与 HEAD 一致，检查自然通过——它拦的是“改坏了再吸收进基线”这一次提交。
 *
 * 把带存量的代码挪到别的文件时，按文件计数的基线会对不上。正确做法是只对新位置补、再收紧全仓：
 *   npx eslint <目标文件> --suppress-all && npm run lint -- --prune-suppressions
 * 不要对全仓跑 lint:baseline。
 *
 * 运行：node scripts/check-lint-baseline.mjs
 */

import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const FILE = "eslint-suppressions.json";
const committed = execFileSync("git", ["show", `HEAD:${FILE}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

const total = (json) => Object.values(json).reduce(
  (sum, rules) => sum + Object.values(rules).reduce((count, entry) => count + entry.count, 0),
  0,
);
const before = total(JSON.parse(committed));
const after = total(JSON.parse(readFileSync(FILE, "utf8")));

if (after <= before) {
  console.log(`lint 基线未增长: ${after} 条（HEAD ${before} 条）`);
  process.exit(0);
}

const countOf = (json, file) => Object.values(json[file] ?? {}).reduce((count, entry) => count + entry.count, 0);
const current = JSON.parse(readFileSync(FILE, "utf8"));
const previous = JSON.parse(committed);
console.error(`lint 基线增长了 ${after - before} 条（HEAD ${before} 条，工作区 ${after} 条）：`);
for (const file of Object.keys(current).sort()) {
  const growth = countOf(current, file) - countOf(previous, file);
  if (growth > 0) console.error(`  ${file}  +${growth}`);
}
console.error("新违规请修掉；确实是在挪动带存量的代码，见 scripts/check-lint-baseline.mjs 头注释。");
process.exit(1);
