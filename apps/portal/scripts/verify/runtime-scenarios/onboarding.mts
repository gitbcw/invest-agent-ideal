import { existsSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import type { Page } from "playwright-core";
import { sleep, type Scenario } from "../harness.mts";

const portalRoot = path.resolve(import.meta.dirname, "../../..");
const repositoryRoot = path.resolve(portalRoot, "../..");

function resolveLocalDb(raw: string | undefined): { path?: string; error?: string } {
  if (!raw?.trim()) return { error: "未提供 PORTAL_ACCEPTANCE_DB；真实初始化必须只读回读数据库，不能跳过" };
  try {
    const candidate = path.resolve(raw);
    if (!existsSync(candidate) || !statSync(candidate).isFile()) return { error: `数据库文件不存在或不是普通文件：${candidate}` };
    const resolved = realpathSync(candidate);
    const allowed = [tmpdir(), path.join(repositoryRoot, ".tmp"), path.join(repositoryRoot, "data/mastra-portal-local")]
      .filter((root) => existsSync(root))
      .map((root) => realpathSync(root));
    if (!allowed.some((root) => resolved.startsWith(`${root}${path.sep}`))) {
      return { error: "PORTAL_ACCEPTANCE_DB 只允许系统临时目录、仓库 .tmp 或 data/mastra-portal-local 下的本地隔离库" };
    }
    return { path: resolved };
  } catch (error) {
    return { error: `数据库路径校验失败：${(error as Error).message}` };
  }
}

async function sessionInstanceId(page: Page, username: string): Promise<string> {
  for (const cookie of await page.context().cookies()) {
    const part = cookie.value.split(".")[1];
    if (!part) continue;
    try {
      const payload = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as { username?: string; instanceId?: string };
      if (payload.username === username && payload.instanceId) return payload.instanceId;
    } catch {
      // 非会话 Cookie。
    }
  }
  throw new Error("无法从当前浏览器会话确定 instanceId，不能安全定位该账号的数据库投影");
}

function assets(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item)) : [];
}

