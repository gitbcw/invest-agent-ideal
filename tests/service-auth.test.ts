import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { before, after, test } from "node:test";
import { promisify } from "node:util";

process.env.NODE_ENV = "test";
process.env.WORKSPACE_BACKEND = "mastra";
const token = `service-auth-token-${process.pid}-${Date.now()}-${"x".repeat(8)}`;
process.env.INVEST_AGENT_API_TOKEN = token;

const execFileAsync = promisify(execFile);
const strongToken = "s".repeat(40);
const placeholderToken = `replace_with_${"p".repeat(40)}`;
const tempRoot = mkdtempSync(path.join(os.tmpdir(), "invest-agent-service-auth-"));

let auth: typeof import("../src/lib/service-auth.js");
before(async () => {
  auth = await import("../src/lib/service-auth.js");
});
after(() => {
  rmSync(tempRoot, { recursive: true, force: true });
});

const basic = (username: string, password: string) => `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;

// 服务令牌是所有本地接口的总闸。这里逐条固定它的判断：把判断改反，这里会变红。
test("服务令牌的三种带法：Bearer、Basic（用户名必须是 invest-agent）、自定义请求头", () => {
  assert.equal(auth.hasServiceApiAuthorization({ authorization: `Bearer ${token}` }), true);
  assert.equal(auth.hasServiceApiAuthorization({ authorization: `bearer ${token}` }), true, "scheme 不区分大小写");
  assert.equal(auth.hasServiceApiAuthorization({ authorization: basic("invest-agent", token) }), true);
  assert.equal(auth.hasServiceApiAuthorization({ authorization: `Bearer ${token}`, "x-invest-agent-token": "ignored-when-authorization-present" }), true, "先看 authorization");
  assert.equal(auth.hasServiceApiAuthorization({ "x-invest-agent-token": token }), true);
  assert.equal(auth.hasServiceApiAuthorization({ "x-invest-agent-token": [token] }), true, "重复出现的请求头取第一个");
});

test("服务令牌不对就不算授权：错令牌、错用户名、长度不同（不抛错）、空值", () => {
  assert.equal(auth.hasServiceApiAuthorization({}), false);
  assert.equal(auth.hasServiceApiAuthorization({ authorization: "" }), false);
  assert.equal(auth.hasServiceApiAuthorization({ authorization: "Bearer" }), false, "没有令牌值");
  assert.equal(auth.hasServiceApiAuthorization({ authorization: `Bearer ${token.slice(0, -1)}y` }), false, "同长度但内容不同");
  assert.equal(auth.hasServiceApiAuthorization({ authorization: `Bearer ${token.slice(0, 10)}` }), false, "长度不同直接判否，不进入恒时比较");
  assert.equal(auth.hasServiceApiAuthorization({ authorization: `Bearer ${token}extra` }), false);
  assert.equal(auth.hasServiceApiAuthorization({ authorization: basic("someone-else", token) }), false, "Basic 的用户名不对");
  assert.equal(auth.hasServiceApiAuthorization({ authorization: `Basic ${Buffer.from("no-colon").toString("base64")}` }), false, "Basic 里没有冒号");
  assert.equal(auth.hasServiceApiAuthorization({ "x-invest-agent-token": "wrong-token" }), false);
  assert.equal(auth.hasServiceApiAuthorization({ "x-invest-agent-token": "" }), false);
});

test("公开路径只有名单里的几个，其余一律要求服务鉴权", () => {
  for (const url of ["/health", "/health?probe=1", "/.well-known/agent.json", "/dashboard", "/admin/weixin", "/api/platform/auth/login"]) {
    assert.equal(auth.isPublicServicePath(url), true, url);
  }
  for (const url of ["/api/platform/audit", "/api/platform/auth/me", "/healthz", "/dashboard/inner", "/api/platform/auth/login/extra"]) {
    assert.equal(auth.isPublicServicePath(url), false, url);
  }
});

// 令牌与配置在模块加载时读定，每种组合放在子进程里单独加载。
async function checkStartup(env: Record<string, string | undefined>) {
  // 从 -e 脚本动态导入 TypeScript 模块时，tsx 把模块挂在 default 上（与 mastra-service-owned-read-adapter 的写法一致）。
  const script = 'const { assertServiceAuthConfiguration } = (await import("./src/lib/service-auth.ts")).default; assertServiceAuthConfiguration();';
  const childEnv: NodeJS.ProcessEnv = { ...process.env, INVEST_AGENT_API_TOKEN_FILE: path.join(tempRoot, ".service-api-token") };
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) delete childEnv[name];
    else childEnv[name] = value;
  }
  try {
    await execFileAsync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { cwd: process.cwd(), env: childEnv });
    return "通过";
  } catch (error) {
    const stderr = String((error as { stderr?: string }).stderr ?? "");
    return /Error: ([A-Z_]+)/.exec(stderr)?.[1] ?? stderr.slice(-300);
  }
}

test("生产环境启动检查：令牌缺失、过短、占位值都拒绝启动", async () => {
  const secret = { PLATFORM_ANONYMIZATION_SECRET: "anonymization-secret-for-service-auth-test" };
  assert.equal(await checkStartup({ NODE_ENV: "production", INVEST_AGENT_API_TOKEN: undefined, ...secret }), "INVEST_AGENT_API_TOKEN_REQUIRED_IN_PRODUCTION");
  assert.equal(await checkStartup({ NODE_ENV: "production", INVEST_AGENT_API_TOKEN: "too-short", ...secret }), "INVEST_AGENT_API_TOKEN_REQUIRED_IN_PRODUCTION");
  assert.equal(await checkStartup({ NODE_ENV: "production", INVEST_AGENT_API_TOKEN: placeholderToken, ...secret }), "INVEST_AGENT_API_TOKEN_REQUIRED_IN_PRODUCTION", "占位值不算配置了令牌");
  assert.equal(await checkStartup({ NODE_ENV: "production", INVEST_AGENT_API_TOKEN: "t".repeat(31), ...secret }), "INVEST_AGENT_API_TOKEN_REQUIRED_IN_PRODUCTION", "31 位不够");
  assert.equal(await checkStartup({ NODE_ENV: "production", INVEST_AGENT_API_TOKEN: "t".repeat(32), ...secret }), "通过", "刚好 32 位可以");
  assert.equal(await checkStartup({ NODE_ENV: "production", INVEST_AGENT_API_TOKEN: strongToken, PLATFORM_ANONYMIZATION_SECRET: undefined }), "PLATFORM_ANONYMIZATION_SECRET_REQUIRED_IN_PRODUCTION");
  assert.equal(await checkStartup({ NODE_ENV: "production", INVEST_AGENT_API_TOKEN: strongToken, ...secret }), "通过");
});

test("非生产环境不强制这两项", async () => {
  assert.equal(await checkStartup({ NODE_ENV: "development", INVEST_AGENT_API_TOKEN: undefined, PLATFORM_ANONYMIZATION_SECRET: undefined }), "通过");
  assert.ok(existsSync(path.join(tempRoot, ".service-api-token")), "开发环境没配令牌时，在指定的文件位置生成并保存本地令牌");
  assert.equal(await checkStartup({ NODE_ENV: "test", INVEST_AGENT_API_TOKEN: undefined, PLATFORM_ANONYMIZATION_SECRET: undefined }), "通过");
});
