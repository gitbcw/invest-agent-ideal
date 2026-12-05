/**
 * 选股任务的外部 MCP 会话种类（2026-12-04）：只有任务名以「选股」开头的定时运行
 * 才走 scheduled-screen（带量化筛选工具）；其他任务、跨 scope、缺参数一律回落 scheduled-read。
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const root = mkdtempSync(path.join(os.tmpdir(), "invest-agent-screen-scheme-"));
process.env.NODE_ENV = "test";
process.env.DB_PATH = path.join(root, "automation.db");
process.env.WORKSPACE_ROOT = path.join(root, "workspaces");
process.env.RUNTIME_DATA_ROOT = path.join(root, "runtime");
mkdirSync(path.join(root, "workspaces"), { recursive: true });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const fixture = (async () => {
  const db = await import("../src/db/index.js");
  db.initDb();
  const automation = await import("../src/services/automation-tasks.js");
  const scheme = await import("../src/services/screen-scheme.js");
  return { automation, scheme };
})();

const scope = { userId: "screen-user", projectId: "invest-agent", instanceId: "screen-instance" };
const schedule = { frequency: "trading_days" as const, time: "15:30", timezone: "Asia/Shanghai" };

test("选股任务走 scheduled-screen，普通任务与跨 scope 回落 scheduled-read", async () => {
  const { automation, scheme } = await fixture;
  await automation.createAutomationTask({ ...scope, taskId: "screen-task", name: "选股 · 主策略", instruction: "筛选候选", schedule, output: { mode: "create", format: "xlsx", fileName: "选股结果.xlsx" }, delivery: { mode: "none" } });
  await automation.createAutomationTask({ ...scope, taskId: "plain-task", name: "每日摘要", instruction: "整理摘要", schedule, output: { mode: "none" }, delivery: { mode: "none" } });
  const kind = scheme.scheduledExternalSessionKindForTask;
  assert.equal(kind({ taskId: "screen-task", userId: scope.userId, instanceId: scope.instanceId }), "scheduled-screen");
  assert.equal(kind({ taskId: "plain-task", userId: scope.userId, instanceId: scope.instanceId }), "scheduled-read");
  assert.equal(kind({ taskId: "screen-task", userId: "other-user", instanceId: scope.instanceId }), "scheduled-read", "cross-user lookup must not widen tools");
  assert.equal(kind({ taskId: "missing", userId: scope.userId, instanceId: scope.instanceId }), "scheduled-read");
  assert.equal(kind({}), "scheduled-read");
  assert.equal(scheme.isScreenTaskName(" 选股 · x"), true);
  assert.equal(scheme.isScreenTaskName("复盘选股结果"), false);
});

test("选股参数首行解析与 instruments 转换", async () => {
  const { scheme } = await fixture;
  assert.deepEqual(scheme.readScreenSchemeHint("普通指令"), null);
  assert.deepEqual(scheme.readScreenSchemeHint(`${scheme.SCREEN_PARAMS_MARKER}{"v":1,"scope":"holding","strategyId":"m_1"}\n正文`), { scope: "holding", strategyId: "m_1" });
  assert.deepEqual(scheme.readScreenSchemeHint(`${scheme.SCREEN_PARAMS_MARKER}{bad json`), null);
  assert.equal(scheme.toQuantInstrument("600519"), "SH600519");
  assert.equal(scheme.toQuantInstrument("688981"), "SH688981");
  assert.equal(scheme.toQuantInstrument("000001"), "SZ000001");
  assert.equal(scheme.toQuantInstrument("300750"), "SZ300750");
  assert.equal(scheme.toQuantInstrument("430047"), "BJ430047");
  assert.equal(scheme.toQuantInstrument("920002"), "BJ920002");
  assert.equal(scheme.toQuantInstrument("abc"), null);
  assert.equal(scheme.toQuantInstrument("sh600519"), "SH600519");
});

test("选股范围事实：空清单禁止补位，非空清单给出 instruments", async () => {
  const { scheme } = await fixture;
  const empty = scheme.buildScreenUniverseFact("自选股", []);
  assert.match(empty, /自选股为空/);
  assert.match(empty, /不要自行挑选/);
  const fact = scheme.buildScreenUniverseFact("持仓", [{ code: "600519", name: "贵州茅台" }, { code: "000001", name: "平安银行" }, { code: "600519", name: "贵州茅台" }]);
  assert.match(fact, /共 3 只/);
  assert.deepEqual(JSON.parse(fact.split("\n")[1].split("：").slice(1).join("：")), ["SH600519", "SZ000001"]);
});

test("选股任务事实注入：非选股指令返回 null，缺参数标记不注入", async () => {
  const { scheme } = await fixture;
  assert.equal(await scheme.buildScreenSchemeFacts({ scope, instruction: "筛选候选" }), null);
  const fact = await scheme.buildScreenSchemeFacts({ scope, instruction: `${scheme.SCREEN_PARAMS_MARKER}{"v":1,"scope":"custom","scopeText":"沪深300"}\n正文` });
  assert.equal(fact, null);
  const missing = await scheme.buildScreenSchemeFacts({ scope, instruction: `${scheme.SCREEN_PARAMS_MARKER}{"v":1,"scope":"watchlist","strategyId":"m_missing"}\n正文` });
  assert.match(missing ?? "", /选股范围事实/);
  assert.match(missing ?? "", /已不存在或不可用/);
});
