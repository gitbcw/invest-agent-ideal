#!/usr/bin/env node
/**
 * 把行业复盘工作簿（按月 xlsx）导入为「行业复盘」复盘方法的结果（T-837）。
 * 只读工作簿、只写复盘方法与结果两类表；不改任务、不动用户文件、不启用定时运行。
 * 同一个周期重复导入时整体替换；契约未变时不追加版本。可重复执行。
 *
 * 用法（数据库位置由 DB_PATH 等环境变量决定，与运行时一致）：
 *   DB_PATH=... WORKSPACE_ROOT=... RUNTIME_DATA_ROOT=... WORKSPACE_BACKEND=mastra \
 *   node --import tsx scripts/review-import-industry.mjs --db=<runtime.db 绝对路径> --user=mg --instance=invest-agent-mg \
 *     --file=<xlsx> [--file=<xlsx> ...] [--dry-run] [--json=<输出路径>]
 *
 * --json 把解析出的契约与全部周期的结果另存一份 JSON（给 Portal 的 mock 与演示用），
 * 不含数据库写入之外的信息。
 */
import { realpathSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import ExcelJS from "exceljs";
import fs from "node:fs";

process.env.WORKSPACE_BACKEND ??= "mastra";

const args = process.argv.slice(2);
const arg = (name) => args.find((item) => item.startsWith(`--${name}=`))?.slice(name.length + 3);
const files = args.filter((item) => item.startsWith("--file=")).map((item) => item.slice(7));
const dryRun = args.includes("--dry-run");
const userId = arg("user");
const instanceId = arg("instance");
if (!userId || !instanceId || files.length === 0) {
  console.error("用法: --user=<userId> --instance=<instanceId> --file=<xlsx> [--file=...] [--dry-run] [--json=<path>]");
  process.exit(2);
}
const scope = { userId, projectId: arg("project") ?? "invest-agent", instanceId };

const { initDb, sqlite } = await import("../src/db/index.js");
initDb();
// 写入目标必须与调用者指定的库一致：这个脚本会写库，不能靠 .env 的默认值决定写到哪里。
const expectedDb = arg("db");
if (!expectedDb || fs.realpathSync(expectedDb) !== fs.realpathSync(sqlite.name)) {
  console.error(`拒绝写入：--db=${expectedDb ?? "(未指定)"} 与实际打开的数据库 ${sqlite.name} 不一致。`);
  process.exit(2);
}
const { normalizeReviewContract } = await import("../src/services/review-contract.js");
const { freezeReviewMethod, saveReviewResult, listReviewMethods } = await import("../src/services/review-methods.js");
const { MG_INDUSTRY_REVIEW_CONTRACT, parseIndustryReviewSheet } = await import("../src/services/review-import.js");

const contract = normalizeReviewContract(MG_INDUSTRY_REVIEW_CONTRACT);

// 1. 解析全部工作簿
const periods = new Map();
const notes = [];
for (const file of files) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(file);
  for (const sheet of workbook.worksheets) {
    const parsed = parseIndustryReviewSheet(sheet, sheet.name);
    for (const period of parsed) {
      if (periods.has(period.periodKey)) {
        // 同一交易日出现在多份工作簿里（补录件）：后导入的整期替换先导入的，与读模型的去重方向一致。
        notes.push(`${period.periodKey} 在多份文件里出现，取「${file}」`);
      }
      periods.set(period.periodKey, period);
    }
    for (const period of parsed) for (const note of period.notes) notes.push(`${file.split("/").pop()}: ${period.periodKey} ${note}`);
  }
}

const sorted = [...periods.values()].sort((a, b) => a.periodKey.localeCompare(b.periodKey));
const summary = {
  files: files.length, periods: sorted.length, from: sorted[0]?.periodKey ?? null, to: sorted.at(-1)?.periodKey ?? null,
  rows: sorted.reduce((sum, period) => sum + (period.items[0]?.rows.length ?? 0), 0),
  companies: sorted.reduce((sum, period) => sum + (period.items[1]?.rows.length ?? 0), 0),
  risks: sorted.reduce((sum, period) => sum + (period.items[3]?.entries.length ?? 0), 0),
  notes: notes.length,
};
console.log(JSON.stringify(summary, null, 2));
for (const note of notes.slice(0, 40)) console.log(`  · ${note}`);
if (notes.length > 40) console.log(`  · …另有 ${notes.length - 40} 条`);

if (arg("json")) {
  await writeFile(arg("json"), `${JSON.stringify({ contract, periods: sorted.map((period) => ({ periodKey: period.periodKey, items: period.items })) }, null, 0)}\n`);
  console.log(`已写出 JSON: ${arg("json")}`);
}

if (dryRun) {
  console.log("[dry-run] 未写入数据库");
  process.exit(0);
}

// 2. 方法与契约版本（契约未变则不追加版本；同名方法已存在时沿用它）
const existing = listReviewMethods(scope).find((method) => method.name === contract.name);
const sameContract = existing && sqlite.prepare(`
  SELECT v.contract_json AS contractJson FROM review_methods m JOIN review_method_versions v ON v.version_id = m.current_version_id
  WHERE m.method_id = ?`).get(existing.methodId)?.contractJson === JSON.stringify(contract);
if (existing && !sameContract) {
  console.error(`已存在同名方法 ${existing.methodId} 但契约不同：为避免改写用户的方法，导入停止。`);
  process.exit(1);
}
const methodId = existing?.methodId ?? (await freezeReviewMethod(scope, {
  contract, provenance: { source: "workbook-import", model: null },
})).methodId;
console.log(`${existing ? "沿用" : "新建"}复盘方法 ${methodId}（定时运行保持暂停）`);

// 3. 逐期写入
let replaced = 0;
for (const period of sorted) {
  const already = sqlite.prepare("SELECT 1 FROM review_results WHERE method_id = ? AND period_key = ?").get(methodId, period.periodKey);
  saveReviewResult(scope, {
    methodId, periodKey: period.periodKey, items: period.items,
    model: null, status: "succeeded", note: "由行业复盘工作簿导入；验证条件未经回判。",
  });
  if (already) replaced += 1;
}
console.log(`已写入 ${sorted.length} 个周期（其中替换 ${replaced} 个）`);
