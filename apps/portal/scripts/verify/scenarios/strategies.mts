/**
 * 策略。预期来自 StrategiesPanel 的实际行为：主策略带“主策略”徽标且不显示“设为主策略”；查看弹窗展示已采用版本的正文，
 * 没有已采用版本时提示；编辑保存即成为新的采用版本；设为主策略要先过浏览器确认框；“新建策略”跳到对话里由助手引导。
 * 夹具里 m_broken（宏观择时（内容缺失））的详情读取固定出错，用来看出错的提示。
 */
import type { Scenario } from "../harness.mts";

const PRIMARY_BADGE = "主策略";

const scenario: Scenario = {
  area: "strategies",
  title: "策略",
  routes: ["/strategies"],
  async run(ctx) {
    const context = await ctx.newContext();
    const page = await ctx.page(context);
    page.on("dialog", (dialog) => void dialog.accept());
    const path = () => new URL(page.url()).pathname + new URL(page.url()).search;
    const dialog = () => page.getByRole("dialog");
    const row = (name: string) => page.getByRole("button", { name: new RegExp(`^${name}`) }).filter({ hasNot: page.getByRole("dialog") });
    const text = () => ctx.text(page);

    await ctx.login(page);
    await ctx.open(page, "/strategies");
    await page.getByRole("heading", { name: "我的策略", exact: true }).first().waitFor();

    await ctx.step(page, "打开策略页", "登录后打开 /strategies", "“我的策略”里有 4 条策略；“趋势跟踪·放量突破”带“主策略”徽标并注明被 2 个定时任务引用；没有“当前没有主策略”的提示", async () => {
      const body = await text();
      const badges = await page.getByText(PRIMARY_BADGE, { exact: true }).count();
      const pass = body.includes("我的策略（4）") && badges === 1 && body.includes("被 2 个定时任务引用") && !body.includes("当前没有主策略");
      return { pass, observed: `“主策略”徽标 ${badges} 个；页面文字：${body.slice(body.indexOf("新建策略") + 4, body.indexOf("新建策略") + 170)}` };
    });

    await ctx.step(page, "查看主策略", "点“趋势跟踪·放量突破”", "弹出“查看：趋势跟踪·放量突破（主策略）”，显示规则正文（买入/卖出/纪律）；底部有“在对话中继续”，没有“设为主策略”", async () => {
      await row("趋势跟踪·放量突破").click();
      await dialog().getByText("## 买入").waitFor();
      const body = await dialog().innerText();
      const setPrimary = await dialog().getByRole("button", { name: "设为主策略" }).count();
      const pass = body.includes("趋势跟踪·放量突破（主策略）") && body.includes("跌破 20 日均线减半") && body.includes("在对话中继续") && setPrimary === 0;
      await dialog().getByRole("button", { name: "关闭" }).click();
      return { pass, observed: `弹窗标题含“（主策略）”：${body.includes("（主策略）")}；正文含卖出规则：${body.includes("跌破 20 日均线减半")}；“在对话中继续”：${body.includes("在对话中继续")}；“设为主策略”按钮 ${setPrimary} 个` };
    });

    await ctx.step(page, "查看未采用版本的策略", "点“网格交易（草稿）”", "弹窗提示“没有已采用的版本。”，底部没有“在对话中继续”", async () => {
      await row("网格交易").click();
      await dialog().getByText("没有已采用的版本。").waitFor();
      const continueButton = await dialog().getByRole("button", { name: "在对话中继续" }).count();
      const pass = continueButton === 0;
      await dialog().getByRole("button", { name: "关闭" }).click();
      return { pass, observed: `提示“没有已采用的版本。”；“在对话中继续”按钮 ${continueButton} 个` };
    });

    await ctx.step(page, "策略详情读取出错", "点“宏观择时（内容缺失）”（这条策略的详情读取会失败）", "弹窗里给出看得懂的出错原因（或明确提示加载失败），加载动画结束", async () => {
      await row("宏观择时").click();
      await dialog().waitFor();
      // 出错时连接器立刻回错误，不用等；留出红条渲染时间。
      await page.waitForTimeout(1500);
      const inDialog = (await dialog().innerText()).replace(/\s+/g, " ").trim();
      const settled = !inDialog.includes("加载中");
      const readable = /读取失败|加载失败|稍后重试/.test(inDialog);
      return {
        pass: readable && settled,
        observed: settled ? `弹窗文字：${inDialog.slice(0, 80)}` : `产品缺陷：弹窗一直显示“加载中…”没有结束，看不到出错原因（弹窗文字：${inDialog.slice(0, 80)}）`,
      };
    });

    await ctx.step(page, "出错后的页面提示", "不关弹窗，看列表上方的提示条", "提示条用看得懂的话说明是哪条策略、什么原因", async () => {
      const body = await text();
      const technical = body.includes("[object Object]");
      const readable = /读取失败|加载失败|稍后重试/.test(body) && !technical;
      await dialog().getByRole("button", { name: "关闭" }).click();
      return {
        pass: readable,
        observed: technical ? "产品缺陷：红色提示条只显示“[object Object]”" : `页面文字：${body.slice(body.indexOf("投资框架（1）") + 7, body.indexOf("投资框架（1）") + 90)}`,
      };
    });

    await ctx.step(page, "投资框架", "点“投资框架（1）”标签页", "列表换成 1 条框架“个人投资纪律”，带“常驻”徽标，没有“设为主策略”按钮", async () => {
      await page.getByRole("tab", { name: /投资框架/ }).click();
      await page.getByText("个人投资纪律", { exact: true }).waitFor();
      const body = await text();
      const pass = body.includes("常驻") && (await page.getByRole("button", { name: "设为主策略" }).count()) === 0 && !body.includes("高股息低波动");
      return { pass, observed: `“常驻”徽标：${body.includes("常驻")}；策略列表已隐藏：${!body.includes("高股息低波动")}；“设为主策略”按钮 ${(await page.getByRole("button", { name: "设为主策略" }).count())} 个` };
    });

    await ctx.step(page, "设为主策略", "回到“我的策略”，点“高股息低波动”右侧的“设为主策略”，在确认框里点确定", "“高股息低波动”带上“主策略”徽标，“趋势跟踪·放量突破”的徽标消失；全页只有 1 个主策略", async () => {
      await page.getByRole("tab", { name: /我的策略/ }).click();
      await page.getByRole("button", { name: "设为主策略" }).first().waitFor();
      await row("高股息低波动").hover();
      await page.locator("li").filter({ hasText: "高股息低波动" }).getByRole("button", { name: "设为主策略" }).click();
      await page.locator("li").filter({ hasText: "高股息低波动" }).getByText(PRIMARY_BADGE, { exact: true }).waitFor();
      const badges = await page.getByText(PRIMARY_BADGE, { exact: true }).count();
      const trendBadge = await page.locator("li").filter({ hasText: "趋势跟踪" }).getByText(PRIMARY_BADGE, { exact: true }).count();
      return { pass: badges === 1 && trendBadge === 0, observed: `“主策略”徽标 ${badges} 个（在“高股息低波动”上）；“趋势跟踪”上 ${trendBadge} 个` };
    });

    await ctx.step(page, "编辑策略", "点“高股息低波动”右侧的编辑按钮，等旧规则载入后把正文改成新的规则，点保存", "弹窗关闭，没有报错", async () => {
      await page.getByRole("button", { name: "编辑 高股息低波动" }).click();
      await dialog().getByRole("textbox").waitFor();
      // 等旧正文载入输入框再改：载入完成前输入的内容会被覆盖。
      await dialog().getByRole("textbox").filter({ hasText: "连续三年分红" }).waitFor({ timeout: 10_000 }).catch(() => undefined);
      await page.waitForFunction(() => (document.querySelector('[role="dialog"] textarea') as HTMLTextAreaElement | null)?.value.includes("连续三年分红") ?? false);
      await dialog().getByRole("textbox").fill("# 高股息低波动（修订）\n\n- 只保留股息率高于 4% 的标的\n- 每半年复核一次");
      await dialog().getByRole("button", { name: "保存", exact: true }).click();
      await dialog().waitFor({ state: "detached" });
      const body = await text();
      const clean = !/保存失败|策略参数错误|\[object Object\]/.test(body);
      return { pass: clean, observed: `弹窗已关闭；页面${clean ? "没有" : "出现"}报错提示条` };
    });

    await ctx.step(page, "编辑结果", "再点“高股息低波动”查看", "弹窗里是新正文（含“股息率高于 4%”），不再有旧规则", async () => {
      await row("高股息低波动").click();
      await dialog().getByText("股息率高于 4%").waitFor();
      const body = await dialog().innerText();
      const pass = body.includes("股息率高于 4%") && !body.includes("连续三年分红");
      await dialog().getByRole("button", { name: "关闭" }).click();
      return { pass, observed: `弹窗含新规则“股息率高于 4%”：${body.includes("股息率高于 4%")}；旧规则“连续三年分红”还在：${body.includes("连续三年分红")}` };
    });

    await ctx.step(page, "刷新后仍然生效", "按刷新", "“高股息低波动”仍是主策略；点开仍是新正文", async () => {
      await page.reload({ waitUntil: "load" });
      await page.getByText("我的策略（4）").waitFor();
      const badges = await page.getByText(PRIMARY_BADGE, { exact: true }).count();
      const onDividend = (await page.locator("li").filter({ hasText: "高股息低波动" }).getByText(PRIMARY_BADGE, { exact: true }).count()) === 1;
      await row("高股息低波动").click();
      await dialog().getByText("股息率高于 4%").waitFor();
      const fresh = (await dialog().innerText()).includes("股息率高于 4%");
      await dialog().getByRole("button", { name: "关闭" }).click();
      return { pass: badges === 1 && onDividend && fresh, observed: `主策略徽标 ${badges} 个，在“高股息低波动”上：${onDividend}；弹窗是新正文：${fresh}` };
    });

    await ctx.step(page, "新建策略", "点右上角“新建策略”", "跳到问股的新对话，助手开场白引导口述策略（“我们来新建一个策略”），输入框可用", async () => {
      await page.getByRole("button", { name: "新建策略" }).click();
      await page.getByText("我们来新建一个策略", { exact: false }).first().waitFor({ timeout: 15_000 });
      const body = await text();
      const composerEnabled = await page.getByPlaceholder("给投资助手发送消息").isEnabled();
      const pass: boolean = path().startsWith("/chat") && composerEnabled;
      return { pass, observed: `地址 ${path()}；开场白：${body.slice(body.indexOf("我们来新建"), body.indexOf("我们来新建") + 40)}；输入框可用：${composerEnabled}` };
    });

    await ctx.dispose(context);
  },
};
export default scenario;