export function onboardingScenario(dbPath?: string): Scenario {
  return {
    area: "onboarding",
    title: "真实本地实例 · 初始化向导",
    routes: ["/login", "/onboarding", "/chat"],
    async run(ctx) {
      const context = await ctx.newContext();
      const page = await ctx.page(context);
      const localDb = resolveLocalDb(dbPath);
      let initialized = false;
      try {
        await ctx.step(page, "数据库回读是必选项", "检查 PORTAL_ACCEPTANCE_DB", "提供本地隔离运行时 SQLite 库；缺失或越出允许目录都判未通过", async () => ({
          pass: Boolean(localDb.path),
          observed: localDb.path ? `只读回读库：${localDb.path}` : localDb.error!,
        }));

        await ctx.step(page, "未初始化账号登录后自动进入向导", `使用传入账号 ${ctx.user.username} 登录`, "登录落到 /onboarding，显示第 1 步；若账号已初始化则本次验收明确失败", async () => {
          await ctx.login(page);
          await sleep(2500);
          const pathname = new URL(page.url()).pathname;
          const heading = await page.getByRole("heading", { name: "第 1 步 · 你的投资风格" }).count();
          initialized = pathname === "/onboarding" && heading === 1;
          return {
            pass: initialized,
            observed: initialized ? "已到 /onboarding 第 1 步" : `落到 ${pathname}；请换一个未初始化的本地临时账号，不能复用已初始化账号`,
          };
        });

        await ctx.step(page, "走真实四步并提交持仓与观察名单", "第 1 步保留默认风格；第 2 步填贵州茅台 600519、宁德时代 300750 观察；第 3 步保留默认提醒；第 4 步不绑定微信，点完成", "提交真实运行时后进入 /chat，不停在向导或错误页", async () => {
          if (!initialized) return { pass: false, observed: "前置不足：登录后未进入未初始化向导，未提交任何数据" };
          await page.getByRole("button", { name: "下一步", exact: true }).click();
          await page.getByRole("heading", { name: "第 2 步 · 现在持有或关注的（可跳过）" }).waitFor();
          const portfolio = page.getByPlaceholder(/贵州茅台 600519/);
          await portfolio.fill("贵州茅台 600519\n宁德时代 300750 观察");
          if (!(await portfolio.inputValue()).includes("300750 观察")) throw new Error("持仓与观察文本未填入");
          await page.getByRole("button", { name: "下一步", exact: true }).click();
          await page.getByRole("heading", { name: "第 3 步 · 推送与提醒" }).waitFor();
          await page.getByRole("button", { name: "下一步", exact: true }).click();
          await page.getByRole("heading", { name: "第 4 步 · 绑定微信（可选）" }).waitFor();
          await page.getByRole("button", { name: "完成", exact: true }).click();
          await page.waitForURL((url) => url.pathname === "/chat", { timeout: 120_000 });
          await page.getByPlaceholder("给投资助手发送消息").waitFor({ timeout: 30_000 });
          return { pass: true, observed: "四步已提交，真实运行时接受数据并进入 /chat" };
        });

        await ctx.step(page, "只读回读运行时投影", "用 better-sqlite3 readonly 查询当前会话 instanceId 对应的 mastra_portfolio_states 与 mastra_runtime_preferences", "贵州茅台 600519 在 holdings；宁德时代 300750 在 watchlist 且不在 holdings；onboardingState.completed_at 有有效时间", async () => {
          if (!localDb.path) return { pass: false, observed: localDb.error! };
          const instanceId = await sessionInstanceId(page, ctx.user.username);
          const db = new Database(localDb.path, { readonly: true, fileMustExist: true });
          try {
            const portfolioRow = db.prepare("SELECT portfolio_json AS value FROM mastra_portfolio_states WHERE instance_id=? LIMIT 1").get(instanceId) as { value?: string } | undefined;
            const preferenceRow = db.prepare("SELECT preferences_json AS value FROM mastra_runtime_preferences WHERE instance_id=? LIMIT 1").get(instanceId) as { value?: string } | undefined;
            if (!portfolioRow?.value || !preferenceRow?.value) {
              return { pass: false, observed: `instanceId=${instanceId}；portfolio 行=${Boolean(portfolioRow)}，preferences 行=${Boolean(preferenceRow)}；若 Portal 账号与运行时实例未正确绑定应判失败` };
            }
            const portfolio = JSON.parse(portfolioRow.value) as Record<string, unknown>;
            const preferences = JSON.parse(preferenceRow.value) as Record<string, unknown>;
            const holdings = assets(portfolio.holdings);
            const watchlist = assets(portfolio.watchlist);
            const holding = holdings.find((item) => item.code === "600519" && item.name === "贵州茅台");
            const watch = watchlist.find((item) => item.code === "300750" && item.name === "宁德时代");
            const watchNotHeld = !holdings.some((item) => item.code === "300750");
            const onboarding = preferences.onboardingState;
            const completedAt = onboarding && typeof onboarding === "object" && !Array.isArray(onboarding)
              ? (onboarding as Record<string, unknown>).completed_at
              : undefined;
            const completed = typeof completedAt === "string" && Number.isFinite(Date.parse(completedAt));
            const pass = Boolean(holding && watch && watchNotHeld && completed);
            return {
              pass,
              observed: `instanceId=${instanceId}；600519 持仓=${Boolean(holding)}；300750 观察=${Boolean(watch)}，不在持仓=${watchNotHeld}；completed_at=${typeof completedAt === "string" ? completedAt : "缺失或无效"}`,
            };
          } finally {
            db.close();
          }
        });

        await ctx.step(page, "刷新并真正重新登录后不再进入向导", "先刷新 /chat，再清除当前浏览器会话 Cookie，重新用传入账号登录", "刷新仍在 /chat；重新登录也到 /chat，不再进入 /onboarding", async () => {
          await page.reload({ waitUntil: "load" });
          await sleep(2500);
          const refreshed = new URL(page.url()).pathname;
          await context.clearCookies();
          await ctx.login(page);
          await sleep(2500);
          const reauthenticated = new URL(page.url()).pathname;
          return {
            pass: refreshed === "/chat" && reauthenticated === "/chat",
            observed: `刷新后 ${refreshed}；清除会话并重新登录后 ${reauthenticated}`,
          };
        });
      } finally {
        await ctx.dispose(context);
      }
    },
  };
}
