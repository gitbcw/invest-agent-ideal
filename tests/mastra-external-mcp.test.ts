import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { initDb, sqlite } from "../src/db/index.js";
import { listActivatedExternalMcps, resolveExternalMastraToolsets } from "../src/mastra/external-mcp.js";

test("external Mastra MCP uses the existing declarative registration and session filter", () => {
  const env = {
    INVEST_AGENT_MCP_MARKET_DATA_ENABLED: "true",
    MARKET_DATA_MCP_URL: "http://127.0.0.1:8000/mcp",
    MARKET_DATA_MCP_TOKEN: "test-token",
    INVEST_AGENT_MCP_QSSE_ENABLED: "true",
    QSSE_MCP_URL: "http://127.0.0.1:22648/mcp",
    QSSE_MCP_TOKEN: "quant-token",
  };
  const resolved = listActivatedExternalMcps(env);
  assert.deepEqual(resolved.map((item) => item.id).sort(), ["market-data-tool", "qsse-qlib"]);
  assert.equal(resolved.find((item) => item.id === "market-data-tool")?.headers.Authorization, "Bearer test-token");
  assert.ok(resolved.find((item) => item.id === "market-data-tool")?.sessionKinds.includes("scheduled-read"));
  // 常规定时任务不接 qsse（不占回测并发）；选股任务走独立的 scheduled-screen 会话。
  assert.ok(!resolved.find((item) => item.id === "qsse-qlib")?.sessionKinds.includes("scheduled-read"));
  assert.ok(resolved.find((item) => item.id === "qsse-qlib")?.sessionKinds.includes("scheduled-screen"));
  assert.ok(resolved.find((item) => item.id === "market-data-tool")?.sessionKinds.includes("scheduled-screen"));
});

const ACTIVATED_ENV = {
  INVEST_AGENT_MCP_MARKET_DATA_ENABLED: "true",
  MARKET_DATA_MCP_URL: "http://127.0.0.1:8000/mcp",
  MARKET_DATA_MCP_TOKEN: "test-token",
  INVEST_AGENT_MCP_QSSE_ENABLED: "true",
  QSSE_MCP_URL: "http://127.0.0.1:22648/mcp",
  QSSE_MCP_TOKEN: "quant-token",
};

function writeOverride(serverId: string, enabled: number): void {
  sqlite
    .prepare("INSERT INTO mcp_server_overrides (server_id, enabled, reason, updated_at) VALUES (?, ?, ?, ?)")
    .run(serverId, enabled, "test", new Date().toISOString());
}

function clearOverrides(): void {
  sqlite.prepare("DELETE FROM mcp_server_overrides").run();
}

test("session tool set honors a disable override written by the control plane", (t) => {
  initDb();
  clearOverrides();
  t.after(clearOverrides);
  assert.deepEqual(listActivatedExternalMcps(ACTIVATED_ENV).map((item) => item.id).sort(), ["market-data-tool", "qsse-qlib"]);
  writeOverride("market-data-tool", 0);
  assert.deepEqual(listActivatedExternalMcps(ACTIVATED_ENV).map((item) => item.id), ["qsse-qlib"]);
});

test("an enable override does not activate a server that env left inactive", (t) => {
  initDb();
  clearOverrides();
  t.after(clearOverrides);
  writeOverride("market-data-tool", 1);
  assert.deepEqual(listActivatedExternalMcps({}), []);
});

test("a registration failing validateRegistration is not assembled", async (t) => {
  const { buildMarketDataToolRegistration } = await import("../src/mcp/external-mcp-registrations.js");
  initDb();
  clearOverrides();
  t.after(clearOverrides);
  const leaking = { ...buildMarketDataToolRegistration(), transport: { kind: "http" as const, url: "<env:DB_PATH>", requiredEnvRefs: ["DB_PATH"] } };
  assert.deepEqual(listActivatedExternalMcps({ ...ACTIVATED_ENV, DB_PATH: "/tmp/x.db" }, [leaking]), []);
});

