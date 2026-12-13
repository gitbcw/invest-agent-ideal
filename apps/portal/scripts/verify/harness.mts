/**
 * Portal 界面验证框架：起一份隔离的 Portal，按场景用真实操作驱动页面，逐步截图并生成取证报告。
 *
 *   npx tsx scripts/verify/index.mts                    跑全部场景
 *   npx tsx scripts/verify/index.mts login chat         只跑指定场景
 *   npx tsx scripts/verify/index.mts --check-coverage   只检查每个页面路由都有场景登记
 *
 * 环境：每次运行新建临时目录放数据库与构建产物，Portal、Relay 各占一个空闲端口，模拟连接器独立进程；
 * 只有 scripts/seed.ts 建的两个测试账号。跑完全部停掉、临时目录删除。报告写到仓库 .tmp/verify-portal/。
 *
 * 取证标准（场景作者必须遵守）：
 * - 走真实用户路径：点击、输入、刷新、地址栏跳转。eval 只用来事后读状态，不得调用应用内部函数。
 * - “页面能打开”不算通过：要等内容的加载状态结束，再断言用户看得到的东西。
 * - 每个功能至少覆盖：有数据、空数据或出错、操作后的持久结果（刷新后仍在）。
 * - 验不了的就判未通过并写明原因，不要放水。
 */
import "node:process";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";

const portalRoot = path.resolve(import.meta.dirname, "../..");
export const TEST_USER = { username: "primary", password: "User@2026" };

export type Step = { no: number; title: string; action: string; expect: string; pass: boolean; observed: string; shot: string };
export type Verdict = { pass: boolean; observed: string };
export type Ctx = {
  /** 隔离实例的地址，如 http://127.0.0.1:31xxx。 */
  base: string;
  /** 当前环境使用的登录账号。 */
  user: { username: string; password: string };
  /** 新开一个浏览器环境（没有登录状态）；之后 ctx.page() 取其中的页面。用完 ctx.dispose(context)。 */
  newContext: (viewport?: { width: number; height: number }) => Promise<BrowserContext>;
  page: (context: BrowserContext) => Promise<Page>;
  dispose: (context: BrowserContext) => Promise<void>;
  /** 用测试账号走登录页登录。 */
  login: (page: Page) => Promise<void>;
  /** 登录后直接打开某个路由（等页面加载完，再留出轮询时间）。 */
  open: (page: Page, route: string) => Promise<void>;
  /** 页面可见文字，压成一行。 */
  text: (page: Page) => Promise<string>;
  /** 等某个“加载中”提示消失，最多等 timeoutMs；返回是否已消失。 */
  waitLoaded: (page: Page, loadingText: string | RegExp, timeoutMs?: number) => Promise<boolean>;
  /** 记一步取证：run 返回是否通过与实际看到什么；对 page 截图。 */
  step: (page: Page, title: string, action: string, expect: string, run: () => Promise<Verdict>) => Promise<void>;
  /** 截图到报告目录并返回相对路径。 */
  shot: (page: Page) => Promise<string>;
  /** 取走到目前为止的失败请求与页面脚本错误（去重），取走后清零。 */
  takeProblems: () => { failedRequests: string[]; scriptErrors: string[] };
  /** 取走到目前为止的步骤（一个场景跑完后调用），取走后从第 1 步重新计数。 */
  takeSteps: () => Step[];
};
export type Scenario = {
  /** 区域名，同时是命令行参数与报告目录名。 */
  area: string;
  title: string;
  /** 本场景验证的页面路由（与 src/app 下的 page.tsx 对应）。 */
  routes: string[];
  /** 只能人工验证的路由及原因；这些路由不要求被场景的 routes 覆盖。 */
  manual?: Record<string, string>;
  run: (ctx: Ctx) => Promise<void>;
};

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

async function waitHttp(url: string, timeoutMs: number) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      if ((await fetch(url)).ok) return true;
    } catch {
      // 还没起来
    }
    await sleep(500);
  }
  return false;
}

type Worker = ChildProcess & { done: Promise<string>; output: () => string };

