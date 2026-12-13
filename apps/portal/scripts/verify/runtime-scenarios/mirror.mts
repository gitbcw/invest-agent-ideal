import type { Page } from "playwright-core";
import { sleep, type Ctx, type Scenario } from "../harness.mts";

const TASK_PREFIX = "Portal真实验收-";
const FOLLOW_UP = "请用一句话确认你已看到这次运行摘要；不要调用工具，也不要修改文件。";
const ATTENTION_PROMPT = "请分析这次任务失败的原因，并给出处理建议。";

const compact = (value: string) => value.replace(/\s+/g, " ").trim();

async function waitForReply(page: Page, timeoutMs: number): Promise<{ pass: boolean; observed: string }> {
  const thread = page.getByRole("main").last();
  const regenerate = thread.getByRole("button", { name: "重新生成", exact: true });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const text = await thread.innerText();
    const failed = text.includes("助手回复失败") || text.includes("发送失败");
    const settled = (await regenerate.count()) > 0;
    if (failed || settled) {
      const reply = await thread.locator("div.group.py-4").last().innerText();
      const mocked = /mock connector/i.test(text);
      return {
        pass: !failed && compact(reply).length > 0 && !mocked,
        observed: `真实助手回复已落定=${settled}；回复长度 ${compact(reply).length}；失败提示=${failed}；模拟回复=${mocked}`,
      };
    }
    await sleep(1000);
  }
  return { pass: false, observed: `等待真实回复 ${Math.round(timeoutMs / 1000)} 秒后仍未出现终态或可见失败` };
}

async function openTaskFromList(ctx: Ctx, page: Page, nameOrPrefix: string) {
  await ctx.open(page, "/automations");
  await page.getByLabel("搜索定时任务").fill(nameOrPrefix);
  await sleep(1200);
  const link = page.getByRole("link", { name: new RegExp(nameOrPrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) }).first();
  await link.waitFor({ state: "visible", timeout: 15_000 });
  await link.click();
  await page.waitForURL((url) => /^\/automations\/[^/]+$/.test(url.pathname) && url.pathname !== "/automations/new");
  await page.getByRole("button", { name: "立即运行一次", exact: true }).first().waitFor({ timeout: 30_000 });
}

