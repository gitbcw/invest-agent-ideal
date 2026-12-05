#!/usr/bin/env node
// 火山云发布后最小验收（volcano-ops/references/server-deployment.md 第 8 节）一条命令化。
// 在服务器上于生产目录内运行：node scripts/volcano-acceptance.mjs [--fast] [--json=true] [--since=<iso>]
// 覆盖第 8 节 1–8 项；第 9 项（只读主进程 ACP 单点验收）按变更点人工执行，输出为 MANUAL 指引。
//
// 退出码：0 = 全部通过（无 FAIL）；1 = 有 FAIL；2 = 无 FAIL 但存在需人工收尾的 MANUAL 项。
// WARN 只提示不影响退出码。`.env` 的值只读取使用，永不输出。
//
// 本地开发机不要运行本脚本（各项检查都指向生产本机端口与生产数据路径）。

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const runtimeBase = `http://127.0.0.1:${process.env.PORT ?? "23655"}`;
const portalBase = `http://127.0.0.1:${process.env.PORTAL_PORT ?? "23657"}`;
const preflightUsers = ["111", "dyk", "mg"];

function parseCli(argv) {
  const opts = { json: false, fast: false, since: null };
  for (const arg of argv) {
    if (arg === "--fast") opts.fast = true;
    else if (arg === "--json" || arg === "--json=true") opts.json = true;
    else if (arg === "--json=false") opts.json = false;
    else if (arg.startsWith("--since=")) opts.since = arg.slice("--since=".length);
    else {
      console.error(`[volcano-acceptance] unknown argument: ${arg}`);
      process.exit(2);
    }
  }
  return opts;
}

// 只解析需要的键；任何值都不会被打印。
function readEnvFile(filePath) {
  const values = {};
  if (!existsSync(filePath)) return values;
  for (const line of readFileSync(filePath, "utf8").split("\n")) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match && !(match[1] in values)) values[match[1]] = match[2].replace(/^["']|["']$/g, "");
  }
  return values;
}

async function fetchOk(url, timeoutMs = 5000) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  return { ok: response.ok, status: response.status, text: response.ok ? await response.text() : "" };
}

function isoAtOrAfter(line, sinceMs) {
  const match = /(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)/.exec(line);
  if (!match) return null;
  const timestamp = Date.parse(match[1]);
  if (Number.isNaN(timestamp)) return null;
  return timestamp >= sinceMs;
}

function scanLog(name, sinceMs, predicate) {
  const filePath = join(appRoot, "logs", name);
  if (!existsSync(filePath)) return { present: false, matched: 0, undated: 0, total: 0 };
  let matched = 0;
  let undated = 0;
  let total = 0;
  for (const line of readFileSync(filePath, "utf8").split("\n")) {
    if (!line || !predicate(line)) continue;
    total += 1;
    if (isoAtOrAfter(line, sinceMs) === true) matched += 1;
    else if (isoAtOrAfter(line, sinceMs) === null) undated += 1;
  }
  return { present: true, matched, undated, total };
}

function pm2Processes() {
  const result = spawnSync("pm2", ["jlist"], { encoding: "utf8", timeout: 20000 });
  if (result.error || result.status !== 0) {
    throw new Error(`pm2 jlist failed: ${result.error?.message ?? result.stderr ?? `exit ${result.status}`}`);
  }
  const start = result.stdout.indexOf("[");
  if (start === -1) throw new Error("pm2 jlist produced no JSON array");
  return JSON.parse(result.stdout.slice(start));
}

const context = {};

async function checkRuntimeHealth() {
  const { ok, status } = await fetchOk(`${runtimeBase}/health`);
  return { status: ok ? "pass" : "fail", detail: ok ? `HTTP ${status}, status ok` : `HTTP ${status}` };
}

async function checkPm2Online() {
  const processes = pm2Processes();
  const wanted = ["invest-agent-mastra", "mastra-portal"];
  const details = [];
  for (const name of wanted) {
    const entry = processes.find((item) => item?.name === name);
    const online = entry?.pm2_env?.status === "online";
    if (!online) return { status: "fail", detail: `${name} is ${entry?.pm2_env?.status ?? "absent"}` };
    const uptimeMinutes = entry.pm2_env.pm_uptime ? Math.round((Date.now() - entry.pm2_env.pm_uptime) / 60000) : null;
    details.push(`${name} pid=${entry.pid} uptime=${uptimeMinutes}min`);
    if (name === "invest-agent-mastra" && entry.pm2_env.pm_uptime) {
      context.runtimeStartedAt = entry.pm2_env.pm_uptime;
    }
  }
  return { status: "pass", detail: details.join("; ") };
}

