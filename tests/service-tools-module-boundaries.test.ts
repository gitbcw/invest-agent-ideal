import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// 服务工具按层组织：工具族文件依赖确认与公共模块，公共模块不反向依赖工具族，
// 任何子模块都不依赖入口文件。分层一旦被打破，循环引用和“改一处牵动全局”会重新出现。
const DIR = join(process.cwd(), "src", "mcp", "service-tools");
const RANK: Record<string, number> = { context: 0, common: 1, "portfolio-changes": 2, "artifact-publication": 3, confirmation: 4 };
const FAMILY_RANK = 5;

const moduleOf = (file: string) => file.replace(/\.ts$/, "");
const files = readdirSync(DIR).filter((file) => file.endsWith(".ts"));

test("service tool modules only import from lower layers and never from the entry file", () => {
  assert.ok(files.length >= 10, `expected the split modules to exist, found ${files.length}`);
  const rankOf = (name: string) => RANK[name] ?? FAMILY_RANK;
  for (const file of files) {
    const source = readFileSync(join(DIR, file), "utf8");
    const self = moduleOf(file);
    for (const match of source.matchAll(/from\s+"\.\/([A-Za-z-]+)\.js"/g)) {
      const target = match[1];
      assert.ok(target !== undefined, `${file} imports a module whose name was not captured`);
      assert.notEqual(target, self, `${file} imports itself`);
      assert.ok(rankOf(target) <= rankOf(self), `${file} (rank ${rankOf(self)}) imports ${target}.js (rank ${rankOf(target)}): lower layers must not depend on higher ones`);
    }
    assert.ok(!/service-tools-core\.js/.test(source), `${file} must not import the entry file`);
  }
});

test("the entry file forwards by tool-name prefix and exposes the same public surface", () => {
  const source = readFileSync(join(process.cwd(), "src", "mcp", "service-tools-core.ts"), "utf8");
  assert.match(source, /export async function callServiceTool\(/);
  assert.match(source, /export function serviceToolContextFromEnv\(/);
  // 上下文类型与校验函数的实体在 context 模块，入口负责转出。
  assert.match(source, /export \{ assertScheduledReviewTarget \} from "\.\/service-tools\/context\.js";/);
  assert.match(source, /export type \{ ServiceToolContext \} from "\.\/service-tools\/context\.js";/);
  // 入口只做前缀转发：完整的工具名分派在族文件里。
  const forwarded = [...source.matchAll(/^ {4}case "([a-z_]+)":$/gm)].map((match) => match[1])
    .filter((prefix): prefix is string => prefix !== undefined);
  assert.ok(forwarded.length >= 15, `entry should forward every tool prefix, found ${forwarded.length}`);
  assert.ok(forwarded.every((prefix) => !prefix.includes(".")), "entry switches on prefixes, not full tool ids");
});