function spawnNode(args: string[], env: NodeJS.ProcessEnv): Worker {
  const child = spawn(process.execPath, ["--import", "tsx", ...args], { cwd: portalRoot, env, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  child.stdout.on("data", (chunk: Buffer) => { log += chunk; });
  child.stderr.on("data", (chunk: Buffer) => { log += chunk; });
  const done = new Promise<string>((resolve) => child.on("exit", () => resolve(log)));
  return Object.assign(child, { done, output: () => log });
}

/** 起隔离环境并通过 doctor：任一项不满足就抛错，不让场景在坏环境里取证。 */
export async function startEnv(outDir: string): Promise<{ ctx: Ctx; stop: () => Promise<void> }> {
  const runDir = mkdtempSync(path.join(tmpdir(), "portal-verify-"));
  const port = await freePort();
  const relayPort = await freePort();
  if (relayPort === port) throw new Error("没取到两个不同的空闲端口");
  const env = {
    ...process.env,
    NODE_ENV: "development",
    PORTAL_PORT: String(port),
    PORTAL_RELAY_PORT: String(relayPort),
    PORTAL_DB_PATH: path.join(runDir, "portal.db"),
    PORTAL_NEXT_DIST_DIR: `.next-verify-${port}`,
  };
  const workers: Worker[] = [];
  // Next 启动时会改写这两个文件（把构建目录的类型声明加进 tsconfig）。隔离实例不该在工作树上留痕迹：
  // 启动前记下原内容，停掉后原样写回。
  // next-env.d.ts 内容固定，启动前记下原内容，停掉后原样写回。
  const nextEnvFile = path.join(portalRoot, "next-env.d.ts");
  const nextEnvContent = existsSync(nextEnvFile) ? readFileSync(nextEnvFile) : null;
  const run = (name: string, args: string[]) => {
    const worker = spawnNode(args, env);
    workers.push(worker);
    void worker.done.then((text) => writeFileSync(path.join(runDir, `${name}.log`), text));
    return worker;
  };
  const stop = async () => {
    for (const worker of workers) worker.kill();
    await Promise.allSettled(workers.map((worker) => worker.done));
    // 留一份运行日志在报告目录：排查“页面在等哪个命令”时看 _logs/mock.log。
    const logDir = path.join(outDir, "_logs");
    mkdirSync(logDir, { recursive: true });
    for (const name of readdirSync(runDir).filter((entry) => entry.endsWith(".log"))) {
      writeFileSync(path.join(logDir, name), readFileSync(path.join(runDir, name)));
    }
    rmSync(runDir, { recursive: true, force: true });
    rmSync(path.join(portalRoot, env.PORTAL_NEXT_DIST_DIR), { recursive: true, force: true });
    // tsconfig.json 只摘掉本次实例的那一条 include（".next-verify-<端口>/types/**/*.ts"）。
    // 不整体写回启动前的内容：多份实例同时运行时会互相覆盖，把别人加的条目留下来。
    const tsconfigFile = path.join(portalRoot, "tsconfig.json");
    if (existsSync(tsconfigFile)) {
      const entry = `"${env.PORTAL_NEXT_DIST_DIR}/types/**/*.ts"`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const text = readFileSync(tsconfigFile, "utf8");
      const cleaned = text.replace(new RegExp(`,\\s*${entry}|${entry},\\s*`), "");
      if (cleaned !== text) writeFileSync(tsconfigFile, cleaned);
    }
    if (nextEnvContent === null) {
      if (existsSync(nextEnvFile)) unlinkSync(nextEnvFile);
    } else if (!existsSync(nextEnvFile) || !readFileSync(nextEnvFile).equals(nextEnvContent)) {
      writeFileSync(nextEnvFile, nextEnvContent);
    }
  };

  await run("seed", ["scripts/seed.ts"]).done;
  void run("portal", ["server.ts"]);
  const base = `http://127.0.0.1:${port}`;
  if (!(await waitHttp(`${base}/api/health`, 120_000))) {
    workers.forEach((worker) => worker.kill());
    await Promise.allSettled(workers.map((worker) => worker.done));
    rmSync(runDir, { recursive: true, force: true });
    throw new Error("Portal 没有在 120 秒内启动");
  }
  const mock = run("mock", ["scripts/start-mock-connector.ts"]);
  // doctor：模拟连接器必须已连上 Relay，否则依赖它的页面会全部挂到超时。
  let connected = false;
  for (let i = 0; i < 40 && !connected; i++) {
    connected = mock.exitCode === null && /connected|registered/i.test(mock.output());
    if (!connected) await sleep(500);
  }
  if (!connected) {
    const reason = mock.output().slice(-400);
    await stop();
    throw new Error(`模拟连接器没有连上 Relay：${reason}`);
  }

  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const ctx = await createBrowserCtx(base, TEST_USER, outDir, browser);
  return {
    ctx,
    stop: async () => {
      await browser.close().catch(() => undefined);
      await stop();
    },
  };
}

async function createBrowserCtx(
  base: string,
  user: { username: string; password: string },
  outDir: string,
  browser: Awaited<ReturnType<typeof chromium.launch>>,
): Promise<Ctx> {
  let steps: Step[] = [];
  const problems = { failedRequests: new Set<string>(), scriptErrors: new Set<string>() };
  const newContext: Ctx["newContext"] = async (viewport = { width: 1440, height: 900 }) => {
    const context = await browser.newContext({ viewport });
    context.setDefaultTimeout(20_000);
    context.on("response", (response) => {
      if (response.status() >= 400) problems.failedRequests.add(`${response.status()} ${new URL(response.url()).pathname}`);
    });
    context.on("page", (page) => page.on("pageerror", (error) => problems.scriptErrors.add(error.message.slice(0, 300))));
    return context;
  };
  const shot = async (page: Page) => {
    await sleep(600);
    const file = `shots/${String(steps.length + 1).padStart(2, "0")}.png`;
    mkdirSync(path.join(outDir, "shots"), { recursive: true });
    await page.screenshot({ path: path.join(outDir, file) }).catch(() => undefined);
    return file;
  };
  return {
    base,
    user,
    newContext,
    page: async (context) => context.newPage(),
    dispose: (context) => context.close(),
    login: async (page) => {
      await page.goto(`${base}/login`, { waitUntil: "load" });
      await page.locator("input").nth(0).fill(user.username);
      await page.locator('input[type="password"]').first().fill(user.password);
      await page.locator('button[type="submit"]').first().click();
      await page.waitForURL((url) => !url.pathname.startsWith("/login"));
    },
    open: async (page, route) => {
      await page.goto(`${base}${route}`, { waitUntil: "load" });
      // 登录后的页面会持续轮询，等不到“网络空闲”，只留固定时间给首屏请求。
      await sleep(2500);
    },
    text: (page) => page.locator("body").innerText().then((text) => text.replace(/\s+/g, " ").trim()),
    waitLoaded: async (page, loadingText, timeoutMs = 15_000) => {
      const loading = page.getByText(loadingText);
      for (let i = 0; i < Math.ceil(timeoutMs / 1000); i++) {
        if ((await loading.count()) === 0) return true;
        await sleep(1000);
      }
      return false;
    },
    shot,
    takeProblems: () => {
      const taken = { failedRequests: [...problems.failedRequests], scriptErrors: [...problems.scriptErrors] };
      problems.failedRequests.clear();
      problems.scriptErrors.clear();
      return taken;
    },
    takeSteps: () => {
      const taken = steps;
      steps = [];
      return taken;
    },
    step: async (page, title, action, expect, run) => {
      let result: Verdict;
      try {
        result = await run();
      } catch (error) {
        result = { pass: false, observed: `执行失败：${String((error as Error).message).split("\n")[0]}` };
      }
      const file = page.isClosed() ? "" : await shot(page);
      steps.push({ no: steps.length + 1, title, action, expect, ...result, shot: file });
      console.log(`${result.pass ? "PASS" : "FAIL"} ${steps.length}. ${title}: ${result.observed}`);
    },
  };
}

/** 连接已运行的本机 Portal；只接管浏览器，不启动或停止 Portal、Relay、运行时和连接器。 */
export async function attachEnv(input: {
  base: string;
  user: string;
  password: string;
  outDir: string;
}): Promise<{ ctx: Ctx; stop: () => Promise<void> }> {
  const url = new URL(input.base);
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const loopback = hostname === "localhost" || hostname === "::1" || /^127(?:\.\d{1,3}){3}$/.test(hostname);
  if (url.protocol !== "http:" || !loopback) throw new Error("真实验收只允许 loopback HTTP 地址（localhost、127.0.0.0/8 或 ::1）");
  if (url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) {
    throw new Error("PORTAL_ACCEPTANCE_BASE 只能包含 loopback HTTP 源，不能带账号、路径、查询或片段");
  }
  const base = url.origin;
  if (!(await waitHttp(`${base}/api/health`, 30_000))) throw new Error("本机 Portal 的 /api/health 在 30 秒内未就绪");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const ctx = await createBrowserCtx(base, { username: input.user, password: input.password }, input.outDir, browser);
  return { ctx, stop: () => browser.close().catch(() => undefined) };
}

const esc = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** 把场景的步骤写成本次运行的报告页，返回通过数与总数。 */
export function writeSection(outDir: string, input: {
  scenario: Scenario;
  steps: Step[];
  failedRequests: string[];
  scriptErrors: string[];
  environment?: { summary: string; detail: string };
}): { passed: number; total: number } {
  const { scenario, steps, failedRequests, scriptErrors } = input;
  const environment = input.environment ?? {
    summary: "隔离实例，只有测试账号，数据来自模拟连接器",
    detail: "隔离实例没有配置真实运行时，直连运行时的接口（/api/onboarding/*、/api/wechat/binding* 等）会返回 502，属预期；未登录时的 401 也属预期。其余失败要能解释。",
  };
  const passed = steps.filter((step) => step.pass).length;
  const manual = Object.entries(scenario.manual ?? {});
  const html = `<!doctype html><html lang="zh"><meta charset="utf-8"><title>${esc(scenario.title)} · 界面验证取证</title>
<style>
body{font-family:-apple-system,"PingFang SC",sans-serif;max-width:980px;margin:32px auto;padding:0 20px;color:#1a1a1a;line-height:1.6}
h1{font-size:22px}h2{font-size:17px;margin-top:36px;border-top:1px solid #ddd;padding-top:20px}
.card{border:1px solid #ddd;border-radius:8px;padding:16px 20px;margin:14px 0;display:grid;grid-template-columns:1fr 460px;gap:20px;align-items:start}
.badge{display:inline-block;padding:2px 10px;border-radius:999px;font-size:13px;font-weight:600;color:#fff}
.ok{background:#1a7f37}.bad{background:#c62828}
dt{color:#777;font-size:13px}dd{margin:0 0 6px}
img{width:100%;border:1px solid #ccc;border-radius:4px}
summary{cursor:pointer;color:#555}table{border-collapse:collapse}td{padding:2px 12px 2px 0;vertical-align:top}
code{background:#f3f3f3;padding:1px 4px;border-radius:3px}
</style>
<h1>${esc(scenario.title)} · 界面验证取证</h1>
<p>结论：<span class="badge ${passed === steps.length ? "ok" : "bad"}">${passed}/${steps.length} 项通过</span>
　区域：<code>${esc(scenario.area)}</code>　环境：${esc(environment.summary)}；页面 1440×900；真实点击与输入，没有调用应用内部函数。</p>
<p>覆盖的页面路由：${scenario.routes.map((route) => `<code>${esc(route)}</code>`).join(" ")}
${manual.length ? `<br>只能人工验证：${manual.map(([route, reason]) => `<code>${esc(route)}</code>（${esc(reason)}）`).join("；")}` : ""}</p>

<h2>怎么读这份报告</h2>
<p>每一项是一次“像用户那样操作”。左边是做了什么、应该看到什么、实际看到什么，右边是操作后的截图。评审时判断两件事：<b>“应该看到”写得对不对</b>（产品口径），<b>截图里是不是这个样子</b>。</p>

<h2>本次验证的内容</h2>
<table>${steps.map((s) => `<tr><td>${s.no}</td><td>${esc(s.title)}</td><td><span class="badge ${s.pass ? "ok" : "bad"}">${s.pass ? "通过" : "未通过"}</span></td><td>${esc(s.observed).slice(0, 140)}</td></tr>`).join("")}</table>

<h2>逐步取证</h2>
${steps.map((s) => `<div class="card"><div>
<big>${s.no}. ${esc(s.title)}　<span class="badge ${s.pass ? "ok" : "bad"}">${s.pass ? "通过" : "未通过"}</span></big>
<dl><dt>操作（用户视角）</dt><dd>${esc(s.action)}</dd>
<dt>应该看到</dt><dd>${esc(s.expect)}</dd>
<dt>实际看到</dt><dd>${esc(s.observed)}</dd></dl></div>
${s.shot ? `<img src="${s.shot}" alt="${esc(s.title)}">` : "<p style='color:#888'>（没有截图）</p>"}</div>`).join("")}

<h2>补充</h2>
<p style="color:#888;font-size:13px">环境说明：${esc(environment.detail)}</p>
<details open><summary>返回失败的请求（去重）</summary><p>${failedRequests.map(esc).join("<br>") || "无"}</p></details>
<details open><summary>页面脚本自身抛出的错误（应为 0 条）</summary><p>${scriptErrors.map(esc).join("<br>") || "无"}</p></details>
</html>`;
  writeFileSync(path.join(outDir, "report.html"), html);
  writeFileSync(path.join(outDir, "steps.json"), JSON.stringify({ ...scenario, run: undefined, passed, total: steps.length, steps, failedRequests, scriptErrors, environment }, null, 2));
  return { passed, total: steps.length };
}
