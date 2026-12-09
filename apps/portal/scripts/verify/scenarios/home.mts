/**
 * 决策首页（/）。预期来自 DecisionHome 的实际行为（docs/user-portal.md 2026-12-05 用户裁决）：
 * - 只按地址访问，菜单里没有入口；登录后默认落在问股，不是这里；
 * - 「今天需要关注」最多 3 条，按 需要处理 → 提醒 → 系统处理中 排序；「全部事项」后面的数字是需要处理的条数；
 * - 「最新报告」来自文件库的报告目录；「任务运行」只展开失败、已取消、运行中的记录（最多 4 条），其余收成摘要；
 * - 「继续研究」是最近 3 个对话；「让助手汇总今天」和「问一句」都是带着问题进入问股，不自动发送。
 * 数据：待办来自模拟连接器 attention.*，任务来自 automation.*，对话与报告来自连接器自带的夹具。
 */
import type { Scenario } from "../harness.mts";

const BRIEF_PROMPT = "根据我今天的待处理事项、定时任务运行情况和最新报告，生成一份今日简报：先列出需要我判断的事，再给每件事的下一步条件。";

const scenario: Scenario = {
  area: "home",
  title: "决策首页",
  routes: ["/"],
  async run(ctx) {
    const context = await ctx.newContext();
    const page = await ctx.page(context);
    const report = (checks: Record<string, boolean>, extra = "") => ({
      pass: Object.values(checks).every(Boolean),
      observed: `${Object.entries(checks).map(([name, ok]) => `${name}=${ok ? "是" : "否"}`).join("，")}${extra ? `；${extra}` : ""}`,
    });
    const section = (titleId: string) => page.locator(`section[aria-labelledby="${titleId}"]`);
    const openHome = async () => {
      await ctx.open(page, "/");
      await ctx.waitLoaded(page, /加载(需要关注的事项|报告|任务|对话)…/);
    };
    const goBackHome = async () => {
      await page.goBack({ waitUntil: "load" });
      await page.getByRole("heading", { name: "今天需要关注" }).waitFor();
      await ctx.waitLoaded(page, /加载(需要关注的事项|报告|任务|对话)…/);
    };
    const beijingHour = Number(new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Shanghai", hour: "numeric", hourCycle: "h23" }).format(new Date()));
    const greeting = beijingHour < 12 ? "上午好" : beijingHour < 18 ? "下午好" : "晚上好";
    const todayLabel = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", month: "long", day: "numeric", weekday: "long" }).format(new Date());

    await ctx.login(page);
    await openHome();
    // 「今天需要关注」有没有内容取决于待办里还剩什么；本场景后面的步骤会处理掉待办，所以两种样子都按页面规则核对。
    // 两种样子都按页面规则核对：有数据看排序和条数，没数据看空状态文字和导航红点。
    const attentionState = async () => {
      const nav = page.getByRole("navigation", { name: "主导航" });
      const items = (await section("home-attention-title").locator("li button").allInnerTexts()).map((item) => item.replace(/\s+/g, " "));
      const bucketOf = (item: string) => (item.includes("需要处理") ? 0 : item.includes("系统处理中") ? 2 : item.includes("提醒") ? 1 : -1);
      const buckets = items.map(bucketOf);
      const actionRequired = buckets.filter((bucket) => bucket === 0).length;
      const body = await ctx.text(page);
      return {
        items,
        buckets,
        actionRequired,
        body,
        navBadge: (await nav.getByRole("button", { name: "待办" }).innerText()).replace(/\s+/g, ""),
      };
    };

    await ctx.step(page, "打开决策首页", "登录后在地址栏打开 /", "问候语和日期按北京时间；左侧菜单里没有首页入口，也没有任何一项被标成当前页；「今天需要关注」有待办时最多列 3 条，依次是 需要处理、提醒、系统处理中，「全部事项」和导航「待办」红点都是需要处理的条数；待办已清空时写「现在没有需要你处理的事项。」，不带数字也没有红点", async () => {
      const nav = page.getByRole("navigation", { name: "主导航" });
      const navLabels = (await nav.getByRole("button").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label") ?? ""))).filter(Boolean);
      const state = await attentionState();
      const withData = state.items.length > 0;
      const sorted = state.buckets.every((bucket, index) => bucket >= 0 && (index === 0 || bucket >= state.buckets[index - 1]));
      const allItems = withData ? `全部事项（${state.actionRequired}）` : "全部事项";
      return report({
        问候语: state.body.includes(`${greeting}，${ctx.user.username}`),
        日期: state.body.includes(todayLabel),
        菜单没有首页入口: !navLabels.some((label) => label.includes("首页")),
        没有当前页标记: (await nav.locator('[aria-current="page"]').count()) === 0,
        "最多三条": state.items.length <= 3,
        "有待办时按类排序": sorted,
        "全部事项的数字对": state.body.includes(allItems),
        "导航红点对": state.navBadge === (state.actionRequired > 0 ? `待办${state.actionRequired}` : "待办"),
        "空状态文字": withData || state.body.includes("现在没有需要你处理的事项。"),
      }, `问候语「${greeting}」，日期「${todayLabel}」；今天需要关注 ${state.items.length} 条：${state.items.length ? state.items.map((item) => item.slice(0, 30)).join("｜") : "（空状态：待办里已没有未处理事项）"}`);
    });

    await ctx.step(page, "全部事项 → 待办", "点「全部事项（1）」", "进入待办页", async () => {
      await section("home-attention-title").getByRole("button", { name: /全部事项/ }).click();
      await page.waitForURL((url) => url.pathname === "/attention");
      await page.getByRole("heading", { name: "待处理", exact: true }).waitFor();
      return report({ 到达待办页: new URL(page.url()).pathname === "/attention" }, `地址 ${new URL(page.url()).pathname}`);
    });

    await ctx.step(page, "最新报告", "后退回首页，看「最新报告」；点报告「每日复盘」", "报告区列出文件库里的报告并写明更新于多久前；点一条进入报告页并定位到这份报告", async () => {
      await goBackHome();
      const reports = section("home-reports-title");
      const reportCard = reports.getByRole("button", { name: /每日复盘/ });
      await reportCard.waitFor();
      const cardText = (await reportCard.innerText()).replace(/\s+/g, " ");
      await reportCard.click();
      await page.waitForURL((url) => url.pathname === "/reports" && url.searchParams.get("report") !== null);
      return report({ 列出报告: cardText.includes("每日复盘"), 写明更新时间: /更新于(刚刚|\d+ 小时前|\d+ 天前|\d+\/\d+)/.test(cardText), 进入报告页: new URL(page.url()).pathname === "/reports", 带上报告编号: new URL(page.url()).searchParams.get("report") === "report:mock_report_daily" }, `报告一行「${cardText}」；地址 ${new URL(page.url()).pathname}${new URL(page.url()).search}`);
    });

    await ctx.step(page, "任务运行", "后退回首页，看「任务运行」；点「全部任务」", "写明自动任务数和今日运行次数；只展开失败、已取消、运行中的记录（最多 4 条），成功和跳过的只进摘要；「全部任务」进入任务页", async () => {
      await goBackHome();
      const tasks = section("home-tasks-title");
      const text = (await tasks.innerText()).replace(/\s+/g, " ");
      const headline = /(\d+) 个自动任务 · 今日运行 (\d+) 次/.exec(text);
      const counts = /成功 (\d+) · 失败 (\d+)(?: · 运行中 (\d+))?/.exec(text);
      const rows = await tasks.locator("ul li").allInnerTexts();
      const statuses = rows.map((row) => ["运行中", "已取消", "失败"].filter((label) => row.trim().endsWith(label)));
      const active = Number(headline?.[1] ?? 0);
      const today = Number(headline?.[2] ?? 0);
      const succeeded = Number(counts?.[1] ?? 0);
      const failed = Number(counts?.[2] ?? 0);
      const running = Number(counts?.[3] ?? 0);
      const focus = rows.length;
      await tasks.getByRole("button", { name: /全部任务/ }).click();
      await page.waitForURL((url) => url.pathname === "/automations");
      return report({
        有自动任务: headline !== null && active > 0,
        展开的只有异常: statuses.every((matched) => matched.length === 1),
        最多四条: focus <= 4,
        失败条数不超过摘要: statuses.filter((matched) => matched[0] === "失败").length <= failed,
        运行中条数不超过摘要: statuses.filter((matched) => matched[0] === "运行中").length <= running,
        摘要不超过今日次数: succeeded + failed + running <= today,
        全部任务进入任务页: new URL(page.url()).pathname === "/automations",
      }, `「${headline?.[0] ?? "没有任务统计"}」，「${counts?.[0] ?? "没有成功失败统计"}」；展开 ${focus} 条：${rows.map((row) => row.replace(/\s+/g, " ")).join("｜")}`);
    });

    await ctx.step(page, "继续研究", "后退回首页，点对话区最前面那张对话卡", "最多列 3 个最近对话；点一张进入问股并打开那个对话", async () => {
      await goBackHome();
      const cards = section("home-conversations-title").locator("li button");
      await cards.first().waitFor();
      const titles = (await cards.allInnerTexts()).map((item) => item.split("\n")[0].trim());
      await cards.first().click();
      await page.waitForURL((url) => url.pathname === "/chat" && Boolean(url.searchParams.get("conversationId")));
      // 等问股页把会话选好（或放弃）。
      await new Promise((resolve) => setTimeout(resolve, 2500));
      const conversationId = new URL(page.url()).searchParams.get("conversationId") ?? "";
      const sent = await page.locator("textarea").first().count();
      const title = titles[0] ?? "";
      const knownFixture = title === "复盘最近一周" ? (await page.getByText("复盘上周交易").count()) > 0 : true;
      return report({ "最多三个对话": titles.length > 0 && titles.length <= 3 && titles.every((item) => item.length > 0), "打开了选中的对话": conversationId !== "" && sent === 1, "对应对话内容": knownFixture }, `对话：${titles.join("、")}；地址 /chat?conversationId=${conversationId || "（已被清掉）"}`);
    });

    await ctx.step(page, "问一句", "后退回首页：不填时看「去问股」；在输入框写一句话再点「去问股」", "没写问题时按钮是灰的；写了以后进入问股，问题已经填在输入框里等着你确认，没有发出去", async () => {
      await goBackHome();
      const input = page.getByRole("textbox", { name: "问一句" });
      const button = page.getByRole("button", { name: /去问股/ });
      const disabledWhenEmpty = await button.isDisabled();
      const question = "宁德时代现在能不能买";
      await input.fill(question);
      const enabledWhenFilled = await button.isEnabled();
      await button.click();
      await page.waitForURL((url) => url.pathname === "/chat");
      await page.getByText(/^今天想研究什么/).waitFor();
      const composer = page.locator("textarea").first();
      await page.waitForFunction((text) => document.querySelector("textarea")?.value === text, question);
      const sentCopies = await page.getByText(question, { exact: true }).evaluateAll((nodes) => nodes.filter((node) => node.tagName !== "TEXTAREA").length);
      const url = new URL(page.url());
      return report({ 没写问题是灰的: disabledWhenEmpty, 写了可以点: enabledWhenFilled, 进入问股的新对话: url.pathname === "/chat" && (await page.getByText(/^今天想研究什么/).count()) === 1, 问题已填进输入框: (await composer.inputValue()) === question, 地址里的prompt已清掉: !url.searchParams.has("prompt"), 没有发出去: sentCopies === 0 }, `输入框内容「${await composer.inputValue()}」；地址 ${url.pathname}${url.search}`);
    });

    await ctx.step(page, "让助手汇总今天", "回到首页，点「让助手汇总今天」", "进入问股的新对话，简报要求已经填在输入框里，没有自动发送", async () => {
      await openHome();
      await section("home-conversations-title").getByRole("button", { name: "让助手汇总今天" }).click();
      await page.waitForURL((url) => url.pathname === "/chat");
      await page.getByText(/^今天想研究什么/).waitFor();
      const composer = page.locator("textarea").first();
      await page.waitForFunction((text) => document.querySelector("textarea")?.value === text, BRIEF_PROMPT);
      const sentCopies = await page.getByText(BRIEF_PROMPT, { exact: true }).evaluateAll((nodes) => nodes.filter((node) => node.tagName !== "TEXTAREA").length);
      return report({ 进入新对话: (await page.getByText(/^今天想研究什么/).count()) === 1, 简报要求已填好: (await composer.inputValue()) === BRIEF_PROMPT, 没有自动发送: sentCopies === 0 }, `输入框内容「${(await composer.inputValue()).slice(0, 30)}…」`);
    });

    await ctx.step(page, "刷新后内容一致", "回到首页按刷新", "四个板块照常加载出来，没有停在加载中", async () => {
      await openHome();
      const snapshot = async () => (await Promise.all(["home-attention-title", "home-reports-title", "home-tasks-title", "home-conversations-title"].map(async (id) => (await section(id).innerText()).replace(/\s+/g, " ")))).join(" ｜ ");
      const before = await snapshot();
      await page.reload({ waitUntil: "load" });
      await ctx.waitLoaded(page, /加载(需要关注的事项|报告|任务|对话)…/);
      await section("home-attention-title").locator("li").first().waitFor();
      const after = await snapshot();
      const body = await ctx.text(page);
      return report({ "刷新前后四个板块一致": before === after, "没有降级提示": !/暂时无法(加载|获取)/.test(body), "问候语": body.includes(`${greeting}，${ctx.user.username}`) }, `刷新后：${after.slice(0, 160)}`);
    });

    const anon = await ctx.newContext();
    const anonPage = await ctx.page(anon);
    await ctx.step(anonPage, "未登录打开首页", "新开一个没有登录状态的窗口，打开 /", "在首页地址上直接看到登录表单，不展示任何内容", async () => {
      await anonPage.goto(`${ctx.base}/`, { waitUntil: "load" });
      await anonPage.locator('input[type="password"]').first().waitFor();
      const body = await ctx.text(anonPage);
      return report({ 地址没变: new URL(anonPage.url()).pathname === "/", 有登录表单: (await anonPage.locator('button[type="submit"]').count()) === 1, 没有首页内容: !body.includes("今天需要关注") && !body.includes("继续研究") }, `地址 ${new URL(anonPage.url()).pathname}`);
    });
    await ctx.dispose(anon);
    await ctx.dispose(context);
  },
};
export default scenario;
