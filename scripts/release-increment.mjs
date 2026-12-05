#!/usr/bin/env node
// 增量发布："生产当前副本 + 已批准文件清单"。与 release:snapshot 并列的第二正式入口，
// 用于生产与 main 漂移时（main 上存在未批准提交、或待部署内容尚未提交）。
// 不要求干净工作树、不要求 main 分支；内容一致性由清单里的逐文件 sha256 锚定。
//
// 不变式：
// 1. 预演对账强制执行，不可跳过：rsync dry-run 的传输集合必须 ⊆ 已批准清单，删除必须为 0。
// 2. 排除清单单一来源：pull 与预演都用 deploy-excludes.txt（staging 树内的那份，与
//    deploy-volcano.sh 实际使用的一份完全相同）。
// 3. 防漂移：staging 树内的 scripts/deploy-volcano.sh 与 scripts/deploy-excludes.txt
//    必须与仓库当前版本逐字节一致，否则拒绝部署（先发布部署工具自身）。
//
// 用法：
//   npm run release:increment -- manifest -- <path>...           生成清单 JSON（stdout）
//   npm run release:increment -- deploy --manifest=<json> \
//       [--commit=<40-hex>] [--target=<[user@host:]path>] \
//       [--dry-run] [--skip-acceptance] --confirm=incremental-deploy-v1
//
// 本地路径 target（无 user@host: 前缀）用于 smoke 测试，此时跳过远端验收步骤。

import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const canonicalRepositoryRoot = "/Users/combo/MyFile/projects/invest-agent-ideal-mastra";
const confirmPhrase = "incremental-deploy-v1";
const rsyncBin = process.env.RSYNC_BIN ?? "rsync";
const defaultTarget = `${process.env.DEPLOY_USER ?? "claude"}@${
  process.env.HOST ?? "118.145.115.197"
}:${process.env.REMOTE_DIR ?? "/home/claude/invest-agent-mastra"}`;

const stagingRef = { path: null };

function fail(message) {
  console.error(`[release-increment] ERROR: ${message}`);
  if (stagingRef.path) {
    console.error(`[release-increment] staging tree kept for forensics: ${stagingRef.path}`);
  }
  process.exit(1);
}

function run(command, args, options = {}) {
  try {
    return execFileSync(command, args, {
      cwd: options.cwd ?? repoRoot,
      encoding: options.encoding ?? "utf8",
      env: options.env ?? process.env,
      stdio: options.stdio ?? ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    fail(`${command} ${args[0] ?? ""} failed: ${error.message}`);
  }
}

function assertCanonicalRepository() {
  let actualRoot;
  let expectedRoot;
  try {
    actualRoot = resolve(realpathSync(repoRoot));
    expectedRoot = resolve(realpathSync(canonicalRepositoryRoot));
  } catch {
    fail("repository root does not exist or cannot be resolved");
  }
  if (actualRoot !== expectedRoot) {
    fail(`incremental deploy requires canonical repository root ${expectedRoot}, found ${actualRoot}`);
  }
}

function validateRelativePath(path) {
  if (typeof path !== "string" || !path || path.startsWith("/") || path.includes("\\")
    || /[\u0000-\u001f\u007f]/.test(path)
    || path.split("/").some((part) => !part || part === "." || part === "..")
    || /[*?[\]{}]/.test(path)) fail(`unsafe relative path: ${path}`);
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function isRemoteTarget(target) {
  return /^[^:@/]+@[^:/]+:/.test(target);
}

function parseTargetParts(target) {
  const match = /^([^:@/]+)@([^:/]+):(.+)$/.exec(target);
  if (!match) fail(`target is not a remote [user@host:]path: ${target}`);
  return { user: match[1], host: match[2], dir: match[3] };
}

function rsyncArgsFor(target, extra) {
  const args = [...extra];
  if (isRemoteTarget(target)) args.push("-e", "ssh -o BatchMode=yes -o ConnectTimeout=10");
  return args;
}

// rsync --itemize-changes 行解析，兼容 GNU rsync（11 列属性块）与 openrsync（9 列）：
// 取每行第一个空白前的属性块，第二列是对象类型，第一列是更新方式。
// `>f`/`<f`/`cf`/`hf` 是文件内容级变更；`.f` 只有元数据差异，不算变更；
// `cd` 是目录创建，随已批准文件自然产生；`*deleting` 是删除。
export function parseItemize(output) {
  const transfers = [];
  const deletions = [];
  for (const line of output.split("\n")) {
    if (!line.trim()) continue;
    if (line.startsWith("*deleting")) {
      deletions.push(line.slice("*deleting".length).trim());
      continue;
    }
    const match = /^(\S+)\s+(.+)$/.exec(line);
    if (!match) continue;
    const [update, kind] = match[1];
    if (kind === "f" && update !== ".") transfers.push(match[2]);
  }
  return { transfers, deletions };
}

function parseCli(argv) {
  const opts = {};
  const positional = [];
  for (const arg of argv) {
    if (arg === "--") continue;
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq === -1) opts[arg.slice(2)] = true;
      else opts[arg.slice(2, eq)] = arg.slice(eq + 1);
    } else {
      positional.push(arg);
    }
  }
  return { opts, positional };
}

function usage() {
  console.log(`用法:
  release:increment manifest -- <path>...        生成已批准文件清单 JSON（stdout）
  release:increment deploy --manifest=<json>     预演对账 + 增量部署
      [--commit=<40-hex>] [--target=<[user@host:]path>]
      [--dry-run] [--skip-acceptance] --confirm=incremental-deploy-v1
`);
  process.exit(2);
}

function cmdManifest(paths) {
  assertCanonicalRepository();
  const filePaths = paths.filter((arg) => arg !== "--");
  if (filePaths.length === 0) usage();
  let commit;
  try {
    commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8" }).trim();
  } catch {
    commit = null;
  }
  const seen = new Set();
  const files = [];
  for (const path of filePaths) {
    validateRelativePath(path);
    if (seen.has(path)) continue;
    seen.add(path);
    const absolute = join(repoRoot, path);
    if (!existsSync(absolute) || !statSync(absolute).isFile()) {
      fail(`not a regular file in the worktree: ${path}`);
    }
    files.push({ path, sha256: sha256File(absolute) });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : 1));
  const manifest = {
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    commit,
    files,
  };
  console.log(JSON.stringify(manifest, null, 2));
}