test("activation rules fail closed and match only the exact string \"true\"", async () => {
  const { buildExternalRegistrations, evaluateActivation } = await import("../src/mcp/external-mcp-registrations.js");
  const ref = `IA_TEST_ACTIVATION_${process.pid}_${Date.now()}`;
  assert.equal(evaluateActivation(undefined, { [ref]: "true" }), false, "no rule means inactive");
  for (const value of ["TRUE", "True", "1", "yes", "true ", ""]) {
    assert.equal(evaluateActivation({ kind: "env-any-of", refs: [ref] }, { [ref]: value }), false, `"${value}" must not activate`);
  }
  assert.equal(evaluateActivation({ kind: "env-any-of", refs: [ref] }, { [ref]: "true" }), true);
  assert.equal(evaluateActivation({ kind: "env-any-of", refs: [`${ref}_ABSENT`, ref] }, { [ref]: "true" }), true, "any one ref activates");
  assert.equal(evaluateActivation({ kind: "env-any-of", refs: [`${ref}_ABSENT`] }, { [ref]: "true" }), false);
  for (const registration of buildExternalRegistrations()) {
    assert.ok(registration.activateIf, `${registration.id} must declare an activation rule`);
  }
});

test("activated external servers never expose service scope env values", async () => {
  const { SERVICE_SCOPE_ENV_REFS, validateRegistration } = await import("../src/mcp/mcp-registry.js");
  const { buildMarketDataToolRegistration } = await import("../src/mcp/external-mcp-registrations.js");
  const secretValue = `scope-leak-${process.pid}-${Date.now()}`;
  const env = { ...ACTIVATED_ENV, DB_PATH: secretValue, WORKSPACE_ROOT: secretValue, INVEST_AGENT_SANDBOX_SECRET: secretValue };
  const resolved = listActivatedExternalMcps(env);
  assert.deepEqual(resolved.map((item) => item.id).sort(), ["market-data-tool", "qsse-qlib"]);
  assert.ok(!JSON.stringify(resolved).includes(secretValue), "no resolved server carries a service scope value");

  const base = buildMarketDataToolRegistration();
  for (const ref of SERVICE_SCOPE_ENV_REFS) {
    const leaking = { ...base, transport: { kind: "http" as const, url: `<env:${ref}>`, requiredEnvRefs: [ref] } };
    assert.match(validateRegistration(leaking) ?? "", /must not reference service scope env/, `${ref} must be rejected`);
  }
  const leakingHeader = {
    ...base,
    id: `leaky-${process.pid}-${Date.now()}`,
    transport: { kind: "http" as const, url: "http://127.0.0.1:8000/mcp", headers: [{ name: "Authorization", envRef: "INVEST_AGENT_SANDBOX_SECRET" }], requiredEnvRefs: ["INVEST_AGENT_SANDBOX_SECRET"] },
  };
  assert.deepEqual(listActivatedExternalMcps({ ...ACTIVATED_ENV, INVEST_AGENT_SANDBOX_SECRET: secretValue }, [leakingHeader]), []);
});

test("without an initialized database the env baseline is used", () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "invest-agent-external-mcp-nodb-"));
  try {
    const script = [
      'const loaded = await import(process.argv[1]);',
      'const { listActivatedExternalMcps } = loaded.listActivatedExternalMcps ?? loaded.default;',
      'console.log("IDS=" + listActivatedExternalMcps(process.env).map((item) => item.id).sort().join(","));',
    ].join("\n");
    const stdout = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script, pathToFileURL(path.join(process.cwd(), "src/mastra/external-mcp.ts")).href], {
      cwd: process.cwd(),
      env: { ...ACTIVATED_ENV, DB_PATH: path.join(tempRoot, "missing", "test.db") },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    assert.equal(stdout.trim().split("\n").at(-1), "IDS=market-data-tool,qsse-qlib");
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("external Mastra MCP fails closed when disabled or missing credentials", async () => {
  assert.deepEqual(listActivatedExternalMcps({}), []);
  assert.deepEqual(listActivatedExternalMcps({ INVEST_AGENT_MCP_MARKET_DATA_ENABLED: "true", MARKET_DATA_MCP_URL: "http://127.0.0.1:8000/mcp" }), []);
  const resolved = await resolveExternalMastraToolsets("interactive", {});
  assert.deepEqual(resolved.toolsets, {});
  await resolved.disconnect();
});
