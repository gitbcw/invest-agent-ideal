import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const tsxLoader = path.join(path.dirname(require.resolve("tsx")), "loader.mjs");
const loadEnvModule = path.join(repoRoot, "src", "lib", "load-env.ts");
const MARKER = `LOAD_ENV_PROBE_${process.pid}_${Date.now()}`;

function readMarkerAfterImport(nodeEnv: string): string {
  // 探测进程的 cwd 是只含一个 .env 的临时目录，结果写文件而不走 stdout（dotenv 会往 stdout 打日志）。
  const cwd = mkdtempSync(path.join(os.tmpdir(), "invest-agent-load-env-"));
  writeFileSync(path.join(cwd, ".env"), `${MARKER}=from-dotenv\n`, "utf-8");
  writeFileSync(path.join(cwd, "probe.mjs"), [
    `await import(${JSON.stringify(loadEnvModule)});`,
    `const { writeFileSync } = await import("node:fs");`,
    `writeFileSync("result.txt", process.env[${JSON.stringify(MARKER)}] ?? "unset");`,
    "",
  ].join("\n"), "utf-8");
  try {
    const child = spawnSync(process.execPath, ["--import", tsxLoader, "probe.mjs"], {
      cwd,
      env: { ...process.env, NODE_ENV: nodeEnv, TSX_TSCONFIG_PATH: path.join(repoRoot, "tsconfig.json") },
      encoding: "utf-8",
    });
    assert.equal(child.status, 0, `child failed: ${child.stderr}`);
    return readFileSync(path.join(cwd, "result.txt"), "utf-8");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test("NODE_ENV=test 不加载 .env，其他环境照常加载", () => {
  assert.equal(readMarkerAfterImport("test"), "unset");
  assert.equal(readMarkerAfterImport("development"), "from-dotenv");
});
