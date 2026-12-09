/**
 * 复盘方法与结果（T-837）：契约校验、按契约校验结果、落库与读取、工作簿导入解析。
 * 这些是服务层的确定性边界——契约与结果不合法就不能进库，页面不补位。
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import ExcelJS from "exceljs";

const root = mkdtempSync(path.join(os.tmpdir(), "invest-agent-review-method-"));
process.env.NODE_ENV = "test";
process.env.DB_PATH = path.join(root, "review.db");
process.env.WORKSPACE_ROOT = path.join(root, "workspaces");
process.env.RUNTIME_DATA_ROOT = path.join(root, "runtime");
mkdirSync(path.join(root, "workspaces"), { recursive: true });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const fixture = (async () => {
  const db = await import("../src/db/index.js");
  db.initDb();
  const contract = await import("../src/services/review-contract.js");
  const methods = await import("../src/services/review-methods.js");
  const importer = await import("../src/services/review-import.js");
  return { contract, methods, importer };
})();

const scope = { userId: "review-user", projectId: "invest-agent", instanceId: "review-instance" };

function draftContract(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    name: "行业复盘",
    scope: "每个交易日收盘后取涨幅前 10 个行业",
    schedule: { frequency: "trading_days", time: "19:30" },
    items: [
      {
        itemId: "industries", question: "当日上榜行业", shape: "table",
        table: {
          entityKey: ["industry"], dateKey: "date", parent: null,
          columns: [
            { key: "industry", label: "行业", type: "text" }, { key: "date", label: "日期", type: "text" },
            { key: "change", label: "当日涨跌幅", type: "number", unit: "%" },
            { key: "judgment", label: "趋势判断", type: "text" },
          ],
        },
      },
      {
        itemId: "risks", question: "验证条件与风险", shape: "entries",
        entries: { fields: ["行业", "条件"], statuses: ["待验证", "已验证", "证伪"], hit: "已验证", miss: "证伪", verify: { when: "之后的交易日", by: "对照行情" } },
      },
      { itemId: "summary", question: "当日主线", shape: "text", conclusion: true },
    ],
    unknowns: [],
  };
}

function draftResult(): Record<string, unknown> {
  return {
    items: [
      { itemId: "industries", rows: [
        { industry: "传媒", date: "2026-11-02", change: 7.77, judgment: "放量急涨" },
        { industry: "计算机", date: "2026-11-02", change: "4.96" },
      ] },
      { itemId: "risks", entries: [{ id: "2026-11-02|传媒", fields: { 行业: "传媒", 条件: "次日涨停维持" }, status: "待验证", date: "2026-11-02" }] },
      { itemId: "summary", text: "传媒主线，继续观察。" },
    ],
  };
}

/** 按下标取草稿（契约或结果）里的一个复盘项；取不到说明夹具写错了，直接失败。 */
function draftItem(draft: Record<string, unknown>, index: number): Record<string, unknown> {
  const item = (draft.items as Array<Record<string, unknown>>)[index];
  assert.ok(item, `草稿里没有第 ${index + 1} 个复盘项`);
  return item;
}

