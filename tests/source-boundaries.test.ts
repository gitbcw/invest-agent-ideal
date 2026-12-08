import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SRC_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? listSourceFiles(full) : /\.tsx?$/.test(name) ? [full] : [];
  });
}

const sourceFiles = listSourceFiles(SRC_ROOT).map((file) => ({
  file: path.relative(path.join(SRC_ROOT, ".."), file).split(path.sep).join("/"),
  text: readFileSync(file, "utf8"),
}));

function violatingFiles(pattern: RegExp): string[] {
  return sourceFiles.filter(({ text }) => pattern.test(text)).map(({ file }) => file);
}

test("attention_items 只由 attention-items 服务与 db 迁移写入", () => {
  const writers = violatingFiles(/\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM)\s+attention_items\b|\b(?:insert|update|delete)\(attentionItems\b/i);
  assert.deepEqual(
    // db 迁移分散在 src/db 下的各模块里（建表在 migrations/attention.ts）
    writers.filter((file) => file !== "src/services/attention-items.ts" && !file.startsWith("src/db/")).sort(),
    [],
    "新增写入点时同步更新 services/attention-items.ts 的归属与 src/db/schema.ts 的说明",
  );
});

test("按天统计一律用北京日表达式，不用 substr(created_at,1,10)", () => {
  assert.deepEqual(violatingFiles(/substr\(\s*created_at\s*,\s*1\s*,\s*10\s*\)/i), []);
});
