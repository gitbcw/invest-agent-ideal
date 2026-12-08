import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { getTableConfig, type SQLiteTable } from "drizzle-orm/sqlite-core";

import * as schema from "../src/db/schema.js";

process.env.WORKSPACE_ROOT = mkdtempSync(path.join(os.tmpdir(), "invest-agent-schema-parity-"));

test("Drizzle schema and runtime DDL declare the same columns", async () => {
  const { initDb, sqlite } = await import("../src/db/index.js");
  initDb();
  const mismatches: string[] = [];
  for (const [exportName, value] of Object.entries(schema)) {
    if (!isTable(value)) continue;
    const table = getTableConfig(value);
    const declared = table.columns.map((column) => column.name).sort();
    const actual = (sqlite.prepare(`PRAGMA table_info(${table.name})`).all() as Array<{ name: string }>).map((row) => row.name).sort();
    const onlyInDrizzle = declared.filter((name) => !actual.includes(name));
    const onlyInDdl = actual.filter((name) => !declared.includes(name));
    if (onlyInDrizzle.length > 0 || onlyInDdl.length > 0) {
      mismatches.push(`${table.name} (schema export ${exportName}): only in Drizzle [${onlyInDrizzle.join(", ")}], only in DDL [${onlyInDdl.join(", ")}]`);
    }
  }
  assert.ok(mismatches.length === 0, `表结构两份真身不一致，改表时必须同时改 src/db/schema.ts 与 src/db/index.ts：\n${mismatches.join("\n")}`);
});

test.after(() => {
  rmSync(process.env.WORKSPACE_ROOT!, { recursive: true, force: true });
});

function isTable(value: unknown): value is SQLiteTable {
  return typeof value === "object" && value !== null && Symbol.for("drizzle:Name") in value && getTableConfig(value as SQLiteTable).columns.length > 0;
}