test("契约校验：合法契约归一化；缺结论项、状态缺验证规则、引用不存在的复盘项都被拒", async () => {
  const { contract } = await fixture;
  const normalized = contract.normalizeReviewContract(draftContract());
  assert.equal(normalized.items.length, 3);
  const conclusionItem = normalized.items[2]; assert.ok(conclusionItem);
  assert.equal(conclusionItem.conclusion, true);
  const tableItem = normalized.items[0]; assert.ok(tableItem);
  assert.equal(tableItem.display.component, "table", "展示组件默认按形态选");

  const noConclusion = draftContract();
  draftItem(noConclusion, 2).conclusion = false;
  assert.throws(() => contract.normalizeReviewContract(noConclusion), /有且只有一个复盘项可以标记为结论项/);

  const twoConclusions = draftContract();
  draftItem(twoConclusions, 0).conclusion = true;
  assert.throws(() => contract.normalizeReviewContract(twoConclusions), /结论项必须是 text 形态|有且只有一个/);

  const noVerify = draftContract();
  (draftItem(noVerify, 1).entries as Record<string, unknown>).verify = null;
  assert.throws(() => contract.normalizeReviewContract(noVerify), /声明了状态，就要写明 entries\.verify/);

  const badHit = draftContract();
  const entries = draftItem(badHit, 1).entries as Record<string, unknown>;
  entries.hit = "不存在";
  assert.throws(() => contract.normalizeReviewContract(badHit), /必须是 statuses 里两个不同的状态/);

  const dangling = draftContract();
  (draftItem(dangling, 0).table as Record<string, unknown>).parent = "nobody";
  assert.throws(() => contract.normalizeReviewContract(dangling), /引用的「nobody」不存在/);

  const badKey = draftContract();
  (draftItem(badKey, 0).table as { columns: Array<Record<string, unknown>> }).columns.push({ key: "涨跌幅", label: "X", type: "number" });
  assert.throws(() => contract.normalizeReviewContract(badKey), /只能用小写字母、数字、下划线/);
});

test("结果校验：缺项、状态不在契约里、同一实体重复都被拒；数字字符串可解析、取不到的留空", async () => {
  const { contract } = await fixture;
  const normalizedContract = contract.normalizeReviewContract(draftContract());
  const items = contract.normalizeReviewResult(normalizedContract, draftResult());
  const industries = items.find((item) => item.itemId === "industries"); assert.ok(industries, "结果里应有 industries 项");
  const computer = industries.rows[1]; assert.ok(computer);
  assert.equal(computer.values.change, 4.96);
  assert.equal(computer.values.judgment, undefined);

  const missing = draftResult();
  (missing.items as unknown[]).pop();
  assert.throws(() => contract.normalizeReviewResult(normalizedContract, missing), /结果缺少契约里的「summary」/);

  const badStatus = draftResult();
  const badStatusEntries = draftItem(badStatus, 1).entries as Array<Record<string, unknown>>;
  const badStatusEntry = badStatusEntries[0]; assert.ok(badStatusEntry);
  badStatusEntry.status = "通过";
  assert.throws(() => contract.normalizeReviewResult(normalizedContract, badStatus), /状态「通过」不在契约里/);

  const duplicated = draftResult();
  const rows = draftItem(duplicated, 0).rows as Array<Record<string, unknown>>;
  rows.push({ ...rows[0] });
  assert.throws(() => contract.normalizeReviewResult(normalizedContract, duplicated), /同一个实体和日期/);

  const unparseable = draftResult();
  const unparseableRows = draftItem(unparseable, 0).rows as Array<Record<string, unknown>>;
  const unparseableRow = unparseableRows[0]; assert.ok(unparseableRow);
  unparseableRow.change = "数据缺失";
  const unparseableItem = contract.normalizeReviewResult(normalizedContract, unparseable)[0]; assert.ok(unparseableItem);
  const unparseableResultRow = unparseableItem.rows[0]; assert.ok(unparseableResultRow);
  assert.equal(unparseableResultRow.values.change, null);
});

