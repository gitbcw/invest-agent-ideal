/**
 * 回测。预期来自页面的实际行为：页面只读，列出运行记录；“有报告”的运行显示图表报告，“未产出报告”的只显示状态；
 * 发起回测在对话里完成（“发起回测”只是带着一句话进问股，不自动发送）。
 * 先在对话里用 mock:artifact=backtest 生成产物，再验收两组运行、图表报告和刷新后的持久状态。
 */
import { sleep, type Scenario } from "../harness.mts";
import type { Page } from "playwright-core";

const START_PROMPT = "用我的主策略最新版本做一次近一年的回测；数据只能近似时先把影响讲清楚，经我同意再跑。";

const scenario: Scenario = {
  area: "backtest",
  title: "回测",
  routes: ["/backtest"],
  async run(ctx) {
    const url = (page: Page) => page.url().replace(ctx.base, "");
    const h1 = async (page: Page) => ((await page.getByRole("heading", { level: 1 }).first().textContent()) ?? "").trim();
    const aside = (page: Page) => page.getByRole("complementary", { name: "回测记录" });
    const settle = (page: Page) => ctx.waitLoaded(page, /加载回测记录|正在加载回测记录|正在加载回测报告|正在读取回测结果/, 20_000);
    const empty = async (page: Page) => {
      const text = await ctx.text(page);
      return { loaded: await settle(page), title: await h1(page), noRecord: text.includes("还没有回测记录。在问股里让助手按某个策略版本回测，运行会出现在这里。"), intro: text.includes("先看结果图是否支持这个策略") };
    };

    const context = await ctx.newContext();
    const page = await ctx.page(context);
    try {
      await ctx.login(page);
      await ctx.open(page, "/backtest");
      await ctx.step(page, "打开回测页（没有记录）", "登录后打开 /backtest", "加载提示消失后：左栏“回测记录”下提示“还没有回测记录…”；主区标题“回测”，说明发起回测在对话里完成，有“发起回测”按钮；左栏底部有“结果基于不可变数据快照…”的说明", async () => {
        const state = await empty(page);
        const text = await ctx.text(page);
        const start = page.getByRole("button", { name: "发起回测", exact: true });
        return { pass: state.loaded && state.title === "回测" && state.noRecord && state.intro && (await start.count()) === 2 && text.includes("结果基于不可变数据快照；回测可复算不等于策略有效"), observed: `加载提示已消失=${state.loaded}；标题“${state.title}”；空状态提示=${state.noRecord}；“发起回测”按钮 ${await start.count()} 个；${text.includes("结果基于不可变数据快照") ? "有" : "没有"}“回测可复算不等于策略有效”的说明` };
      });

      await ctx.step(page, "发起回测", "点左上角“发起回测”", "进入问股，输入框里已经填好“用我的主策略最新版本做一次近一年的回测…”，但没有发出去", async () => {
        await aside(page).getByRole("button", { name: "发起回测", exact: true }).click();
        await page.waitForURL((target) => target.pathname === "/chat", { timeout: 15_000 });
        const composer = page.locator("textarea").first();
        await composer.waitFor({ timeout: 15_000 });
        await page.waitForFunction(() => (document.querySelector("textarea") as HTMLTextAreaElement | null)?.value.length > 0, undefined, { timeout: 10_000 });
        await sleep(1500);
        const value = await composer.inputValue();
        const occurrences = await page.getByText("用我的主策略最新版本做一次近一年的回测", { exact: false }).count();
        return { pass: value === START_PROMPT && occurrences === 1 && !url(page).includes("prompt="), observed: `地址 ${url(page).split("?")[0]}（prompt 参数已从地址栏清掉=${!url(page).includes("prompt=")}）；输入框内容与预期${value === START_PROMPT ? "一致" : "不一致：“" + value.slice(0, 40) + "”"}；这句话在页面上出现 ${occurrences} 处（1 = 只在输入框里，没有发出去）` };
      });

      await ctx.step(page, "搜索不到匹配的记录", "回到 /backtest，在“搜索回测记录”里输入“趋势”", "没有记录时仍提示“还没有回测记录…”，页面不报错", async () => {
        await page.goto(`${ctx.base}/backtest`, { waitUntil: "load" });
        await settle(page);
        await aside(page).getByRole("searchbox", { name: "搜索回测记录" }).or(aside(page).getByRole("textbox", { name: "搜索回测记录" })).fill("趋势");
        await sleep(800);
        const state = await empty(page);
        return { pass: state.noRecord && state.title === "回测", observed: `输入“趋势”后：${state.noRecord ? "仍提示“还没有回测记录…”" : "提示变了"}；标题“${state.title}”` };
      });

      await ctx.step(page, "打开不存在的运行", "地址栏打开 /backtest?run=no-such-run", "不报错、不空白：回到没有选中运行时的“回测”首页", async () => {
        await page.goto(`${ctx.base}/backtest?run=no-such-run`, { waitUntil: "load" });
        await settle(page);
        const state = await empty(page);
        const text = await ctx.text(page);
        return { pass: state.title === "回测" && !text.includes("no-such-run") && state.noRecord, observed: `标题“${state.title}”；页面${text.includes("no-such-run") ? "把不存在的 ID 显示了出来" : "没有把不存在的 ID 显示出来"}；脚本错误见报告末尾` };
      });

      await ctx.step(page, "刷新后仍是空状态", "按刷新", "仍是“回测”首页和“还没有回测记录…”", async () => {
        await page.reload({ waitUntil: "load" });
        await settle(page);
        const state = await empty(page);
        return { pass: state.noRecord && state.title === "回测", observed: `刷新后标题“${state.title}”，空状态提示=${state.noRecord}` };
      });

      await ctx.step(page, "在对话里生成回测产物", "进入问股，创建新聊天并发送“生成一份回测报告 mock:artifact=backtest”", "助手回复里出现“回测报告 2026-11-28-mock0001”产物卡片；这次真实页面操作之后，回测列表才从空态变成有数据", async () => {
        await page.goto(`${ctx.base}/chat`, { waitUntil: "load" });
        const history = page.getByRole("complementary", { name: "对话历史" });
        await history.waitFor({ timeout: 15_000 });
        await history.getByRole("button", { name: "创建新聊天" }).click();
        const composer = page.getByPlaceholder("给投资助手发送消息");
        await composer.fill("生成一份回测报告 mock:artifact=backtest");
        await composer.press("Enter");
        const card = page.getByRole("button", { name: "打开制品 回测报告 2026-11-28-mock0001" });
        await card.waitFor({ timeout: 30_000 });
        return { pass: (await card.count()) === 1, observed: `回复里的回测报告产物卡片 ${await card.count()} 个` };
      });

      await ctx.step(page, "有报告的运行显示图表，列表分成两组", "回到 /backtest，点“主策略 · 趋势跟踪”", "左栏“有报告 1 / 未产出报告 1”；主区显示累计收益 12.35%、最大回撤 -4.21%、夏普比率 1.86，并画出净值、回撤、每日收益和交易周期图表", async () => {
        await page.goto(`${ctx.base}/backtest`, { waitUntil: "load" });
        await settle(page);
        const groupedText = await ctx.text(page);
        const groups = groupedText.includes("有报告 1") && groupedText.includes("未产出报告 1");
        await aside(page).getByRole("button", { name: /主策略 · 趋势跟踪/ }).click();
        await page.getByText("净值曲线", { exact: true }).waitFor({ timeout: 20_000 });
        await settle(page);
        const text = await ctx.text(page);
        const figures = ["累计收益", "12.35%", "最大回撤", "-4.21%", "夏普比率", "1.86"].every((word) => text.includes(word));
        const canvases = await page.getByRole("main").locator("canvas").count();
        return { pass: groups && (await h1(page)) === "主策略 · 趋势跟踪" && figures && canvases >= 4, observed: `两组计数正确=${groups}；标题“${await h1(page)}”；指标卡数字完整=${figures}；主区图表画布 ${canvases} 个` };
      });

      await ctx.step(page, "没报告的运行只显示状态", "点左栏“主策略 · 数据检查中”", "主区显示“回测仍在运行，报告尚未发布”和没有报告产物的说明，有“回到这次运行的对话”，不显示净值图表", async () => {
        await aside(page).getByRole("button", { name: /主策略 · 数据检查中/ }).click();
        await page.getByText("回测仍在运行，报告尚未发布", { exact: true }).waitFor({ timeout: 10_000 });
        const text = await ctx.text(page);
        const noChart = !text.includes("净值曲线") && (await page.getByRole("main").locator("canvas").count()) === 0;
        const pass = (await h1(page)) === "主策略 · 数据检查中" && text.includes("这次运行还没有发布报告产物") && (await page.getByRole("button", { name: "回到这次运行的对话" }).count()) === 1 && noChart;
        return { pass, observed: `标题“${await h1(page)}”；状态与说明可见=${text.includes("这次运行还没有发布报告产物")}；回到对话按钮 ${await page.getByRole("button", { name: "回到这次运行的对话" }).count()} 个；没有图表=${noChart}` };
      });

      await ctx.step(page, "刷新后运行和报告仍在", "重新点有报告的运行，再按浏览器刷新", "刷新后仍选中“主策略 · 趋势跟踪”，左栏两组仍在，指标卡和图表重新加载完成", async () => {
        await aside(page).getByRole("button", { name: /主策略 · 趋势跟踪/ }).click();
        await page.getByText("净值曲线", { exact: true }).waitFor({ timeout: 20_000 });
        await page.reload({ waitUntil: "load" });
        await page.getByText("净值曲线", { exact: true }).waitFor({ timeout: 20_000 });
        await settle(page);
        const text = await ctx.text(page);
        const canvases = await page.getByRole("main").locator("canvas").count();
        const pass = (await h1(page)) === "主策略 · 趋势跟踪" && text.includes("有报告 1") && text.includes("未产出报告 1") && text.includes("12.35%") && canvases >= 4;
        return { pass, observed: `刷新后标题“${await h1(page)}”；两组仍在=${text.includes("有报告 1") && text.includes("未产出报告 1")}；累计收益仍显示=${text.includes("12.35%")}；图表画布 ${canvases} 个` };
      });
    } finally {
      await context.close().catch(() => undefined);
    }
  },
};
export default scenario;
