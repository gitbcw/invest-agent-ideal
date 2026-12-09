/**
 * 选股任务的外部 MCP 会话种类（2026-12-04）：只有任务名以「选股」开头的定时运行
 * 才走 scheduled-screen（带量化筛选工具）；其他任务、跨 scope、缺参数一律回落 scheduled-read。
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
  return { db, automation, scheme };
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
  const universeLine = fact.split("\n")[1]; assert.ok(universeLine, "the universe fact must list instruments on its second line");
  assert.deepEqual(JSON.parse(universeLine.split("：").slice(1).join("：")), ["SH600519", "SZ000001"]);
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

test("选股策略事实：方案指定的策略优先，未指定时回落主策略，都没有则不注入", async () => {
  const { db, scheme } = await fixture;
  const suffix = `${process.pid}-${Date.now()}`;
  const userScope = { userId: `screen-strategy-user-${suffix}`, projectId: "invest-agent", instanceId: `screen-strategy-instance-${suffix}` };
  const at = "2026-12-04T08:00:00.000Z";
  const insertMethod = db.sqlite.prepare(
    "INSERT INTO agent_space_methods (method_id, user_id, project_id, instance_id, name, status, kind, current_version_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'active', 'strategy', NULL, ?, ?)",
  );
  insertMethod.run(`m_named_${suffix}`, userScope.userId, userScope.projectId, userScope.instanceId, "方案指定策略", at, at);
  insertMethod.run(`m_primary_${suffix}`, userScope.userId, userScope.projectId, userScope.instanceId, "主策略", at, at);
  const instruction = (strategyId?: string) => `${scheme.SCREEN_PARAMS_MARKER}${JSON.stringify({ v: 1, scope: "custom", scopeText: "沪深300", ...(strategyId ? { strategyId } : {}) })}\n正文`;

  const named = await scheme.buildScreenSchemeFacts({ scope: userScope, instruction: instruction(`m_named_${suffix}`) });
  assert.match(named ?? "", /选股策略事实/);
  assert.match(named ?? "", /「方案指定策略」还没有可用的版本/);

  // 未指定策略且没有主策略绑定时，没有策略可注入。
  assert.equal(await scheme.buildScreenSchemeFacts({ scope: userScope, instruction: instruction() }), null);

  db.sqlite.prepare(
    "INSERT INTO agent_space_agents (agent_id, user_id, project_id, instance_id, name, status, created_at, updated_at) VALUES (?, ?, ?, ?, '助理', 'active', ?, ?)",
  ).run(`agent_${suffix}`, userScope.userId, userScope.projectId, userScope.instanceId, at, at);
  db.sqlite.prepare(
    "INSERT INTO agent_space_agent_method_bindings (binding_id, agent_id, user_id, project_id, instance_id, method_id, version_policy, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'latest', 'active', ?, ?)",
  ).run(`binding_${suffix}`, `agent_${suffix}`, userScope.userId, userScope.projectId, userScope.instanceId, `m_primary_${suffix}`, at, at);

  const viaPrimary = await scheme.buildScreenSchemeFacts({ scope: userScope, instruction: instruction() });
  assert.match(viaPrimary ?? "", /「主策略」还没有可用的版本/);

  // 方案指定了策略时不看主策略。
  assert.doesNotMatch(named ?? "", /「主策略」/);
});

test("服务端与 Portal 对选股任务名前缀、参数标记使用同一份字面量", async () => {
  const { scheme } = await fixture;
  // Portal 模块带路径别名，测试进程无法直接加载，这里只比对两边的字面量声明。
  const literal = (source: string, name: string): string => {
    const value = new RegExp(`export const ${name} = "([^"]+)";`).exec(source)?.[1];
    assert.ok(value, `${name} must be declared as a string literal`);
    return value;
  };
  const portal = readFileSync("apps/portal/src/lib/screen-scheme.ts", "utf8");
  assert.equal(literal(portal, "SCREEN_TASK_NAME_PREFIX"), scheme.SCREEN_TASK_NAME_PREFIX);
  assert.equal(literal(portal, "SCREEN_PARAMS_MARKER"), scheme.SCREEN_PARAMS_MARKER);
});
