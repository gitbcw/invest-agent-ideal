#!/usr/bin/env node
/**
 * 测试运行器：给整次运行提供隔离环境。
 *
 *   npm test                      跑 tests/ 下全部测试（含子目录）
 *   npm test -- tests/a.test.ts   只跑指定文件（参数原样交给 node --test）
 *
 * 每次运行建一套全新的临时根，数据库、工作区、运行数据、Mastra 项目目录都在里面，跑完整体删除。
 * 测试文件自己设了这些环境变量时以它的为准；没设的不会再落到仓库的 data/ 下——那里的
 * data/mastra-projects 与生产默认用的是同一个位置，测试不该往里写。
 *
 * 系统临时目录（TMPDIR）也指向临时根：os.tmpdir() 优先读它，测试里 mkdtemp 出来的目录
 * 都落在本次运行的临时根里，不需要每个测试自己清理。
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const requested = process.argv.slice(2);
// 递归收集：放在子目录里的测试文件（如 tests/capabilities/）也要进默认范围，否则写了也不会跑。
const files = requested.length > 0
  ? requested
  : readdirSync(path.join(repoRoot, "tests"), { recursive: true })
      .filter((name) => name.endsWith(".test.ts"))
      .sort()
      .map((name) => path.join("tests", name));

const runRoot = mkdtempSync(path.join(os.tmpdir(), "invest-agent-test-run-"));
const scratch = path.join(runRoot, "tmp");
mkdirSync(scratch);

const env = {
  ...process.env,
  NODE_ENV: "test",
  WORKSPACE_BACKEND: "mastra",
  DB_PATH: path.join(runRoot, "test.db"),
  WORKSPACE_ROOT: path.join(runRoot, "test-workspaces"),
  RUNTIME_DATA_ROOT: path.join(runRoot, "test-runtime"),
  MASTRA_PROJECTS_ROOT: path.join(runRoot, "test-mastra-projects"),
  TMPDIR: scratch,
};

function run(args) {
  const result = spawnSync(process.execPath, args, { cwd: repoRoot, env, stdio: "inherit" });
  return result.status ?? 1;
}

let code = 1;
try {
  // 共享库先建好表：没有自己初始化数据库的测试文件依赖这一步。
  code = run(["--import", "tsx", "scripts/test-db-bootstrap.ts"]);
  if (code === 0) {
    code = run(["--import", "tsx", "--test", "--test-concurrency=1", "--test-force-exit", ...files]);
  }
} finally {
  rmSync(runRoot, { recursive: true, force: true });
}
process.exit(code);