test("落库与读取：冻结方法、保存两期、走势累积、未决条目回读、同周期替换", async () => {
  const { contract, methods } = await fixture;
  const frozen = await methods.freezeReviewMethod(scope, { contract: draftContract(), provenance: { source: "test" } });
  assert.equal(frozen.created, true);
  assert.equal(frozen.version, 1);
  assert.match(frozen.taskId, /^at_/);
  assert.ok(methods.reviewMethodForTask(scope, frozen.taskId), "任务绑定到方法");

  assert.equal(methods.getReviewResult(scope, frozen.methodId), null);

  methods.saveReviewResult(scope, { methodId: frozen.methodId, periodKey: "2026-11-02", items: draftResult().items, runId: "run-1" });
  assert.equal(methods.hasReviewResultForRun(scope, "run-1"), true);
  assert.equal(methods.hasReviewResultForRun(scope, "run-x"), false);

  const second = draftResult();
  (draftItem(second, 0).rows as unknown[]) = [{ industry: "传媒", date: "2026-11-03", change: "2.1" }];
  (draftItem(second, 1).entries as Array<Record<string, unknown>>)[0] = { id: "2026-11-02|传媒", fields: { 行业: "传媒", 条件: "次日涨停维持" }, status: "已验证", date: "2026-11-03", verifiedAt: "2026-11-03" };
  methods.saveReviewResult(scope, { methodId: frozen.methodId, periodKey: "2026-11-03", items: second.items, runId: "run-2" });

  const latest = methods.getReviewResult(scope, frozen.methodId);
  assert.equal(latest?.periodKey, "2026-11-03");
  assert.equal(latest?.actionState, "继续观察");
  assert.deepEqual(latest?.periods, ["2026-11-03", "2026-11-02"]);
  const hitSummary = latest?.statusSummary[0]; assert.ok(hitSummary);
  assert.equal(hitSummary.hit, 1);

  const series = methods.getReviewSeries(scope, frozen.methodId, "industries", "change");
  assert.deepEqual(series?.dates, ["2026-11-02", "2026-11-03"]);
  const media = series?.series.find((item) => item.entity === "传媒");
  assert.deepEqual(media?.points.map((point) => point.value), [7.77, 2.1]);
  const it = series?.series.find((item) => item.entity === "计算机");
  assert.deepEqual(it?.points.map((point) => point.value), [4.96, null], "没有的日期留空，不补位");
  assert.equal(methods.getReviewSeries(scope, frozen.methodId, "industries", "judgment"), null, "文本列没有走势");

  assert.equal(methods.listPendingReviewEntries(scope, frozen.methodId).length, 0, "已回判的条目不再未决");
  methods.saveReviewResult(scope, { methodId: frozen.methodId, periodKey: "2026-11-04", items: draftResult().items, runId: "run-3" });
  const pending = methods.listPendingReviewEntries(scope, frozen.methodId);
  assert.equal(pending.length, 1);
  const pendingPeriod = pending[0]; assert.ok(pendingPeriod);
  const pendingEntry = pendingPeriod.entries[0]; assert.ok(pendingEntry);
  assert.equal(pendingEntry.id, "2026-11-02|传媒");
  assert.match(methods.buildReviewRunFacts(scope, frozen.methodId) ?? "", /id="2026-11-02\|传媒"/, "未决条目注入给模型回判");

  // 运行产出：模型没给 status 的条目不留成「未跟踪」——旧的沿用上一期的判定，新的记初始状态、date 记本期
  const unsettled = draftResult();
  const unsettledEntries = draftItem(unsettled, 1).entries as Array<Record<string, unknown>>;
  unsettledEntries.push({ id: "2026-11-05|计算机", fields: { 行业: "计算机", 条件: "主力净流入转正" } });
  unsettledEntries.forEach((entry) => { entry.status = null; entry.date = null; });
  methods.saveReviewResult(scope, { methodId: frozen.methodId, periodKey: "2026-11-05", items: unsettled.items, runId: "run-3b", source: "run" });
  const settled = methods.getReviewResult(scope, frozen.methodId, "2026-11-05"); assert.ok(settled);
  const settledSummary = settled.statusSummary[0]; assert.ok(settledSummary);
  assert.equal(settledSummary.byStatus.find((entry) => entry.status === null), undefined, "没有未跟踪的条目");
  const settledEntries = settled.items[1]; assert.ok(settledEntries);
  const carried = settledEntries.entries.find((entry) => entry.id === "2026-11-02|传媒"); assert.ok(carried);
  assert.equal(carried.status, "待验证", "沿用上一期的状态，不变成未跟踪");
  assert.equal(carried.date, "2026-11-02");
  const fresh = settledEntries.entries.find((entry) => entry.id === "2026-11-05|计算机"); assert.ok(fresh);
  assert.equal(fresh.status, "待验证");
  assert.equal(fresh.date, "2026-11-05");
  // 历史导入没有 source: "run"：没判定过就是未跟踪，不替它判定
  methods.saveReviewResult(scope, { methodId: frozen.methodId, periodKey: "2026-11-06", items: unsettled.items, runId: "run-5" });
  const imported = methods.getReviewResult(scope, frozen.methodId, "2026-11-06"); assert.ok(imported);
  const importedEntries = imported.items[1]; assert.ok(importedEntries);
  const importedEntry = importedEntries.entries[0]; assert.ok(importedEntry);
  assert.equal(importedEntry.status, null);

  // 同周期替换：旧结果整体不残留
  methods.saveReviewResult(scope, { methodId: frozen.methodId, periodKey: "2026-11-04", items: second.items, runId: "run-4" });
  const replaced = methods.getReviewResult(scope, frozen.methodId, "2026-11-04"); assert.ok(replaced);
  const replacedIndustries = replaced.items[0]; assert.ok(replacedIndustries);
  assert.equal(replacedIndustries.rows.length, 1);

  // 跨 scope 不可见
  assert.throws(() => methods.getReviewResult({ ...scope, userId: "someone-else" }, frozen.methodId), /不存在/);

  // 修改方法：新版本，历史结果仍在
  const revised = draftContract();
  revised.name = "行业复盘（改）";
  const version2 = await methods.freezeReviewMethod(scope, { methodId: frozen.methodId, contract: revised, provenance: { source: "test" } });
  assert.equal(version2.version, 2);
  assert.equal(version2.taskId, frozen.taskId, "任务沿用");
  assert.equal(methods.getReviewResult(scope, frozen.methodId)?.name, "行业复盘（改）");
  assert.equal(methods.listReviewMethods(scope).length, 1);
  void contract;
});

