/**
 * 技能。预期来自 SkillsPanel 的实际行为：启用的技能排在前、禁用的排在后并保留“已禁用”徽标；点卡片打开技能说明；
 * 禁用/删除只在弹窗里、且只对私有技能开放；被定时任务引用的技能不能删；“待启用”里的私有技能可以一键启用；
 * “新建技能”跳到对话里由助手引导。夹具里“财报检查清单”的升级固定出错，用来看出错的提示。
 */
import type { Scenario } from "../harness.mts";

const scenario: Scenario = {
  area: "skills",
  title: "技能",
  routes: ["/workspace"],
  async run(ctx) {
    const context = await ctx.newContext();
    const page = await ctx.page(context);
    const path = () => new URL(page.url()).pathname;
    const heading = () => page.getByRole("heading", { name: /助手当前的技能/ }).innerText();
    const cards = () => page.locator("section").filter({ has: page.getByRole("heading", { name: /助手当前的技能/ }) }).locator("div.cursor-pointer");
    const cardNames = async () => (await cards().allInnerTexts()).map((text) => text.split("\n")[0].trim());
    const info = (name: string) => page.getByRole("dialog", { name: `${name}技能说明` });
    const notice = () => page.getByRole("button", { name: "关闭提示" }).locator("..").innerText();
    const error = () => page.getByRole("button", { name: "关闭错误" }).locator("..").innerText();
    const openInfo = async (name: string) => {
      await page.getByRole("heading", { name: /助手当前的技能/ }).waitFor();
      await cards().filter({ hasText: new RegExp(`^${name}`) }).first().click();
      await info(name).waitFor();
    };
    const closeInfo = async (name: string) => {
      await info(name).getByRole("button", { name: "关闭技能说明" }).click();
      await info(name).waitFor({ state: "detached" });
    };

    await ctx.login(page);
    await ctx.open(page, "/workspace");
    await page.getByRole("heading", { name: /助手当前的技能/ }).waitFor();

    await ctx.step(page, "打开技能页", "登录后打开 /workspace", "标题“技能管理”；“待启用（1）”里有 1 个私有技能；“助手当前的技能（5）”；每张卡片带“预置/私有”和“已启用/已禁用”徽标", async () => {
      const body = await ctx.text(page);
      const names = await cardNames();
      const pass = body.includes("待启用（1）") && body.includes("龙虎榜跟踪") && (await heading()).includes("（5）") && names.length === 5;
      return { pass, observed: `技能卡片：${names.join("、")}；页面含“待启用（1）”：${body.includes("待启用（1）")}` };
    });

    await ctx.step(page, "禁用的技能排在后面", "看技能卡片的顺序", "启用的 3 个在前（技术面分析、宏观分析、财报检查清单），“已禁用”的 2 个在后（基本面分析、周度持仓复盘）", async () => {
      const names = await cardNames();
      const expected = ["技术面分析", "宏观分析", "财报检查清单", "基本面分析", "周度持仓复盘"];
      const pass = names.join("|") === expected.join("|");
      const badges = await cards().allInnerTexts();
      return { pass, observed: `顺序：${names.join("、")}；末两张带“已禁用”：${badges.slice(3).every((text) => text.includes("已禁用"))}` };
    });

    await ctx.step(page, "打开技能说明", "点“宏观分析”卡片", "弹出“宏观分析技能说明”：注明“系统提供的技能”，有“试试看”的示例问题，底部显示“当前版本 v1”和“在对话中继续”", async () => {
      await openInfo("宏观分析");
      const body = await info("宏观分析").innerText();
      const pass = body.includes("系统提供的技能") && body.includes("试试看") && body.includes("当前版本 v1") && body.includes("在对话中继续");
      await closeInfo("宏观分析");
      return { pass, observed: `弹窗文字：${body.replace(/\s+/g, " ").slice(0, 110)}…` };
    });

    await ctx.step(page, "预置技能不能禁用或删除", "点“技术面分析”卡片", "弹窗里只有“在对话中继续”，没有“禁用”“删除”按钮", async () => {
      await openInfo("技术面分析");
      const disable = await info("技术面分析").getByRole("button", { name: "禁用", exact: true }).count();
      const remove = await info("技术面分析").getByRole("button", { name: "删除" }).count();
      const keep = await info("技术面分析").getByRole("button", { name: "在对话中继续" }).count();
      await closeInfo("技术面分析");
      return { pass: disable === 0 && remove === 0 && keep === 1, observed: `弹窗里“禁用”按钮 ${disable} 个、“删除”按钮 ${remove} 个、“在对话中继续” ${keep} 个` };
    });

    await ctx.step(page, "升级出错", "点“财报检查清单”卡片上的“升级到 v3”", "页面出现红色错误条，写明出错原因和错误码；技能仍显示当前版本 v2", async () => {
      await page.getByRole("button", { name: "升级到 v3" }).click();
      await page.getByRole("button", { name: "关闭错误" }).waitFor();
      const message = (await error()).replace(/\s+$/, "");
      await openInfo("财报检查清单");
      const version = (await info("财报检查清单").innerText()).includes("当前版本 v2");
      await closeInfo("财报检查清单");
      const pass = message.includes("新版本内容读取失败") && message.includes("INTERNAL_ERROR") && version;
      return { pass, observed: `错误条：“${message}”；弹窗仍是 v2：${version}` };
    });

    await ctx.step(page, "关闭错误提示", "点错误条右侧的“关闭错误”", "错误条消失", async () => {
      await page.getByRole("button", { name: "关闭错误" }).click();
      return { pass: (await page.getByRole("button", { name: "关闭错误" }).count()) === 0, observed: "错误条已消失" };
    });

    await ctx.step(page, "禁用私有技能", "点“财报检查清单”，在弹窗里点“禁用”", "弹窗关闭；出现绿色提示“已禁用 财报检查清单”；该卡片移到禁用一组（排到“基本面分析”后面）并带“已禁用”徽标", async () => {
      await openInfo("财报检查清单");
      await info("财报检查清单").getByRole("button", { name: "禁用", exact: true }).click();
      await page.getByText("已禁用 财报检查清单", { exact: true }).waitFor();
      await ctx.waitLoaded(page, "加载…");
      const names = await cardNames();
      const card = await cards().filter({ hasText: "财报检查清单" }).innerText();
      const order = names.join("|") === "技术面分析|宏观分析|基本面分析|财报检查清单|周度持仓复盘";
      const upgradeLeft = await page.getByRole("button", { name: "升级到 v3" }).count();
      const pass = order && card.includes("已禁用");
      return { pass, observed: `提示：“${(await notice()).trim()}”；卡片顺序：${names.join("、")}；禁用后卡片上仍有“升级到 v3”按钮：${upgradeLeft} 个` };
    });

    await ctx.step(page, "刷新后仍是禁用", "按刷新", "卡片顺序不变：“财报检查清单”仍在禁用一组并带“已禁用”徽标", async () => {
      await page.reload({ waitUntil: "load" });
      await page.getByRole("heading", { name: /助手当前的技能/ }).waitFor();
      await ctx.waitLoaded(page, "加载…");
      const names = await cardNames();
      const card = await cards().filter({ hasText: "财报检查清单" }).innerText();
      const pass = names.join("|") === "技术面分析|宏观分析|基本面分析|财报检查清单|周度持仓复盘" && card.includes("已禁用");
      return { pass, observed: `卡片顺序：${names.join("、")}；“财报检查清单”带“已禁用”：${card.includes("已禁用")}` };
    });

    await ctx.step(page, "被任务引用的技能不能删除", "点“周度持仓复盘”，看弹窗底部的“删除”按钮", "“删除”按钮是灰的点不动，悬停提示“有 1 个任务引用此技能；请先调整任务依赖”；“启用”按钮可用", async () => {
      await openInfo("周度持仓复盘");
      const remove = info("周度持仓复盘").getByRole("button", { name: "删除" });
      const disabled = await remove.isDisabled();
      const title = await remove.getAttribute("title");
      const enableEnabled = await info("周度持仓复盘").getByRole("button", { name: "启用", exact: true }).isEnabled();
      await closeInfo("周度持仓复盘");
      return { pass: disabled && (title ?? "").includes("有 1 个任务引用此技能") && enableEnabled, observed: `删除按钮不可点：${disabled}；提示：“${title ?? "无"}”；启用按钮可用：${enableEnabled}` };
    });

    await ctx.step(page, "启用待启用的技能", "点“待启用”里“龙虎榜跟踪”的“启用”", "出现提示“已启用 龙虎榜跟踪”；“待启用”区块消失；技能数变成 6", async () => {
      await page.getByRole("button", { name: "启用", exact: true }).first().click();
      await page.getByText("已启用 龙虎榜跟踪", { exact: true }).waitFor();
      await ctx.waitLoaded(page, "加载…");
      const body = await ctx.text(page);
      const pass = !body.includes("待启用（") && (await heading()).includes("（6）");
      return { pass, observed: `标题“${await heading()}”；页面还有“待启用”：${body.includes("待启用（")}` };
    });

    await ctx.step(page, "删除私有技能", "点“龙虎榜跟踪”，在弹窗里点“删除”", "出现提示“已删除 龙虎榜跟踪”；技能数变回 5，卡片里不再有“龙虎榜跟踪”", async () => {
      await openInfo("龙虎榜跟踪");
      await info("龙虎榜跟踪").getByRole("button", { name: "删除" }).click();
      await page.getByText("已删除 龙虎榜跟踪", { exact: true }).waitFor();
      await ctx.waitLoaded(page, "加载…");
      const names = await cardNames();
      const pass = (await heading()).includes("（5）") && !names.includes("龙虎榜跟踪");
      return { pass, observed: `标题“${await heading()}”；卡片：${names.join("、")}；删除前没有确认框` };
    });

    await ctx.step(page, "新建技能", "点右上角“新建技能”", "跳到问股的新对话，助手开场白引导描述技能（“我们来新建一个技能”），输入框可用", async () => {
      await page.getByRole("button", { name: "新建技能" }).click();
      await page.getByText("我们来新建一个技能", { exact: false }).first().waitFor({ timeout: 15_000 });
      const enabled = await page.getByPlaceholder("给投资助手发送消息").isEnabled();
      return { pass: path() === "/chat" && enabled, observed: `地址 ${path()}；输入框可用：${enabled}` };
    });

    await ctx.dispose(context);
  },
};
export default scenario;