function validateManifest(manifest) {
  if (!manifest || manifest.schemaVersion !== 1) fail("manifest schemaVersion must be 1");
  if (manifest.commit != null && !/^[0-9a-f]{40}$/.test(manifest.commit)) {
    fail("manifest commit must be a 40-hex sha or absent");
  }
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    fail("manifest files must be a non-empty array");
  }
  const seen = new Set();
  for (const file of manifest.files) {
    validateRelativePath(file?.path);
    if (!/^[0-9a-f]{64}$/.test(file?.sha256 ?? "")) fail(`manifest sha256 invalid for ${file?.path}`);
    if (seen.has(file.path)) fail(`duplicate manifest entry: ${file.path}`);
    seen.add(file.path);
  }
}

function verifyWorktree(manifest) {
  const mismatches = [];
  for (const file of manifest.files) {
    const absolute = join(repoRoot, file.path);
    if (!existsSync(absolute) || !statSync(absolute).isFile()) {
      mismatches.push(`${file.path} (missing from worktree)`);
      continue;
    }
    const actual = sha256File(absolute);
    if (actual !== file.sha256) mismatches.push(`${file.path} (manifest ${file.sha256.slice(0, 12)}… / worktree ${actual.slice(0, 12)}…)`);
  }
  if (mismatches.length > 0) {
    fail(`worktree does not match the approved manifest — regenerate the manifest or restore the approved content:\n  ${mismatches.join("\n  ")}`);
  }
}

