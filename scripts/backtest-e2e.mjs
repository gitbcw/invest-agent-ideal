#!/usr/bin/env node
/**
 * 完整策略回测真实链路冒烟（T-826）：
 *
 *   Invest 服务层 → 真实 HTTP MCP → 真实 QSSE（FastAPI + HTTP MCP + worker 子进程）→ 真实 Qlib
 *
 * 全程隔离：临时目录承载合成数据池、QSSE 运行目录与 Invest 的数据库/工作区；全部走回环临时端口；
 * 不触碰任何生产 .env / SQLite / Workspace。核对用的是可手算的合成场景：
 *   A=10、B=20（第 70 天跌到 5）、C=30，按收盘价取前 2 只等权 → 首日现金 503、净值 0.998503，
 *   B 的完整交易周期净亏 -374566.25。
 *
 * 用法：QSSE_REPO=/path/to/qsse-qlib npm run smoke:backtest
 *   可选：QSSE_PYTHON（默认 <QSSE_REPO>/.venv/bin/python）
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import net from "node:net";
import path from "node:path";
import ExcelJS from "exceljs";

const QSSE_REPO = process.env.QSSE_REPO?.trim();
if (!QSSE_REPO) {
  console.error("QSSE_REPO 未设置：需要指向 qsse-qlib 仓库根目录（含 .venv）");
  process.exit(2);
}
const QSSE_PYTHON = process.env.QSSE_PYTHON?.trim() || path.join(QSSE_REPO, ".venv", "bin", "python");

const root = mkdtempSync(path.join(tmpdir(), "invest-agent-backtest-e2e-"));
const poolDir = path.join(root, "pool");
const token = `e2e-${createHash("sha256").update(root).digest("hex").slice(0, 24)}`;
const children = [];
const checks = [];

class PythonProcess {
  constructor(args, env, label) {
    this.label = label;
    this.output = "";
    this.child = spawn(QSSE_PYTHON, args, {
      cwd: QSSE_REPO, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"],
    });
    this.child.stdout.on("data", (chunk) => { this.output += chunk; });
    this.child.stderr.on("data", (chunk) => { this.output += chunk; });
    this.exited = new Promise((resolve) => this.child.once("exit", resolve));
    children.push(this);
  }

  tail() {
    return this.output.slice(-2000);
  }
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function portOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: "127.0.0.1" });
    socket.setTimeout(800);
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("error", () => resolve(false));
    socket.once("timeout", () => { socket.destroy(); resolve(false); });
  });
}

async function waitForPort(port, process_, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (process_.child.exitCode !== null) throw new Error(`${process_.label} 提前退出（${process_.child.exitCode}）：\n${process_.tail()}`);
    if (await portOpen(port)) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`${process_.label} 在 ${timeoutMs}ms 内未监听：\n${process_.tail()}`);
}

function check(name, condition, detail = "") {
  checks.push({ name, ok: Boolean(condition) });
  console.log(`${condition ? "✓" : "✗"} ${name}${detail ? `  ${detail}` : ""}`);
  if (!condition) throw new Error(`检查失败：${name}${detail ? `（${detail}）` : ""}`);
}

/** 构建合成数据池：真实 Qlib bin 格式，由 QSSE 仓库的生成器写出。 */
async function buildPool(days, closes) {
  const script = [
    "import json, sys",
    "from qsse_qlib.data.synth import build_synth_pool",
    "spec = json.loads(sys.argv[1])",
    `info = build_synth_pool(sys.argv[2], start='2024-01-02', days=spec['days'], closes=spec['closes'])`,
    "print('POOL_JSON=' + json.dumps({'start': info['start'], 'end': info['end'], 'stocks': info['stocks']}))",
  ].join("\n");
  const process_ = new PythonProcess(["-c", script, JSON.stringify({ days, closes }), poolDir], {}, "合成数据池");
  const code = await process_.exited;
  const line = process_.output.split("\n").find((item) => item.startsWith("POOL_JSON="));
  if (code !== 0 || !line) throw new Error(`合成数据池构建失败：\n${process_.tail()}`);
  return JSON.parse(line.slice("POOL_JSON=".length));
}