test("结果的周期键以被复盘的日期为准，不取运行日期；结果里没有日期时才退回运行日期", async () => {
  const { contract, methods } = await fixture;
  const frozen = await methods.freezeReviewMethod(scope, { contract: draftContract(), provenance: { source: "test" } });
  const items = contract.normalizeReviewResult(contract.normalizeReviewContract(draftContract()), draftResult());
  // 样例结果复盘的是 2026-11-02；运行记录不存在，运行日期只会是今天——周期键不跟运行日期走。
  assert.equal(methods.reviewPeriodKeyForResult(scope, frozen.methodId, "no-such-run", items), "2026-11-02");
  assert.equal(methods.reviewPeriodKeyForResult(scope, frozen.methodId, "no-such-run", items.map((item) => ({ ...item, rows: item.rows.map((row) => ({ ...row, date: null })) }))), methods.reviewPeriodKeyForRun(scope, frozen.methodId, "no-such-run"));
});

test("周期键按上海日期计算：周频取周一、月频取 1 日", async () => {
  const { contract } = await fixture;
  // 2026-12-05 23:30 上海时间 = 15:30 UTC
  const at = new Date("2026-12-05T15:30:00Z");
  assert.equal(contract.reviewPeriodKey("trading_days", at), "2026-12-05");
  assert.equal(contract.reviewPeriodKey("weekly", at), "2026-11-30");
  assert.equal(contract.reviewPeriodKey("monthly", at), "2026-12-01");
});

