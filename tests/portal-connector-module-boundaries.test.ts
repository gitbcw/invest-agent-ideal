import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Portal 连接器按层组织：协议与响应封装在底层，其上是作用域、载荷规整、反向通道；
// 各命令族只依赖这些低层；运行时（连接循环与命令分发）在最上，任何子模块都不依赖入口文件。
const DIR = join(process.cwd(), "src", "portal", "connector");
const LOW = ["protocol", "scope", "payload", "relay"];
const HIGH = ["runtime"];
const isFamily = (name: string) => !LOW.includes(name) && !HIGH.includes(name);
const rankOf = (name: string) => (LOW.includes(name) ? LOW.indexOf(name) : isFamily(name) ? LOW.length : LOW.length + 1);

test("connector modules only import from the same or lower layers and never the entry file", () => {
  const files = readdirSync(DIR).filter((file) => file.endsWith(".ts"));
  const families = files.filter((file) => isFamily(file.replace(/\.ts$/, "")));
  assert.ok(families.length >= 10, `expected the command families to exist, found ${families.length}`);
  for (const file of files) {
    const source = readFileSync(join(DIR, file), "utf8");
    const self = file.replace(/\.ts$/, "");
    for (const match of source.matchAll(/from\s+"\.\/([A-Za-z-]+)\.js"/g)) {
      const target = match[1]; assert.ok(target, `${file} has an import whose target the layer rule cannot read`);
      assert.notEqual(target, self, `${file} imports itself`);
      assert.ok(rankOf(target) <= rankOf(self), `${file} imports ${target}.js, which sits in a higher layer`);
    }
    assert.ok(!/from "\.\.\/connector\.js"/.test(source), `${file} must not import the entry file`);
  }
});

test("every command family owns exactly one handler and the runtime forwards to all of them", () => {
  const runtime = readFileSync(join(DIR, "runtime.ts"), "utf8");
  const handlers = [...runtime.matchAll(/return (handle[A-Za-z]+Command)\(/g)].map((match) => match[1]);
  const unique = new Set(handlers);
  for (const file of readdirSync(DIR)) {
    if (!file.endsWith(".ts") || !isFamily(file.replace(/\.ts$/, ""))) continue;
    const source = readFileSync(join(DIR, file), "utf8");
    const own = [...source.matchAll(/^(?:export )?async function (handle[A-Za-z]+Command)\(/gm)].map((match) => match[1]);
    assert.equal(own.length, 1, `${file} must define exactly one command handler`);
    assert.ok(unique.has(own[0]), `${file} defines ${own[0]} but runtime.ts never forwards to it`);
  }
  // 分支体落在族文件里；运行时只做转发，不含业务分支。
  assert.ok(!/^ {4}case TYPES\.[A-Z_]+:\n {6}(?!return handle)/m.test(runtime), "runtime.ts must only forward to family handlers");
});