function cmdDeploy(opts) {
  const isDryRun = Boolean(opts["dry-run"]);
  const target = opts.target ?? defaultTarget;
  if (!isDryRun && opts.confirm !== confirmPhrase) {
    fail(`deploy requires --confirm=${confirmPhrase}`);
  }
  if (opts.commit && !/^[0-9a-f]{40}$/.test(opts.commit)) {
    fail("--commit must be a 40-hex sha");
  }
  assertCanonicalRepository();

  if (typeof opts.manifest !== "string" || !existsSync(opts.manifest)) {
    fail("--manifest=<json> is required and must exist");
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(opts.manifest, "utf8"));
  } catch (error) {
    fail(`manifest is not valid JSON: ${error.message}`);
  }
  validateManifest(manifest);
  verifyWorktree(manifest);

  const repoExcludes = join(repoRoot, "scripts", "deploy-excludes.txt");
  if (!existsSync(repoExcludes)) fail("scripts/deploy-excludes.txt is missing from the repository");

  const staging = mkdtempSync(join(tmpdir(), "release-increment-"));
  const stagingTree = join(staging, "tree");
  mkdirSync(stagingTree);
  stagingRef.path = staging;
  const elapsed = {};
  const markStage = (name, startedAt) => {
    elapsed[name] = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    return Date.now();
  };

  let startedAt = Date.now();
  run(rsyncBin, [
    ...rsyncArgsFor(target, ["-a", `--exclude-from=${repoExcludes}`]),
    `${target}/`,
    `${stagingTree}/`,
  ]);
  startedAt = markStage("pull", startedAt);

  for (const file of manifest.files) {
    const destination = join(stagingTree, file.path);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(join(repoRoot, file.path), destination);
  }
  startedAt = markStage("overlay", startedAt);

  for (const rel of ["scripts/deploy-volcano.sh", "scripts/deploy-excludes.txt"]) {
    const stagedPath = join(stagingTree, rel);
    if (!existsSync(stagedPath)) {
      fail(`staging tree has no ${rel}; the production copy predates the current deploy tooling — include ${rel} in the approved manifest first`);
    }
    if (sha256File(stagedPath) !== sha256File(join(repoRoot, rel))) {
      fail(`staged ${rel} differs from the repository version — ship the deploy tooling itself first by adding ${rel} to the approved manifest`);
    }
  }

  const itemize = run(rsyncBin, [
    ...rsyncArgsFor(target, [
      "-an",
      "--itemize-changes",
      "--delete-delay",
      `--exclude-from=${join(stagingTree, "scripts", "deploy-excludes.txt")}`,
    ]),
    `${stagingTree}/`,
    `${target}/`,
  ]);
  const { transfers, deletions } = parseItemize(itemize);
  const approved = new Set(manifest.files.map((file) => file.path));
  const unexpected = transfers.filter((path) => !approved.has(path));
  if (deletions.length > 0) {
    fail(`reconciliation found ${deletions.length} deletion(s) — refusing to deploy:\n  ${deletions.join("\n  ")}`);
  }
  if (unexpected.length > 0) {
    fail(`reconciliation found changes outside the approved manifest — refusing to deploy:\n  ${unexpected.join("\n  ")}`);
  }
  console.log(`[increment] reconciliation: transfers=${transfers.length} deletions=0 approved=${manifest.files.length}`);
  for (const path of approved) {
    console.log(`  ${transfers.includes(path) ? "transfer        " : "already-current "} ${path}`);
  }
  startedAt = markStage("dryrun", startedAt);

  if (isDryRun) {
    rmSync(staging, { recursive: true, force: true });
    stagingRef.path = null;
    console.log(`[increment] stages pull=${elapsed.pull}s overlay=${elapsed.overlay}s dryrun=${elapsed.dryrun}s (dry-run, nothing deployed)`);
    return;
  }

  const fingerprint = createHash("sha256")
    .update(manifest.files.map((file) => `${file.path}:${file.sha256}`).join("\n"))
    .digest("hex");
  const releaseId = `${new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z")}-${fingerprint.slice(0, 8)}`;
  const deployEnv = { ...process.env, RELEASE_ID: releaseId, RELEASE_OPERATION: "deploy" };
  if (opts.commit) deployEnv.RELEASE_COMMIT = opts.commit;
  if (isRemoteTarget(target)) {
    const { user, host, dir } = parseTargetParts(target);
    deployEnv.DEPLOY_USER = user;
    deployEnv.HOST = host;
    deployEnv.REMOTE_DIR = dir;
  }
  const deployResult = spawnSync("bash", [join(stagingTree, "scripts", "deploy-volcano.sh")], {
    cwd: stagingTree,
    env: deployEnv,
    stdio: "inherit",
  });
  if (deployResult.status !== 0) {
    fail(`deploy-volcano.sh exited with ${deployResult.status}`);
  }
  console.log(`[increment] release id: ${releaseId}`);
  startedAt = markStage("deploy", startedAt);

  if (opts["skip-acceptance"]) {
    console.log("[increment] acceptance step skipped (--skip-acceptance)");
  } else if (isRemoteTarget(target)) {
    const { user, host, dir } = parseTargetParts(target);
    const quotedDir = `'${dir.replaceAll("'", `'"'"'`)}'`;
    const acceptance = spawnSync("ssh", [
      "-o", "BatchMode=yes",
      "-o", "ConnectTimeout=10",
      `${user}@${host}`,
      `cd ${quotedDir} && node scripts/volcano-acceptance.mjs`,
    ], { stdio: "inherit", env: process.env });
    if (acceptance.status !== 0 && acceptance.status !== 2) {
      fail(`remote acceptance exited with ${acceptance.status}`);
    }
  } else {
    console.log("[increment] local target: skipping the remote acceptance step");
  }
  markStage("acceptance", startedAt);

  rmSync(staging, { recursive: true, force: true });
  stagingRef.path = null;
  const stageLine = Object.entries(elapsed).map(([name, seconds]) => `${name}=${seconds}s`).join(" ");
  console.log(`[increment] stages ${stageLine} total=${Object.values(elapsed).reduce((a, b) => a + b, 0)}s`);
}

function main() {
  const [subcommand, ...rest] = process.argv.slice(2);
  if (!subcommand || subcommand === "--help" || subcommand === "-h") usage();
  if (subcommand === "manifest") {
    cmdManifest(rest);
  } else if (subcommand === "deploy") {
    cmdDeploy(parseCli(rest).opts);
  } else {
    usage();
  }
}

export { validateManifest };
// 直接运行时才进入 main（供 smoke 以 import 方式复用 parseItemize/validateManifest）。
// 用 realpath 比较：macOS 上 /var 等符号链接会让 import.meta.url 与 argv[1] 原文不等。
function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}
if (invokedDirectly()) main();