async function main() {
  // ── 1. 合成数据池 ──
  const days = 120;
  const poolInfo = await buildPool(days, {
    SH600000: Array(days).fill(10),
    SH600001: [...Array(70).fill(20), ...Array(days - 70).fill(5)],
    SH600002: Array(days).fill(30),
    SH000300: Array(days).fill(4000),
  });
  console.log(`合成数据池：${poolInfo.stocks.length} 只标的，${poolInfo.start} ~ ${poolInfo.end}`);

  // ── 2. 真实 QSSE：FastAPI（含 worker 子进程）+ HTTP MCP ──
  const apiPort = await freePort();
  const mcpPort = await freePort();
  const engineRoot = path.join(root, "qsse-runs");
  const qsseEnv = {
    QSSE_QLIB_DATA__PROVIDER_URI: poolDir,
    QSSE_QLIB_STRATEGY_BACKTEST__ROOT: engineRoot,
    QSSE_QLIB_STRATEGY_BACKTEST__DATA__VOLUME_UNIT: "share",
    QSSE_QLIB_STRATEGY_BACKTEST__DATA__PRICE_ADJUSTMENT: "none",
    QSSE_QLIB_DATA_SOURCES__REALTIME__BASE_URL: `http://127.0.0.1:${apiPort}`,
  };
  const api = new PythonProcess(["-m", "uvicorn", "qsse_qlib.api.server:app", "--host", "127.0.0.1", "--port", String(apiPort), "--log-level", "warning"], qsseEnv, "QSSE API");
  await waitForPort(apiPort, api);
  const mcp = new PythonProcess(["-m", "qsse_qlib.mcp.http_server"], {
    ...qsseEnv,
    QSSE_QLIB_MCP__HTTP__ENABLED: "true",
    QSSE_QLIB_MCP__HTTP__PORT: String(mcpPort),
    QSSE_QLIB_MCP__HTTP__BEARER_TOKEN: token,
  }, "QSSE MCP");
  await waitForPort(mcpPort, mcp);
  console.log(`QSSE 已启动：api=127.0.0.1:${apiPort}  mcp=127.0.0.1:${mcpPort}`);

  // ── 3. Invest：隔离的临时库 + 真实回测客户端（env 必须先于服务模块导入设好） ──
  Object.assign(process.env, {
    NODE_ENV: "test",
    WORKSPACE_BACKEND: "mastra",
    DB_PATH: path.join(root, "invest.db"),
    WORKSPACE_ROOT: path.join(root, "workspaces"),
    RUNTIME_DATA_ROOT: path.join(root, "runtime"),
    MASTRA_PROJECTS_ROOT: path.join(root, "projects"),
    INVEST_AGENT_SANDBOX_SECRET_FILE: path.join(root, ".sandbox-secret"),
    INVEST_AGENT_MCP_QSSE_ENABLED: "true",
    QSSE_MCP_URL: `http://127.0.0.1:${mcpPort}/mcp`,
    QSSE_MCP_TOKEN: token,
  });
  mkdirSync(process.env.WORKSPACE_ROOT, { recursive: true });
  const db = await import("../src/db/index.ts");
  db.initDb();
  const tools = await import("../src/mcp/service-tools-core.ts");
  const { registerTestProject } = await import("../tests/helpers/mastra-project.ts");
  const agents = await import("../src/services/agent-space/agents.ts");
  const { assembleAndRecordRunBasis } = await import("../src/services/agent-space/assembly.ts");

  const scope = { userId: "e2e-user", projectId: "invest-agent", instanceId: "e2e-instance", conversationId: "e2e-conversation" };
  await registerTestProject(scope);
  const now = new Date().toISOString();
  db.sqlite.prepare(`
    INSERT INTO conversation_sessions (conversation_id, user_id, project_id, instance_id, assistant_id, channel, title, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'web', '回测', ?, ?)
  `).run(scope.conversationId, scope.userId, scope.projectId, scope.instanceId, scope.instanceId, now, now);
  const agent = agents.createAgent({ scope, name: "助手", actor: "user:e2e", idempotencyKey: "agent:e2e" });
  agents.setAgentStatus(scope, agent.agent_id, "active", "user:e2e");
  const basisKey = `conversation:${scope.conversationId}:message:m1`;
  assembleAndRecordRunBasis({ scope, agentId: agent.agent_id, entryKind: "conversation", basisKey, conversationId: scope.conversationId, actor: "e2e" });
  const context = { ...scope, traceId: "trace-e2e", actualModel: "e2e-model", modelSource: "user-selection", runBasisKey: basisKey };
  const call = (name, input) => tools.callServiceTool(name, input, context);
  const protocolCount = () => db.sqlite.prepare("SELECT COUNT(*) AS n FROM backtest_protocols WHERE user_id=?").get(scope.userId).n;
  let confirmSeq = 0;

  /** 服务端已登记确认草案（confirmationId）；这里只种入一条用户的确认消息，模拟用户在对话里确认。 */
  async function confirmDraft(toolResult) {
    if (!toolResult?.confirmationId) throw new Error(`没有返回 confirmationId：${JSON.stringify(toolResult)}`);
    confirmSeq += 1;
    db.sqlite.prepare(`
      INSERT INTO conversation_messages (message_id, conversation_id, user_id, project_id, instance_id, assistant_id, channel, role, content, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'web', 'user', '确认', ?)
    `).run(`e2e-msg-${confirmSeq}`, scope.conversationId, scope.userId, scope.projectId, scope.instanceId, scope.instanceId,
      new Date(Date.now() + 1_000).toISOString());
    return toolResult.confirmationId;
  }

  async function waitTerminal(runId) {
    for (let attempt = 0; attempt < 800; attempt += 1) {
      const { run } = await call("backtest.run.get", { runId });
      if (["succeeded", "degraded", "blocked", "failed", "interrupted"].includes(run.status)) return run;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error(`运行 ${runId} 未在限定时间内结束`);
  }

  // ── 4. 策略 → 执行协议：首次确认后冻结，同版本之后直接复用 ──
  const { strategy } = await call("strategy.create", { name: "收盘价前二", text: "每个交易日按收盘价选最高的两只等权持有" });
  const protocolDraft = {
    definition: { market: "all" },
    selection: { mode: "top_n", top_n: 2, order: "desc", expression: "$close" },
    // 明确不约束涨跌停/成交量：本次运行不产生任何降级项，用来核对“数据合同完整通过”的路径
    execution: { limit_threshold: null, volume_limit: null },
  };
  const prepared = await call("backtest.prepare", { strategyId: strategy.strategyId, protocol: protocolDraft });
  check("首次回测需要确认执行语义", prepared.status === "requires_confirmation", prepared.status);
  check("确认草案由服务端登记，模型只拿 confirmationId", Boolean(prepared.confirmationId) && !("confirmation" in prepared));
  const draftsBeforeInvalid = db.sqlite.prepare("SELECT COUNT(*) AS n FROM pending_sandbox_confirmations WHERE user_id=? AND operation='backtest.protocol.freeze'").get(scope.userId).n;
  let invalidRejected = false;
  let invalidError = "";
  try {
    await call("backtest.prepare", {
      strategyId: strategy.strategyId,
      protocol: {
        definition: { market: "all" },
        selection: {
          mode: "top_n", top_n: 2, order: "desc", expression: "Div($close, Ref($close, 20))",
          filter: "And(Foo($close,20), Less($volume, Mean($volume,5)))",
        },
      },
    });
  } catch (error) {
    invalidError = String(error);
    invalidRejected = invalidError.includes("INVALID_EXPRESSION");
  }
  const draftsAfterInvalid = db.sqlite.prepare("SELECT COUNT(*) AS n FROM pending_sandbox_confirmations WHERE user_id=? AND operation='backtest.protocol.freeze'").get(scope.userId).n;
  check("无效表达式在展示和登记确认前被真实 QSSE 拒绝", invalidRejected && draftsAfterInvalid === draftsBeforeInvalid, invalidError);
  const frozen = await call("backtest.protocol.freeze", {
    confirmationId: await confirmDraft(prepared), confirmedByUser: true,
  });
  check("协议冻结并带服务端 provenance", frozen.status === "frozen" && frozen.protocol.provenance.model.id === "e2e-model");
  const reused = await call("backtest.prepare", { strategyId: strategy.strategyId });
  check("同策略版本第二次直接复用协议", reused.status === "reused" && reused.confirmationRequired === false);

  // ── 5. 真实回测：手算核对 ──
  const started = await call("backtest.run.start", { protocolId: frozen.protocol.protocolId, benchmark: null });
  check("数据合同完整，无需确认直接启动", started.status === "started" && started.preflight.status === "ready",
    `${started.status} ${JSON.stringify(started.preflight?.degradations_required ?? [])} ${JSON.stringify((started.preflight?.issues ?? []).map((item) => item.code))}`);
  const run = await waitTerminal(started.run.runId);
  check("运行完成（succeeded）", run.status === "succeeded", `${run.status} ${JSON.stringify(run.error)}`);
  check("默认窗口是最近 60 个完整交易日", run.summary.window.trading_days === 60 && run.summary.window.end_date === poolInfo.end, JSON.stringify(run.summary.window));
  check("完整数据合同通过（无降级项）", run.dataQuality.status === "succeeded" && run.dataQuality.degradations.length === 0);
  const nav = await call("backtest.run.get", { runId: run.runId, section: "nav", limit: 1 });
  check("首日现金 503、账户 998503（手算）", nav.section.items[0].cash === 503 && nav.section.items[0].account_value === 998503, JSON.stringify(nav.section.items[0]));
  const trades = await call("backtest.run.get", { runId: run.runId, section: "closed_trades" });
  check("B 的完整交易周期净亏 -374566.25（手算）", trades.section.items[0]?.net_pnl === -374566.25, JSON.stringify(trades.section.items[0]));
  check("财务哈希已记录", /^[a-f0-9]{64}$/.test(run.financialHash), run.financialHash);
  const orders = await call("backtest.run.get", { runId: run.runId, section: "orders" });
  check("订单明细经真实 MCP 分节读取，含未成交原因", orders.section.total === 7 && orders.section.items.some((item) => item.reasons.includes("cash_limit")), `total=${orders.section.total}`);

  // ── 6. 改区间：只产生新运行，不产生新协议、不需要确认 ──
  const second = await call("backtest.run.start", { protocolId: frozen.protocol.protocolId, benchmark: null, tradingDays: 20 });
  const secondRun = await waitTerminal(second.run.runId);
  check("改区间只产生新运行", secondRun.status === "succeeded" && secondRun.runId !== run.runId && secondRun.summary.window.trading_days === 20 && protocolCount() === 1,
    `protocols=${protocolCount()}`);

  // ── 7. 重放：原快照 + 原判断 → 财务哈希一致 ──
  const replayed = await call("backtest.run.start", { protocolId: frozen.protocol.protocolId, replayOfRunId: run.runId });
  const replay = await waitTerminal(replayed.run.runId);
  check("重放财务哈希与源运行一致", replay.replayCheck?.matches_source === true && replay.financialHash === run.financialHash);

  // ── 8. 近似必须经用户同意：保留默认涨跌停约束 → 只能近似运行 ──
  // 这份协议不带 execution 覆盖 → 保留默认涨跌停约束 → 真实引擎只能近似判定
  const strictDraft = await call("backtest.prepare", {
    strategyId: strategy.strategyId, protocol: { definition: protocolDraft.definition, selection: { ...protocolDraft.selection, top_n: 3 } },
  });
  check("协议内容变了就是新协议，需要再确认一次", strictDraft.status === "requires_confirmation");
  const strict = await call("backtest.protocol.freeze", {
    confirmationId: await confirmDraft(strictDraft), confirmedByUser: true,
  });
  const asked = await call("backtest.run.start", { protocolId: strict.protocol.protocolId, benchmark: null });
  check("只能近似运行时不启动，先征得同意", asked.status === "degradation_confirmation_required"
    && asked.degradations.some((item) => item.code === "approximate_limit"));
  const agreed = await call("backtest.run.start", { confirmationId: await confirmDraft(asked), confirmedByUser: true });
  const degraded = await waitTerminal(agreed.run.runId);
  check("同意后以 degraded 完成，并带降级标记", degraded.status === "degraded"
    && degraded.dataQuality.degradations.some((item) => item.code === "approximate_limit"));

  // ── 9. 发布 XLSX，读回核对 ──
  const published = await call("backtest.result.publish", { runId: run.runId });
  check("回测报告以附件卡片交付（未自动保存）", published.ok === true && published.delivery.savedToMyFiles === false);
  const { resolveProjectStorageRoot } = await import("../src/services/project-storage-root.ts");
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(path.join(await resolveProjectStorageRoot(scope), published.artifact.relativePath));
  const cashCell = workbook.getWorksheet("每日净值").getRow(2).getCell(3).value;
  check("工作簿数字与回测结果一致", cashCell === 503, `cash=${cashCell}`);
  const operations = await call("operation.list", {});
  check("回测完成不自动产生操盘记录", operations.items.length === 0);
}

let exitCode = 0;
try {
  await main();
  console.log(`\n全部 ${checks.length} 项检查通过（Invest 服务层 → 真实 HTTP MCP → 真实 QSSE → 真实 Qlib）`);
} catch (error) {
  exitCode = 1;
  console.error(`\n端到端失败（已通过 ${checks.length} 项）：`, error instanceof Error ? error.stack ?? error.message : error);
  for (const process_ of children) {
    if (process_.child.exitCode !== null && process_.child.exitCode !== 0) {
      console.error(`\n[${process_.label}] 退出码 ${process_.child.exitCode}\n${process_.tail()}`);
    }
  }
} finally {
  for (const process_ of children) process_.child.kill("SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 500));
  rmSync(root, { recursive: true, force: true });
  process.exit(exitCode);
}