test("工作簿导入：表头在第 1 行或第 2 行都能识别，布局不一致的行只还原日期与行业名称", async () => {
  const { importer, contract } = await fixture;
  assert.deepEqual(Object.keys(contract.normalizeReviewContract(importer.MG_INDUSTRY_REVIEW_CONTRACT)).sort(), ["items", "name", "schedule", "schemaVersion", "scope", "unknowns"]);

  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("行业复盘");
  sheet.addRow(["2026年11月行业复盘表", "标题行"]);
  sheet.addRow(["序号", "复盘日期", "行业代码", "行业名称", "当日涨跌幅(%)", "主力净流入(亿元)", "5日主力净流入(亿元)", "成交额(亿元)", "涨跌家数", "涨停公司", "资金流入较强公司", "公司主力净流入(亿元)", "趋势判断", "主要原因", "验证条件/风险", "来源与时间"]);
  sheet.addRow([1, "2026-11-02", "801760", "传媒", 7.77, 55.19, -4.21, 752.42, "126涨/4跌", "1.华数传媒\n2.天威视讯", "1.捷成股份", "1. 0.31\n2. 0.14", "放量急涨", "AI 算力", "验证：次日维持。失效：退潮。", "腾讯"]);
  sheet.addRow([2, "2026-11-02", "801750", "计算机", "4.96", 21.14, null, 1060.52, "数据缺失", "无涨停 / 不适用", "不适用", "数据缺失", "金融 IT", "软件涨停", "验证：5 日转正。", "腾讯"]);
  // 真实历史数据里的错位行：行业名称落在第 3 列，「行业名称」表头对应的第 4 列是数字
  sheet.addRow([3, "2026-11-03", "银行", 33636128, "未取得", "未取得", null, null, null, null, null, null, "资金接近中性", "缺少明细", "观察", "矩阵"]);
  sheet.addRow([null, null, null, null]);
  const notes = workbook.addWorksheet("说明与来源");
  notes.addRow(["项目", "说明"]);

  const periods = importer.parseIndustryReviewSheet(sheet, sheet.name);
  assert.equal(importer.parseIndustryReviewSheet(notes, notes.name).length, 0, "非复盘表跳过");
  assert.equal(periods.length, 2);

  const first = periods[0]; assert.ok(first);
  assert.equal(first.periodKey, "2026-11-02");
  // 导入产物与 review.result.save 的入参同一形状：过契约校验后才是页面读的形状
  const normalizedItems = contract.normalizeReviewResult(importer.MG_INDUSTRY_REVIEW_CONTRACT, { items: first.items });
  const industries = normalizedItems.find((item) => item.itemId === "industries"); assert.ok(industries);
  assert.equal(industries.rows.length, 2);
  const [media, computer] = industries.rows; assert.ok(media); assert.ok(computer);
  assert.deepEqual(media.values, { change: 7.77, net_inflow: 55.19, net_inflow_5d: -4.21, turnover: 752.42 });
  assert.equal(computer.values.change, 4.96, "数字字符串可解析");
  assert.equal(computer.values.net_inflow_5d, null);
  assert.equal(computer.texts.breadth, "数据缺失", "非数字的说明留在文本列，不进数值");
  const companies = normalizedItems.find((item) => item.itemId === "limit_up_companies"); assert.ok(companies);
  assert.deepEqual(companies.rows.map((row) => [row.entity.company, row.values.net_inflow]), [["华数传媒", 0.31], ["天威视讯", 0.14]]);
  const strongInflow = normalizedItems.find((item) => item.itemId === "strong_inflow_companies"); assert.ok(strongInflow);
  const strongInflowEntry = strongInflow.entries[0]; assert.ok(strongInflowEntry);
  assert.equal(strongInflowEntry.fields.公司, "捷成股份");
  const risks = normalizedItems.find((item) => item.itemId === "risks"); assert.ok(risks);
  assert.equal(risks.entries.length, 2);
  const firstRisk = risks.entries[0]; assert.ok(firstRisk);
  assert.equal(firstRisk.status, null, "导入的条目未经回判，状态留空");

  const second = periods[1]; assert.ok(second);
  const mismatched = contract.normalizeReviewResult(importer.MG_INDUSTRY_REVIEW_CONTRACT, { items: second.items }).find((item) => item.itemId === "industries"); assert.ok(mismatched);
  assert.equal(mismatched.rows.length, 1);
  const mismatchedRow = mismatched.rows[0]; assert.ok(mismatchedRow);
  assert.equal(mismatchedRow.entity.industry, "银行");
  assert.deepEqual(mismatchedRow.values, { change: null, net_inflow: null, net_inflow_5d: null, turnover: null });
  assert.match(mismatchedRow.texts.judgment ?? "", /列顺序与工作簿表头不一致/);
  assert.ok(first.notes.length > 0 || second.notes.some((note) => /列顺序/.test(note)));
});
