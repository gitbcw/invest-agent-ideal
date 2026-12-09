import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import Database from "better-sqlite3";
import { BASE_SCHEMA_SQL } from "../src/db/schema-sql.js";

// 数据库模块按层组织：连接、库表数据、库表工具在底层，其上是种子与各类迁移；
// 入口只保留 initDb 编排。种子与迁移只依赖底层，不互相依赖，任何子模块都不依赖入口。
const DIR = join(process.cwd(), "src", "db");
const FOUNDATION = ["connection", "schema-sql", "schema-utils"];
const HELPERS = ["seed", "migrations/legacy", "migrations/checkpoints", "migrations/agent-space", "migrations/attention"];
const MODULES = [...FOUNDATION, ...HELPERS];
// 入口与 drizzle 表定义不是这次拆分出的模块
const PREEXISTING = ["index", "schema"];

const sourceOf = (module: string) => readFileSync(join(DIR, `${module}.ts`), "utf8");
// 模块名统一用 / 分隔，相对导入按 posix 规则解析成模块名
const targetOf = (module: string, specifier: string) => posix.normalize(posix.join(posix.dirname(module), specifier)).replace(/\.js$/, "");

test("every database module is placed in the layer order and imports only the foundation layers", () => {
  const modules = readdirSync(DIR, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .map((entry) => posix.normalize(posix.relative(DIR, join(entry.parentPath, entry.name))).replace(/\.ts$/, ""))
    .filter((module) => !PREEXISTING.includes(module))
    .sort();
  assert.deepEqual(modules, [...MODULES].sort(), "every module is placed in the layer order");
  for (const module of MODULES) {
    for (const match of sourceOf(module).matchAll(/from\s+"(\.\.?\/[^"]+)"/g)) {
      const specifier = match[1]; assert.ok(specifier, `${module} has an import the layer rule cannot read`);
      const target = targetOf(module, specifier);
      // 指向数据库模块目录之外的导入（外部库、lib）不受分层约束
      if (!MODULES.includes(target) && !PREEXISTING.includes(target)) continue;
      assert.notEqual(target, module, `${module} imports itself`);
      assert.ok(FOUNDATION.includes(target) || target === "schema", `${module} imports ${target}: it may only depend on ${[...FOUNDATION, "schema"].join(", ")}`);
    }
  }
});

test("the entry only orchestrates and every seed or migration helper runs exactly once", () => {
  const entry = sourceOf("index");
  assert.match(entry, /export \{ sqlite, db \} from "\.\/connection\.js";/);
  assert.match(entry, /export function initDb\(\)/);
  assert.equal((entry.match(/^export /gm) ?? []).length, 2, "the public surface stays sqlite, db and initDb");
  const helpers = HELPERS.flatMap((module) => [...sourceOf(module).matchAll(/^export function (\w+)\(/gm)].map((match) => match[1]));
  // 下限防止这条检查在没有导出函数时空转通过；新增迁移函数时不需要改这个数
  assert.ok(helpers.length >= 19, `expected the seed and migration helpers to be exported, found ${helpers.length}`);
  for (const helper of helpers) {
    assert.equal((entry.match(new RegExp(`^  ${helper}\\(\\);$`, "gm")) ?? []).length, 1, `initDb must call ${helper} exactly once`);
  }
  // 建表在前，补列与迁移居中，索引最后：索引依赖补列之后才存在的列。
  const base = entry.indexOf("sqlite.exec(BASE_SCHEMA_SQL);");
  const indexes = entry.indexOf("sqlite.exec(INDEX_SCHEMA_SQL);");
  assert.ok(base >= 0 && indexes > base, "BASE_SCHEMA_SQL must run before INDEX_SCHEMA_SQL");
  assert.equal((entry.match(/sqlite\.exec\(/g) ?? []).length, 2, "initDb holds no inline SQL: the schema text lives in schema-sql.ts");
});

test("the base schema text is executable on its own and creates the core tables", () => {
  const sqlite = new Database(":memory:");
  sqlite.exec(BASE_SCHEMA_SQL);
  const tables = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((row) => row.name);
  assert.ok(tables.length >= 60, `expected at least 60 tables, found ${tables.length}`);
  for (const required of ["schema_migrations", "users", "conversation_sessions", "automation_tasks"]) {
    assert.ok(tables.includes(required), `${required} must be created by the base schema`);
  }
  sqlite.close();
});
