import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// 平台后台按层组织：错误包装与时间工具在底层，其上是审计、Partner、微信监听等查询模块；
// 各组路由只依赖这些低层；任何子模块都不依赖入口文件（入口只做转出）。
const DIR = join(process.cwd(), "src", "routes", "platform");
const LAYERS = ["http", "time", "audit", "partner", "weixin-listeners", "auth-routes", "partner-routes", "mcp-routes", "instance-routes", "telemetry-routes"];
const rankOf = (name: string) => {
  const rank = LAYERS.indexOf(name);
  assert.ok(rank >= 0, `unknown module ${name}; add it to LAYERS in dependency order`);
  return rank;
};

const toPascalCase = (parts: string[]) => parts.map((part) => {
  const head = part[0]; assert.ok(head, "a module name never has an empty hyphen-separated part");
  return head.toUpperCase() + part.slice(1);
}).join("");

test("platform route modules only import from the same or lower layers and never the entry file", () => {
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
    assert.ok(!/from "\.\.\/platform\.js"/.test(source), `${file} must not import the entry file`);
  }
});

test("every route registration is reachable from the entry and each group registers real routes", () => {
  const entry = readFileSync(join(process.cwd(), "src", "routes", "platform.ts"), "utf8");
  assert.match(entry, /export function registerPlatformRoutes\(app: FastifyInstance\)/);
  const body = entry.slice(entry.indexOf("export function registerPlatformRoutes"));
  const called = [...body.matchAll(/\b(register[A-Za-z]+Routes)\(app\);/g)].map((match) => match[1]);
  const routeFiles = readdirSync(DIR).filter((file) => file.endsWith("-routes.ts"));
  assert.equal(called.length, routeFiles.length, "entry calls every route group exactly once");
  assert.equal(new Set(called).size, called.length, "entry calls each route group once");
  // 鉴权钩子必须先于各组路由注册。
  const hookAt = body.indexOf('app.addHook("preHandler"');
  assert.ok(hookAt >= 0, "the platform auth hook must be registered in the entry");
  assert.ok(hookAt < body.indexOf("registerAuthRoutes(app);"), "auth hook must be registered before routes");
  for (const file of routeFiles) {
    const source = readFileSync(join(DIR, file), "utf8");
    const name = file.replace(/\.ts$/, "");
    const fnName = `register${toPascalCase(name.split("-")).replace(/Routes$/, "")}Routes`;
    assert.ok(called.includes(fnName), `${file} defines ${fnName} but the entry never calls it`);
    assert.ok((source.match(/\bapp\.(get|post|put|patch|delete)\b/g) ?? []).length > 0, `${file} registers no routes`);
  }
});