async function checkPortal() {
  const health = await fetchOk(`${portalBase}/api/health`);
  if (!health.ok) return { status: "fail", detail: `/api/health HTTP ${health.status}` };
  const login = await fetchOk(`${portalBase}/login`);
  if (!login.ok) return { status: "fail", detail: `/login HTTP ${login.status}` };
  const assetMatch = /\/_next\/static\/[^"'\s\\]+?\.(?:js|css)/.exec(login.text);
  if (!assetMatch) return { status: "fail", detail: "/login did not expose a /_next/static asset" };
  const asset = await fetchOk(`${portalBase}${assetMatch[0]}`);
  return asset.ok
    ? { status: "pass", detail: `/api/health, /login, ${assetMatch[0]} 均 200` }
    : { status: "fail", detail: `static asset ${assetMatch[0]} HTTP ${asset.status}` };
}

async function checkServiceToolsSmoke() {
  const result = spawnSync(process.execPath, [join(appRoot, "scripts", "mcp-service-tools-smoke.mjs")], {
    cwd: appRoot,
    encoding: "utf8",
    timeout: 180000,
  });
  if (result.status !== 0) {
    const tail = (result.stdout ?? "").split("\n").filter(Boolean).slice(-3).join(" | ");
    return { status: "fail", detail: `exit ${result.status}; ${tail || result.stderr?.slice(-200) || "no output"}` };
  }
  const okLine = (result.stdout ?? "").split("\n").find((line) => line.includes("ok tools=")) ?? "ok";
  return { status: "pass", detail: okLine.trim() };
}

async function checkWorkspacePreflight() {
  const envValues = readEnvFile(join(appRoot, ".env"));
  const workspaceRoot = envValues.WORKSPACE_ROOT;
  const templateRoot = envValues.WORKSPACE_TEMPLATE_PATH;
  if (!workspaceRoot || !templateRoot) {
    return { status: "fail", detail: ".env 缺少 WORKSPACE_ROOT 或 WORKSPACE_TEMPLATE_PATH，无法运行预检" };
  }
  const summaries = [];
  for (const user of preflightUsers) {
    const result = spawnSync(process.execPath, [
      join(appRoot, "scripts", "workspace-compatibility.mjs"),
      "preflight",
      `--workspace-root=${workspaceRoot}`,
      `--template-root=${templateRoot}`,
      `--user=${user}`,
      "--json=true",
    ], { cwd: appRoot, encoding: "utf8", timeout: 120000 });
    if (result.status !== 0) {
      return { status: "fail", detail: `preflight ${user} blocked (exit ${result.status})` };
    }
    summaries.push(user);
  }
  return { status: "pass", detail: `preflight 无 blocker：${summaries.join(", ")}` };
}

async function checkPushJobs() {
  const envValues = readEnvFile(join(appRoot, ".env"));
  const dbPath = envValues.DB_PATH;
  if (!dbPath) return { status: "fail", detail: ".env 缺少 DB_PATH" };
  const require = createRequire(import.meta.url);
  const Database = require("better-sqlite3");
  const database = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const rows = database
      .prepare("SELECT status, COUNT(*) AS n FROM push_jobs WHERE status IN ('pending','retry','processing') GROUP BY status")
      .all();
    if (rows.length === 0) return { status: "pass", detail: "活动 push job = 0" };
    const summary = rows.map((row) => `${row.status}=${row.n}`).join(" ");
    return { status: "fail", detail: `活动 push job 非零：${summary}（每个活动 job 需有明确来源与处置计划）` };
  } finally {
    database.close();
  }
}

async function checkLogs() {
  const sinceMs = context.sinceMs;
  const appLog = scanLog("app.log", sinceMs, (line) => /\bERROR\b/.test(line));
  const listener = scanLog("app.log", sinceMs, (line) => /listener|监听/i.test(line));
  const runtimeError = scanLog("runtime-error.log", sinceMs, () => true);
  const portalError = scanLog("portal-error.log", sinceMs, () => true);

  const problems = [];
  const warnings = [];
  if (appLog.matched > 0) problems.push(`app.log 自启动以来新增 ERROR ${appLog.matched} 行`);
  if (appLog.undated > 0) warnings.push(`app.log 有 ${appLog.undated} 行 ERROR 无法定位时间，请人工核对`);
  if (runtimeError.present && runtimeError.matched > 0) problems.push(`runtime-error.log 新增 ${runtimeError.matched} 行`);
  if (portalError.present && portalError.matched > 0) problems.push(`portal-error.log 新增 ${portalError.matched} 行`);
  if (listener.matched === 0 && listener.total === 0) {
    warnings.push("app.log 中未发现 listener/监听 相关行（可能为日志格式变化），请人工确认微信监听已恢复");
  }
  if (problems.length > 0) return { status: "fail", detail: problems.join("; ") };
  if (warnings.length > 0) return { status: "warn", detail: warnings.join("; ") };
  return { status: "pass", detail: "app.log 无新增 ERROR；error 流无新增行" };
}

