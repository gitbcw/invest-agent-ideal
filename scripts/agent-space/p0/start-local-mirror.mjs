#!/usr/bin/env node
/**
 * Start the standard local test environment from the newest verified full
 * production backup. Production data MCPs are read-only; all copied runtime
 * state remains local and the runtime stays offline for dispatches.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { productionMcpEnv } from "./production-mcp-env.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const mirrorRoot = path.resolve(process.env.MIRROR_ROOT ?? path.join(REPO_ROOT, ".state", "production-mirror"));
const latestBackupLink = path.resolve(
  process.env.MIRROR_BACKUP_ROOT
    ?? "/Users/combo/MyFile/my-data/backups/invest-agent/disaster-recovery/latest-full",
);

function fail(message) {
  throw new Error(`本地镜像未启动：${message}`);
}

function resolveVerifiedBackup() {
  let backupRoot;
  try {
    backupRoot = fs.realpathSync(latestBackupLink);
  } catch {
    fail(`找不到最新全量备份 ${latestBackupLink}`);
  }
  for (const required of ["COMPLETE", "metadata.txt", "manifest.sha256", "databases/runtime.db", "runtime-data/projects"]) {
    if (!fs.existsSync(path.join(backupRoot, required))) fail(`备份 ${backupRoot} 缺少 ${required}`);
  }
  const metadata = fs.readFileSync(path.join(backupRoot, "metadata.txt"), "utf8");
  if (!/^status=complete$/m.test(metadata)) fail(`备份 ${backupRoot} 未完成`);
  const checksum = spawnSync("shasum", ["-a", "256", "-c", "manifest.sha256", "--status"], {
    cwd: backupRoot,
    encoding: "utf8",
  });
  if (checksum.status !== 0) fail(`备份 ${backupRoot} manifest 校验失败`);
  return backupRoot;
}

async function assertMirrorStopped() {
  for (const endpoint of ["http://127.0.0.1:23670/health", "http://127.0.0.1:3120/chat", "http://127.0.0.1:3220/health"]) {
    try {
      await fetch(endpoint, { redirect: "manual", signal: AbortSignal.timeout(800) });
      fail(`已有镜像正在 ${endpoint} 运行；先在原启动终端 Ctrl-C，避免覆盖运行中的本地副本`);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("本地镜像未启动：")) throw error;
    }
  }
}

const backupRoot = resolveVerifiedBackup();
await assertMirrorStopped();
const imported = spawnSync(
  process.execPath,
  [path.join(path.dirname(fileURLToPath(import.meta.url)), "import-local-backup-mirror.mjs")],
  {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      MIRROR_ROOT: mirrorRoot,
      MIRROR_BACKUP_ROOT: backupRoot,
      MIRROR_BACKUP_MANIFEST_VERIFIED_AT: new Date().toISOString(),
    },
  },
);
if (imported.status !== 0) {
  process.stderr.write(imported.stderr || imported.stdout || "镜像导入失败\n");
  fail(`无法从 ${backupRoot} 重建本地镜像`);
}
process.stdout.write(imported.stdout);
const manifest = JSON.parse(fs.readFileSync(path.join(mirrorRoot, "mirror-manifest.json"), "utf8"));
const userIds = manifest.users.map((u) => u.userId).join(",");
const seededPortal = spawnSync(
  process.execPath,
  [path.join(path.dirname(fileURLToPath(import.meta.url)), "seed-local-mirror-portal.mjs")],
  { cwd: REPO_ROOT, encoding: "utf8", env: { ...process.env, MIRROR_ROOT: mirrorRoot } },
);
if (seededPortal.status !== 0) {
  process.stderr.write(seededPortal.stderr || seededPortal.stdout || "Portal 镜像身份初始化失败\n");
  fail("无法创建本地 Portal 登录身份");
}
process.stdout.write(seededPortal.stdout);
// 2026-10-08：导入脚本会把 next_run_at 清空（防补跑），但调度器只扫非空行，
// 不重算则镜像内所有定时任务永久哑火——启动前先自愈一遍（幂等，只补空行）。
const recompute = spawnSync(
  process.execPath,
  ["--import", "tsx", path.join(path.dirname(fileURLToPath(import.meta.url)), "recompute-mirror-next-run.mjs")],
  { cwd: REPO_ROOT, encoding: "utf8" },
);
if (recompute.status !== 0) {
  console.error("next_run_at 重算失败（继续启动，定时任务可能不触发）：");
  console.error(recompute.stderr ?? recompute.stdout);
} else {
  process.stdout.write(recompute.stdout ?? "");
}
const shared = {
  ...productionMcpEnv(),
  MASTRA_GATEWAY_BASE_URL: "http://129.204.57.169:10020/v1",
  INVEST_AGENT_AUTO_PREFERRED_MODEL: "deepseek-flash",
  DB_PATH: path.join(mirrorRoot, "runtime.db"), MASTRA_PROJECTS_ROOT: path.join(mirrorRoot, "projects"), RUNTIME_DATA_ROOT: path.join(mirrorRoot, "runtime"), WORKSPACE_ROOT: path.join(mirrorRoot, "workspaces"),
  // 标准镜像允许真实数据 MCP，但绝不恢复本地副本携带的微信状态、调度或投递。
  // T-590 修复（2026-10-10）：此前 AGENT_SPACE_ASSEMBLY_MODE 被写进上面同一行的 //
  // 注释里，实际从未生效——镜像一直跑 legacy 装配路径（demo 用户零 run_basis 实证）。
  INVEST_AGENT_OFFLINE_MODE: "true", WEIXIN_AUTO_START: "false", PLATFORM_WEIXIN_AUTO_START: "false",
  AGENT_SPACE_ASSEMBLY_MODE: `scope:${userIds}`,
  INVEST_AGENT_PORTAL_CONNECTOR_IN_OFFLINE_MODE: "true", PORTAL_CONNECTOR_AUTO_START: "true", PORTAL_RELAY_URL: "ws://127.0.0.1:3220", PORTAL_CONNECTOR_TOKEN: "mirror-connector-token", INVEST_AGENT_API_TOKEN: "mirror-api-token", PORT: "23670", HOST: "127.0.0.1",
};
const portal = { PORTAL_RUNTIME_URL: `http://127.0.0.1:${shared.PORT}`, PORTAL_RUNTIME_API_TOKEN: shared.INVEST_AGENT_API_TOKEN, PORTAL_PORT: "3120", PORTAL_RELAY_PORT: "3220", PORTAL_RELAY_HOST: "127.0.0.1", PORTAL_DB_PATH: path.join(mirrorRoot, "portal.db"), PORTAL_JWT_SECRET: "mirror-local-jwt-secret", PORTAL_CONNECTOR_TOKEN: "mirror-connector-token", PORTAL_DEFAULT_ASSISTANT_ID: manifest.users[0].instanceId, PORTAL_DEFAULT_INSTANCE_ID: manifest.users[0].instanceId, PORTAL_DEFAULT_PROJECT_ID: "invest-agent" };
const children = [
  spawn("node", ["--import", "tsx", "src/index.ts"], { cwd: REPO_ROOT, env: { ...process.env, ...shared }, stdio: "inherit" }),
  spawn("node", ["--import", "tsx", "server.ts"], { cwd: path.join(REPO_ROOT, "apps", "portal"), env: { ...process.env, ...portal }, stdio: "inherit" }),
];
let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  children.forEach((child) => child.kill("SIGINT"));
  process.exit(0);
};
process.on("SIGINT", stop); process.on("SIGTERM", stop);
console.log(`镜像运行中：http://127.0.0.1:3120；本地账号 mirror-<用户ID> / User@2026；用户：${userIds}`);
setInterval(() => {}, 1 << 30);
