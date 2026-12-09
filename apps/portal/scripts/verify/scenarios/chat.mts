/**
 * 问股（对话）。预期来自 ChatShell / Sidebar 的实际行为：会话按“未分类”和标签分组；发消息后立即出现自己的消息和助手回复，
 * 新会话排到列表最前；标题搜索按标题过滤；重命名、删除在会话行的悬停操作里，删除要过浏览器确认框；
 * “喜欢/重新生成”是对助手回答的常驻操作。模拟连接器的回复里固定带“mock connector”字样。
 */
import type { Scenario } from "../harness.mts";

const scenario: Scenario = {
  area: "chat",
  title: "问股",
  routes: ["/chat"],
  async run(ctx) {
    const context = await ctx.newContext();
    const page = await ctx.page(context);
    page.on("dialog", (dialog) => void dialog.accept());
    const history = () => page.getByRole("complementary", { name: "对话历史" });
    const composer = () => page.getByPlaceholder("给投资助手发送消息");
    const thread = () => page.getByRole("main").last();
    const searchDialog = () => page.getByRole("dialog", { name: "搜索聊天标题" });
    const conversationId = () => new URL(page.url()).searchParams.get("conversationId");
    /** 等当前会话最后一条助手回答落定：回答下方的“重新生成”在打字动画结束后才出现。 */
    const replySettled = () => thread().getByRole("button", { name: "重新生成", exact: true }).waitFor({ timeout: 20_000 });
    const openSearch = async (keyword: string) => {
      await history().getByRole("button", { name: "搜索聊天标题" }).click();
      await searchDialog().waitFor();
      await searchDialog().getByPlaceholder("搜索聊天标题...").fill(keyword);
      await page.waitForTimeout(800);
      return (await searchDialog().innerText()).replace(/\s+/g, " ");
    };
    /** 等某个写请求真正返回：写操作刚发出就刷新，请求会被打断，看不出“持久结果”。 */
    const saved = (method: string, pattern: RegExp) =>
      page.waitForResponse((response) => response.request().method() === method && pattern.test(new URL(response.url()).pathname), { timeout: 20_000 });
    const closeSearch = async () => {
      await searchDialog().getByRole("button", { name: "关闭搜索" }).click();
      await searchDialog().waitFor({ state: "detached" });
    };

    await ctx.login(page);
    await ctx.open(page, "/chat");
    await history().waitFor();

    // 多个场景共用一份环境，前面场景留下的会话也会出现在列表里；这里只看“多了几条”，不看绝对数。
    const uncategorized = async () => Number((/未分类\s*(\d+)/.exec(await history().innerText()) ?? [])[1] ?? -1);

    await ctx.step(page, "打开问股", "登录后打开 /chat", "顶部显示“在线”；左栏“未分类”下有“持仓风险快检”“复盘最近一周”“选股初筛”三条会话并带相对时间；中间是空状态“今天想研究什么？”", async () => {
      const rail = (await history().innerText()).replace(/\s+/g, " ");
      const body = await ctx.text(page);
      const titles = ["持仓风险快检", "复盘最近一周", "选股初筛"].every((title) => rail.includes(title));
      const times = /刚刚|小时前|天前/.test(rail);
      const pass = body.includes("在线") && titles && times && body.includes("今天想研究什么？");
      return { pass, observed: `左栏：${rail.slice(0, 100)}；中间：${body.includes("今天想研究什么？") ? "空状态“今天想研究什么？”" : "不是空状态"}；在线：${body.includes("在线")}` };
    });

    await ctx.step(page, "打开历史会话", "点左栏“持仓风险快检”", "地址带 conversationId=web_001；中间显示这段对话的消息（“今天帮我看一下持仓风险”和助手的回答）", async () => {
      await history().getByRole("button", { name: /持仓风险快检/ }).click();
      await thread().getByText("今天帮我看一下持仓风险", { exact: false }).first().waitFor();
      await replySettled();
      const text = (await thread().innerText()).replace(/\s+/g, " ");
      const pass: boolean = conversationId() === "web_001" && text.includes("建议关注半导体仓位");
      return { pass, observed: `地址参数 conversationId=${conversationId()}；消息区含助手回答：${text.includes("建议关注半导体仓位")}` };
    });

    await ctx.step(page, "发送新消息", "点“创建新聊天”，在输入框里写一句话，按回车发送", "自己的消息立刻出现；稍后出现助手回复（含“mock connector”）；左栏最上面多出一个新会话，标题就是这句话的开头", async () => {
      const before = await uncategorized();
      await history().getByRole("button", { name: "创建新聊天" }).click();
      await composer().fill("贵州茅台最近的趋势怎么样");
      await composer().press("Enter");
      const reply = thread().getByText("收到你的问题,我是 mock connector", { exact: false }).first();
      let interrupted = false;
      try {
        await reply.waitFor({ timeout: 15_000 });
      } catch {
        // 开发模式下消息接口首次编译较慢，回复回来之前消息区可能被清空（见汇报里的“开发模式现象”）。
        // 等左栏这条会话的回复落定，再像用户那样从左栏点开它。
        interrupted = true;
        await history().locator("li").filter({ hasText: "贵州茅台最近的趋势怎么样" }).waitFor({ timeout: 30_000 });
        await page.waitForTimeout(2500);
        await history().getByRole("button", { name: /贵州茅台最近的趋势怎么样/ }).click();
        await reply.waitFor({ timeout: 15_000 });
      }
      await replySettled();
      const mine = await thread().getByText("贵州茅台最近的趋势怎么样", { exact: true }).count();
      const rail = (await history().innerText()).replace(/\s+/g, " ");
      const first = rail.slice(rail.indexOf("未分类") + 4, rail.indexOf("未分类") + 24);
      const after = await uncategorized();
      const pass = mine >= 1 && first.includes("贵州茅台最近的趋势怎么样") && after === before + 1;
      return { pass, observed: `自己的消息 ${mine} 条；助手已回复；左栏最前的会话：${first.trim().slice(0, 16)}；“未分类”计数 ${before} → ${after}${interrupted ? "；注意：发送后消息区曾一度被清空，是从左栏重新点开才看到回复的" : ""}` };
    });

    await ctx.step(page, "刷新后对话还在", "按刷新", "仍停在这个新会话，刚才的一问一答都在", async () => {
      await page.reload({ waitUntil: "load" });
      await thread().getByText("收到你的问题,我是 mock connector", { exact: false }).first().waitFor({ timeout: 20_000 });
      await replySettled();
      const text = (await thread().innerText()).replace(/\s+/g, " ");
      const pass = text.includes("贵州茅台最近的趋势怎么样") && conversationId()?.startsWith("web_") === true && conversationId() !== "web_001";
      return { pass, observed: `刷新后 conversationId=${conversationId()}；消息区含提问：${text.includes("贵州茅台最近的趋势怎么样")}；含助手回复：${text.includes("mock connector")}` };
    });

    await ctx.step(page, "搜索聊天标题", "点“搜索聊天标题”，先输入“选股”，再改成一个不存在的词，最后点“关闭搜索”", "输入“选股”时弹窗里只剩“选股初筛”一条；改成不存在的词后提示“没有找到匹配的聊天。”；关闭后回到原会话", async () => {
      const hit = await openSearch("选股");
      const hitOnly = hit.includes("选股初筛") && !hit.includes("持仓风险快检") && !hit.includes("复盘最近一周");
      await searchDialog().getByPlaceholder("搜索聊天标题...").fill("完全不存在的标题zz");
      await searchDialog().getByText("没有找到匹配的聊天。").waitFor();
      await closeSearch();
      const back = (await searchDialog().count()) === 0 && (await thread().innerText()).includes("贵州茅台最近的趋势怎么样");
      const pass = hitOnly && back;
      return { pass, observed: `输入“选股”时弹窗：${hit.slice(0, 60)}；无结果提示：已显示；关闭后回到原会话：${back}` };
    });

    await ctx.step(page, "新建标签", "清空搜索，点“新建标签”，输入“重点跟踪”后按回车，再点这个标签展开", "左栏出现标签“重点跟踪 0”；展开后显示“拖动对话到这里”", async () => {
      await history().getByRole("button", { name: "新建标签" }).click();
      await history().getByPlaceholder("标签名称").fill("重点跟踪");
      await history().getByPlaceholder("标签名称").press("Enter");
      await history().getByRole("button", { name: /^重点跟踪/ }).waitFor();
      await history().getByRole("button", { name: /^重点跟踪/ }).click();
      await history().getByText("拖动对话到这里").waitFor();
      const rail = (await history().innerText()).replace(/\s+/g, " ");
      const pass = /重点跟踪\s*0/.test(rail);
      return { pass, observed: `左栏：${rail.slice(rail.indexOf("重点跟踪") - 2, rail.indexOf("重点跟踪") + 24)}` };
    });

    await ctx.step(page, "把对话拖进标签", "把“复盘最近一周”这条会话拖到“重点跟踪”标签上，然后按刷新", "标签计数变成 1，“未分类”少一条；刷新后对话仍在“重点跟踪”里", async () => {
      await history().locator("li").filter({ hasText: "贵州茅台最近的趋势怎么样" }).hover().catch(() => undefined);
      const dropped = saved("PATCH", /\/api\/conversations\/[^/]+$/);
      await history().locator("li").filter({ hasText: "复盘最近一周" }).dragTo(history().getByText("拖动对话到这里"));
      await dropped;
      await history().getByRole("button", { name: /^重点跟踪/ }).filter({ hasText: "1" }).waitFor({ timeout: 10_000 });
      await page.reload({ waitUntil: "load" });
      await history().getByRole("button", { name: /^重点跟踪/ }).waitFor();
      await history().getByRole("button", { name: /^重点跟踪/ }).click();
      await page.waitForTimeout(600);
      const rail = (await history().innerText()).replace(/\s+/g, " ");
      const pass = /重点跟踪\s*1/.test(rail) && rail.indexOf("复盘最近一周") > rail.indexOf("重点跟踪");
      return { pass, observed: `刷新后左栏：${rail.slice(0, 110)}` };
    });

    await ctx.step(page, "重命名对话", "把鼠标移到“选股初筛”上，点“重命名对话”，改成“白酒观察”后点确认，再按刷新", "左栏显示“白酒观察”，“选股初筛”消失；刷新后仍是新名字", async () => {
      const item = history().locator("li").filter({ hasText: "选股初筛" });
      await item.hover();
      await item.getByRole("button", { name: "重命名对话" }).click();
      await history().getByRole("textbox", { name: "新的对话名称" }).fill("白酒观察");
      const renamed = saved("PATCH", /\/api\/conversations\/[^/]+$/);
      await history().getByRole("button", { name: "确认重命名对话" }).click();
      await renamed;
      await history().getByRole("button", { name: "白酒观察", exact: true }).waitFor();
      await page.reload({ waitUntil: "load" });
      await history().waitFor();
      await page.waitForTimeout(1500);
      const rail = (await history().innerText()).replace(/\s+/g, " ");
      const pass = rail.includes("白酒观察") && !rail.includes("选股初筛");
      return { pass, observed: `刷新后左栏有“白酒观察”：${rail.includes("白酒观察")}；仍有“选股初筛”：${rail.includes("选股初筛")}` };
    });

    await ctx.step(page, "删除对话", "把鼠标移到刚才新建的“贵州茅台…”会话上，点“删除对话”，在确认框里点确定", "这条会话从左栏消失；中间回到空状态“今天想研究什么？”", async () => {
      const item = history().locator("li").filter({ hasText: "贵州茅台最近的趋势怎么样" });
      await item.hover();
      const removed = saved("DELETE", /\/api\/conversations\/[^/]+$/);
      await item.getByRole("button", { name: "删除对话" }).click();
      await removed;
      await item.waitFor({ state: "detached" });
      const body = await ctx.text(page);
      const pass = (await history().getByText("贵州茅台最近的趋势怎么样").count()) === 0 && body.includes("今天想研究什么？");
      return { pass, observed: `左栏里该会话 ${(await history().getByText("贵州茅台最近的趋势怎么样").count())} 条；中间是空状态：${body.includes("今天想研究什么？")}` };
    });

    await ctx.step(page, "标记喜欢", "打开“复盘最近一周”，点助手回答下方的“喜欢”，然后按刷新", "按钮变成“已标喜欢”并高亮；刷新后仍是“已标喜欢”", async () => {
      // 上一段里“复盘最近一周”已经拖进标签，标签默认收起，先展开再点。
      // 上一段里“复盘最近一周”已经拖进标签，标签默认收起，先展开再点。
      const label = history().getByRole("button", { name: /^重点跟踪/ });
      if ((await label.getAttribute("aria-expanded")) !== "true") await label.click();
      await history().getByRole("button", { name: /复盘最近一周/ }).click();
      await replySettled();
      const liked = saved("POST", /\/feedback$/);
      await thread().getByRole("button", { name: "喜欢", exact: true }).click();
      await liked;
      await thread().getByRole("button", { name: "已标喜欢" }).waitFor();
      await page.reload({ waitUntil: "load" });
      await thread().getByRole("button", { name: "已标喜欢" }).waitFor({ timeout: 20_000 });
      const pass = (await thread().getByRole("button", { name: "已标喜欢" }).count()) === 1 && (await thread().getByRole("button", { name: "喜欢", exact: true }).count()) === 0;
      return { pass, observed: `刷新后“已标喜欢”按钮 ${(await thread().getByRole("button", { name: "已标喜欢" }).count())} 个，未标状态的“喜欢”按钮 ${(await thread().getByRole("button", { name: "喜欢", exact: true }).count())} 个` };
    });

    await ctx.step(page, "重新生成", "点最后一条回答下方的“重新生成”，再按刷新", "回答被换成一条新的（以“（重新生成）”开头），旧回答不再显示；刷新后仍是新回答", async () => {
      const regeneratedRequest = saved("POST", /\/regenerate$/);
      await thread().getByRole("button", { name: "重新生成", exact: true }).click();
      await regeneratedRequest;
      await thread().getByText("（重新生成）", { exact: false }).first().waitFor({ timeout: 20_000 });
      await replySettled();
      await page.reload({ waitUntil: "load" });
      await thread().getByText("（重新生成）", { exact: false }).first().waitFor({ timeout: 20_000 });
      const text = (await thread().innerText()).replace(/\s+/g, " ");
      const answers = (text.match(/上周主要受情绪面影响/g) ?? []).length;
      const pass = answers === 1 && text.includes("（重新生成）");
      return { pass, observed: `刷新后消息区里这段回答共 ${answers} 条（应为 1 条，且以“（重新生成）”开头：${text.includes("（重新生成）")}）` };
    });

    await ctx.step(page, "带着策略进对话", "在策略页点开主策略，点“在对话中继续”，回到问股后发一句话", "跳到问股的新对话，输入框上方出现引用标记“策略 趋势跟踪·放量突破”；发送后自己的消息里带着这个引用", async () => {
      await ctx.open(page, "/strategies");
      await page.getByRole("button", { name: /^趋势跟踪·放量突破/ }).click();
      await page.getByRole("dialog").getByRole("button", { name: "在对话中继续" }).click();
      await page.getByLabel("本轮引用上下文").waitFor({ timeout: 15_000 });
      const chip = (await page.getByLabel("本轮引用上下文").innerText()).replace(/\s+/g, " ");
      await composer().fill("帮我检查一下这条策略最近是否触发");
      await composer().press("Enter");
      await thread().getByText("收到你的问题,我是 mock connector", { exact: false }).first().waitFor({ timeout: 30_000 });
      await replySettled();
      const quoted = thread().getByLabel("消息引用上下文").first();
      const quotedText = ((await quoted.count()) > 0 ? (await quoted.innerText()).replace(/\s+/g, " ") : "");
      const pass = chip.includes("策略") && chip.includes("趋势跟踪·放量突破") && quotedText.includes("趋势跟踪·放量突破");
      return { pass, observed: `地址 ${new URL(page.url()).pathname}；输入框引用标记：“${chip}”；已发消息里的引用：“${quotedText || "未显示"}”` };
    });

    await ctx.dispose(context);
  },
};
export default scenario;