async function checkEnvFile() {
  const filePath = join(appRoot, ".env");
  if (!existsSync(filePath)) return { status: "fail", detail: ".env 不存在" };
  const mode = statSync(filePath).mode & 0o777;
  const size = statSync(filePath).size;
  return {
    status: "pass",
    detail: `.env 存在（size=${size}，mode=${mode.toString(8)}${(mode & 0o077) !== 0 ? "，建议收紧为 600" : ""}）`,
  };
}

function manualItem() {
  return {
    status: "manual",
    detail: "按变更点对已授权测试账号做只读主进程 ACP 单点验收（server-deployment.md 第 8 节第 9 项）；不输出持仓明细，不发送测试消息。",
  };
}

const checks = [
  { id: "01-runtime-health", title: "runtime /health", skipOnFast: false, run: checkRuntimeHealth },
  { id: "02-pm2-online", title: "PM2 两进程 online", skipOnFast: false, run: checkPm2Online },
  { id: "03-portal", title: "Portal /api/health + /login + 哈希静态资源", skipOnFast: false, run: checkPortal },
  { id: "04-service-tools-smoke", title: "smoke:mcp-service-tools", skipOnFast: true, run: checkServiceToolsSmoke },
  { id: "05-workspace-preflight", title: "workspace 预检无 blocker", skipOnFast: true, run: checkWorkspacePreflight },
  { id: "06-push-jobs", title: "活动 push job", skipOnFast: false, run: checkPushJobs },
  { id: "07-logs", title: "日志无新增 ERROR", skipOnFast: false, run: checkLogs },
  { id: "08-env-file", title: ".env 存在性", skipOnFast: false, run: checkEnvFile },
  { id: "09-acp-manual", title: "只读 ACP 单点验收", skipOnFast: false, run: manualItem },
];

async function main() {
  const opts = parseCli(process.argv.slice(2));
  context.sinceMs = opts.since ? Date.parse(opts.since) : null;
  if (Number.isNaN(context.sinceMs)) {
    console.error("[volcano-acceptance] --since must be an ISO timestamp");
    process.exit(2);
  }

  const pm2Probe = spawnSync("pm2", ["jlist"], { encoding: "utf8", timeout: 20000 });
  if (!opts.since && pm2Probe.status === 0 && pm2Probe.stdout.includes("[")) {
    try {
      const processes = JSON.parse(pm2Probe.stdout.slice(pm2Probe.stdout.indexOf("[")));
      const runtime = processes.find((item) => item?.name === "invest-agent-mastra");
      if (runtime?.pm2_env?.pm_uptime) context.sinceMs = runtime.pm2_env.pm_uptime;
    } catch {
      // 走无 since 的宽松日志扫描
    }
  }
  if (!context.sinceMs) context.sinceMs = Date.now() - 30 * 60 * 1000;

  const results = [];
  for (const check of checks) {
    if (opts.fast && check.skipOnFast) {
      results.push({ id: check.id, title: check.title, status: "skip", detail: "--fast" });
      continue;
    }
    try {
      const outcome = await check.run();
      results.push({ id: check.id, title: check.title, ...outcome });
    } catch (error) {
      results.push({ id: check.id, title: check.title, status: "fail", detail: String(error.message ?? error) });
    }
  }

  const summary = { pass: 0, fail: 0, warn: 0, skip: 0, manual: 0 };
  for (const result of results) summary[result.status] = (summary[result.status] ?? 0) + 1;
  const exitCode = summary.fail > 0 ? 1 : summary.manual > 0 ? 2 : 0;

  if (opts.json) {
    console.log(JSON.stringify({ checkedAt: new Date().toISOString(), since: new Date(context.sinceMs).toISOString(), fast: opts.fast, results, summary, exitCode }, null, 2));
  } else {
    const markers = { pass: "PASS", fail: "FAIL", warn: "WARN", skip: "SKIP", manual: "MANUAL" };
    for (const result of results) {
      console.log(`[${markers[result.status]}] ${result.id} ${result.title} — ${result.detail}`);
    }
    console.log(`[volcano-acceptance] summary pass=${summary.pass} fail=${summary.fail} warn=${summary.warn} skip=${summary.skip} manual=${summary.manual} since=${new Date(context.sinceMs).toISOString()}`);
  }
  process.exit(exitCode);
}

main();