export function mirrorScenario(modelTimeoutMs = 15 * 60_000): Scenario {
  return {
    area: "mirror",
    title: "真实本地实例 · 镜像链路",
    routes: ["/automations", "/automations/new", "/automations/[taskId]", "/automations/runs/[runId]", "/chat", "/attention"],
    async run(ctx) {
      const context = await ctx.newContext();
      const page = await ctx.page(context);
      page.on("dialog", (dialog) => void dialog.accept());
      let connected = false;
      let ownedTask = false;
      let taskRoute = "";
      let runSummary = "";
      let continuedRun = false;
      let attentionAvailable = false;
      let attentionChatReady = false;
      try {
        await ctx.step(page, "连接真实镜像并打开任务列表", `使用传入账号 ${ctx.user.username} 登录并打开 /automations`, "任务列表从真实连接器加载；若连接器离线或能力不足则明确失败", async () => {
          await ctx.login(page);
          await ctx.open(page, "/automations");
          const search = page.getByLabel("搜索定时任务");
          await search.waitFor({ timeout: 30_000 });
          const body = await ctx.text(page);
          connected = !/连接器离线|当前离线|mock connector/i.test(body) && !body.includes("找不到这个自动化内容");
          return {
            pass: connected,
            observed: connected ? "真实任务列表已加载" : `镜像前置不足：${body.slice(0, 240)}`,
          };
        });

        await ctx.step(page, "发现或创建验收前缀手动任务", `搜索 ${TASK_PREFIX}；没有则新建暂停任务，并关闭结果推送`, "只使用验收前缀任务；任务详情可立即手动运行，结果投递为不推送", async () => {
          if (!connected) return { pass: false, observed: "镜像前置不足：真实任务列表不可用，未创建任务" };
          await page.getByLabel("搜索定时任务").fill(TASK_PREFIX);
          await sleep(1200);
          const existing = page.getByRole("link", { name: new RegExp(TASK_PREFIX) }).first();
          let name = TASK_PREFIX;
          if ((await existing.count()) > 0) {
            name = (await existing.innerText()).split("\n")[0]?.trim() || TASK_PREFIX;
            await existing.click();
            await page.waitForURL((url) => /^\/automations\/[^/]+$/.test(url.pathname));
          } else {
            name = `${TASK_PREFIX}${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}`;
            await ctx.open(page, "/automations/new");
            await page.getByPlaceholder("例如：每周整理我的研究资料").fill(name);
            await page.getByPlaceholder("描述要处理什么、关注哪些规则，以及你希望看到什么结果。").fill("这是 Portal 真实本地验收。请只回复“真实手动任务已完成”，不要调用工具，不要修改文件、持仓、观察名单或任何投资数据。");
            const delivery = page.getByLabel("发送执行结果通知");
            if (await delivery.isChecked()) await delivery.uncheck();
            await page.getByRole("button", { name: "保存", exact: true }).click();
            await page.waitForURL((url) => url.pathname === "/automations");
            await openTaskFromList(ctx, page, name);
          }
          taskRoute = new URL(page.url()).pathname;
          ownedTask = true;
          await page.getByRole("button", { name: "立即运行一次", exact: true }).first().waitFor({ timeout: 30_000 });
          let body = await ctx.text(page);
          if (!body.includes("不推送")) {
            await page.getByRole("link", { name: "编辑", exact: true }).click();
            await page.waitForURL((url) => url.pathname === "/automations/new" && url.searchParams.has("edit"));
            const delivery = page.getByLabel("发送执行结果通知");
            if (await delivery.isChecked()) await delivery.uncheck();
            await page.getByRole("button", { name: "保存", exact: true }).click();
            await page.waitForURL((url) => url.pathname === "/automations");
            await openTaskFromList(ctx, page, name);
            taskRoute = new URL(page.url()).pathname;
            body = await ctx.text(page);
          }
          const pass = body.includes(name) && body.includes("不推送") && (await page.getByRole("button", { name: "立即运行一次", exact: true }).count()) > 0;
          return { pass, observed: `任务 ${name}；地址 ${taskRoute}；不推送=${body.includes("不推送")}；可立即运行=${pass}` };
        });

        await ctx.step(page, "立即运行并等待真实终态", `在验收任务详情点“立即运行一次”，按页面刷新等待最多 ${Math.round(modelTimeoutMs / 60_000)} 分钟`, "运行详情达到真实成功终态，完成时间已填，结果摘要不是“暂无摘要”；失败、取消或超时均判未通过", async () => {
          if (!ownedTask || !taskRoute) return { pass: false, observed: "前置不足：没有可运行的验收前缀任务" };
          await page.getByRole("button", { name: "立即运行一次", exact: true }).first().click();
          await page.waitForURL((url) => url.pathname.startsWith("/automations/runs/"), { timeout: 30_000 });
          const runRoute = new URL(page.url()).pathname;
          const deadline = Date.now() + modelTimeoutMs;
          let body = "";
          let terminal = false;
          let succeeded = false;
          while (Date.now() < deadline) {
            body = await ctx.text(page);
            const completion = await page.getByText("完成时间", { exact: true }).locator("xpath=..").innerText().catch(() => "");
            const labels = await Promise.all(["成功", "恢复后成功", "失败", "已跳过", "已取消"].map(async (label) => ({ label, count: await page.getByText(label, { exact: true }).count() })));
            terminal = !completion.includes("进行中") && labels.some((item) => item.count > 0);
            succeeded = labels.some((item) => (item.label === "成功" || item.label === "恢复后成功") && item.count > 0);
            if (terminal) break;
            await sleep(5000);
            await page.reload({ waitUntil: "load" });
          }
          if (terminal) {
            const resultTitle = (await page.getByText("运行未完成", { exact: true }).count()) > 0 ? "运行未完成" : "运行结果";
            runSummary = compact(await page.getByText(resultTitle, { exact: true }).locator("xpath=following-sibling::p[1]").innerText());
          }
          const pass = terminal && succeeded && Boolean(runSummary) && runSummary !== "暂无摘要";
          return {
            pass,
            observed: `运行 ${runRoute}；终态=${terminal}；成功=${succeeded}；摘要=${runSummary || "未取到"}${!terminal ? `；${Math.round(modelTimeoutMs / 1000)} 秒内未结束，最后页面：${body.slice(0, 180)}` : ""}`,
          };
        });

        await ctx.step(page, "运行详情在对话中继续并核对摘要", "在运行详情点“在对话中继续”", "进入 automation-continue- 专用会话，系统上下文包含刚才运行详情的同一份摘要或失败原因", async () => {
          if (!runSummary) return { pass: false, observed: "前置不足：真实运行没有可读摘要，未打开对话" };
          await page.getByRole("button", { name: "在对话中继续", exact: true }).click();
          await page.waitForURL((url) => url.pathname === "/chat" && Boolean(url.searchParams.get("conversationId")), { timeout: 30_000 });
          const conversationId = new URL(page.url()).searchParams.get("conversationId") ?? "";
          const thread = page.getByRole("main").last();
          const deadline = Date.now() + 30_000;
          let text = "";
          while (Date.now() < deadline) {
            text = compact(await thread.innerText());
            if (text.includes(runSummary)) break;
            await sleep(500);
          }
          continuedRun = conversationId.startsWith("automation-continue-") && text.includes(runSummary);
          return {
            pass: continuedRun,
            observed: `conversationId=${conversationId}；摘要一致=${text.includes(runSummary)}；会话文字：${text.slice(0, 220)}`,
          };
        });

        await ctx.step(page, "在运行会话发送后续消息并收到真实回复", "发送一条不再调用工具的后续问题，等待真实模型回复，最长 15 分钟", "后续用户消息保留在同一会话，出现非空、非失败的助手回复", async () => {
          if (!continuedRun) return { pass: false, observed: "前置不足：运行摘要未进入专用会话，未发送后续消息" };
          const composer = page.getByPlaceholder("给投资助手发送消息");
          await composer.fill(FOLLOW_UP);
          await composer.press("Enter");
          await page.getByRole("main").last().getByText(FOLLOW_UP, { exact: true }).waitFor({ timeout: 15_000 });
          return waitForReply(page, modelTimeoutMs);
        });

        await ctx.step(page, "发现开放待办但不处理待办本身", "打开 /attention，只查找带“在对话中继续”的开放卡片，不点关闭或已知悉", "至少有一条可分析的开放待办；没有则作为镜像前置不足明确失败", async () => {
          await ctx.open(page, "/attention");
          await ctx.waitLoaded(page, "加载待处理事项…", 30_000);
          const cards = page.getByRole("article").filter({ has: page.getByRole("button", { name: "在对话中继续", exact: true }) });
          attentionAvailable = (await cards.count()) > 0;
          const title = attentionAvailable ? compact(await cards.first().getByRole("heading").innerText()) : "";
          return {
            pass: attentionAvailable,
            observed: attentionAvailable ? `使用开放待办“${title}”；未关闭、未知悉` : "镜像前置不足：当前账号没有带对话入口的开放待办；不会制造失败任务或处理真实待办",
          };
        });

        await ctx.step(page, "开放待办进入专用会话并自动发送一次", "在开放待办卡片点“在对话中继续”", "进入 attention- 专用会话；autosend 从地址清除；自动发出固定分析请求，会话编号不被清空", async () => {
          if (!attentionAvailable) return { pass: false, observed: "镜像前置不足：没有开放待办，未创建待办会话" };
          const card = page.getByRole("article").filter({ has: page.getByRole("button", { name: "在对话中继续", exact: true }) }).first();
          await card.getByRole("button", { name: "在对话中继续", exact: true }).click();
          await page.waitForURL((url) => url.pathname === "/chat" && Boolean(url.searchParams.get("conversationId")), { timeout: 30_000 });
          const conversationId = new URL(page.url()).searchParams.get("conversationId") ?? "";
          await page.waitForURL((url) => !url.searchParams.has("autosend"), { timeout: 30_000 });
          const prompt = page.getByRole("main").last().getByText(ATTENTION_PROMPT, { exact: true });
          await prompt.waitFor({ timeout: 60_000 });
          const settledId = new URL(page.url()).searchParams.get("conversationId") ?? "";
          attentionChatReady = conversationId.startsWith("attention-") && settledId === conversationId && !new URL(page.url()).searchParams.has("autosend");
          return {
            pass: attentionChatReady,
            observed: `conversationId=${conversationId}；稳定后会话=${settledId || "已丢失"}；autosend 已清除=${!new URL(page.url()).searchParams.has("autosend")}；自动分析请求已显示=${(await prompt.count()) > 0}`,
          };
        });

        await ctx.step(page, "待办专用会话收到真实回复", "等待自动分析请求的真实模型回复，最长 15 分钟；不关闭待办", "同一专用会话出现非空、非失败的助手回复", async () => {
          if (!attentionChatReady) return { pass: false, observed: "前置不足：待办专用会话或 autosend 未成立，未等待回复" };
          return waitForReply(page, modelTimeoutMs);
        });
      } finally {
        await ctx.step(page, "清理本次验收任务", "只打开本次发现或创建的验收前缀任务并删除；不清理其它任务或真实待办", "验收前缀任务变为已删除；若没有成功接管任务则不执行删除", async () => {
          if (!ownedTask || !taskRoute) return { pass: true, observed: "没有成功发现或创建验收任务，无需清理" };
          await ctx.open(page, taskRoute);
          await page.getByRole("button", { name: "删除", exact: true }).click();
          await page.getByText("已删除", { exact: true }).waitFor({ timeout: 30_000 });
          return { pass: true, observed: `已删除验收任务 ${taskRoute}；真实待办未关闭、未知悉` };
        });
        await ctx.dispose(context);
      }
    },
  };
}
