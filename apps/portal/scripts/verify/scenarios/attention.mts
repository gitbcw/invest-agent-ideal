/**
 * 待办（/attention）。预期来自页面的实际行为：
 * - 两个标签：待处理 = 需要处理 + 系统处理中，提醒 = 交付提醒；数字是未处理条数；
 * - 失败类卡片有「直接关闭」「在对话中继续」，交付兜底类卡片有「查看任务」「已知悉」，提醒类卡片没有对话入口；
 * - 关闭是持久的：刷新后不再出现；左侧导航「待办」上的红点是“需要处理”的条数。
 * 数据来自模拟连接器的 attention.* 命令（初始三个标签各一条）。
 */
import type { Scenario } from "../harness.mts";

const scenario: Scenario = {
  area: "attention",
  title: "待办",
  routes: ["/attention"],
  async run(ctx) {
    const context = await ctx.newContext();
    const page = await ctx.page(context);
    const openAttention = async () => {
      await ctx.open(page, "/attention");
      await ctx.waitLoaded(page, "加载待处理事项…");
    };
    const text = () => ctx.text(page);
    const tab = (name: string) => page.locator("header").getByRole("button", { name: new RegExp(`^${name}`) });
    const card = (title: string, occurrence = 0) => page.getByRole("article").filter({ has: page.getByRole("heading", { name: title }) }).nth(occurrence);
    const navBadge = async () => (await page.getByRole("navigation", { name: "主导航" }).getByRole("button", { name: "待办" }).innerText()).replace(/\s+/g, "");
    const report = (checks: Record<string, boolean>, extra = "") => ({
      pass: Object.values(checks).every(Boolean),
      observed: `${Object.entries(checks).map(([name, ok]) => `${name}=${ok ? "是" : "否"}`).join("，")}${extra ? `；${extra}` : ""}`,
    });

    await ctx.login(page);
    await openAttention();
    await ctx.step(page, "有待办事项", "登录后在地址栏打开 /attention", "默认停在「待处理」：需要处理 1 条、系统处理中 1 条；失败卡片带「连续 3 次」标记，写明微信提醒已记录；左侧导航「待办」上红点是 1", async () => {
      const body = await text();
      const failure = card("定时任务失败：每周复盘汇总");
      return report({
        待处理标签: body.includes("待处理（2）"),
        提醒标签: body.includes("提醒（1）"),
        失败卡片: await failure.count() === 1,
        连续次数: body.includes("连续 3 次"),
        微信提醒: body.includes("微信提醒：已记录，送达情况请看投递记录"),
        对话入口: await failure.getByRole("button", { name: "在对话中继续" }).count() === 1,
        导航红点: (await navBadge()) === "待办1",
      });
    });

    await ctx.step(page, "提醒标签", "点「提醒」", "只列出交付提醒；卡片上只有「查看任务」「已知悉」，没有「在对话中继续」", async () => {
      await tab("提醒").click();
      const target = card("复盘成果未送达：早盘简报", 0);
      await target.waitFor();
      const body = await text();
      return report({
        提醒卡片: body.includes("微信自动补发已停止，避免发送过期内容"),
        失败卡片不在此标签: !body.includes("定时任务失败：每周复盘汇总"),
        查看任务: await target.getByRole("link", { name: "查看任务" }).getAttribute("href") === "/automations/task-morning-brief",
        已知悉: await target.getByRole("button", { name: "已知悉" }).count() === 1,
        没有对话入口: await target.getByRole("button", { name: "在对话中继续" }).count() === 0,
      });
    });

    await ctx.step(page, "已知悉一条提醒", "点提醒卡片上的「已知悉」", "卡片消失，「提醒」标签不再带数字，区域显示「没有需要查看的提醒。」", async () => {
      await card("复盘成果未送达：早盘简报", 0).getByRole("button", { name: "已知悉" }).click();
      await page.getByText("没有需要查看的提醒。").waitFor();
      const body = await text();
      return report({ 卡片消失: !body.includes("复盘成果未送达"), 标签不带数字: !body.includes("提醒（"), 空状态文字: body.includes("没有需要查看的提醒。") }, `标签文字「${(await tab("提醒").innerText()).trim()}」`);
    });

    await ctx.step(page, "在对话中继续", "回到「待处理」，点失败卡片上的「在对话中继续」", "跳到问股页并选中这条事项专用会话，自动发出一条「请分析这次任务失败的原因，并给出处理建议。」；地址里的 autosend 标记用完即清掉", async () => {
      await tab("待处理").click();
      await card("定时任务失败：每周复盘汇总").getByRole("button", { name: "在对话中继续" }).click();
      await page.waitForURL((url) => url.pathname === "/chat" && url.searchParams.get("conversationId")?.startsWith("attention-"), { timeout: 20_000 });
      const landed = new URL(page.url());
      const conversationId = landed.searchParams.get("conversationId") ?? "";
      // 等问股页把会话选好（或放弃）。
      await new Promise((resolve) => setTimeout(resolve, 4000));
      const body = await text();
      const settled = new URL(page.url());
      const autoSent = body.includes("请分析这次任务失败的原因，并给出处理建议。");
      // 模拟连接器的会话列表是只读夹具，里面没有这条新建的问题处理会话，问股页选不中它。
      const verifiable = autoSent;
      if (!verifiable) {
        return { pass: false, observed: `验不了：点击后页面跳到 /chat?conversationId=${conversationId}（专用会话编号已带到，autosend 标记落地后被清除=${!settled.searchParams.has("autosend")}）；但模拟连接器的会话列表是固定夹具，不含待办新建的会话，问股页选不中它，随后回到空白新对话并清掉地址参数（最终地址 ${settled.pathname}${settled.search || "（无参数）"}）。自动发送分析请求需要真实连接器才能验证。` };
      }
      return report({ 会话被选中: settled.searchParams.get("conversationId") === conversationId, 自动发出分析请求: autoSent }, `地址 ${settled.pathname}${settled.search}`);
    });

    await ctx.step(page, "开会话不等于关闭", "按浏览器后退回到待办", "失败事项仍在（打开会话不会自动关闭它）", async () => {
      await page.goBack({ waitUntil: "load" });
      await page.getByRole("heading", { name: "待处理", exact: true }).waitFor();
      await ctx.waitLoaded(page, "加载待处理事项…");
      const body = await text();
      return report({ 地址: new URL(page.url()).pathname === "/attention", 失败卡片仍在: body.includes("定时任务失败：每周复盘汇总"), 标签: body.includes("待处理（2）") });
    });

    await ctx.step(page, "直接关闭", "点失败卡片上的「直接关闭」", "卡片消失，「待处理」数字减 1", async () => {
      await card("定时任务失败：每周复盘汇总").getByRole("button", { name: "直接关闭" }).click();
      await card("定时任务失败：每周复盘汇总").waitFor({ state: "detached" });
      const body = await text();
      return report({ 卡片消失: !body.includes("定时任务失败：每周复盘汇总"), 标签减一: body.includes("待处理（1）") }, `标签「${body.includes("待处理（1）") ? "待处理（1）" : "数字不是 1"}」`);
    });

    await ctx.step(page, "导航红点跟着更新", "承接上一步（没有刷新页面），看左侧导航「待办」", "需要处理的事项已清零，导航「待办」上的红点消失", async () => {
      const badge = await navBadge();
      return report({ 红点消失: badge === "待办" }, `导航按钮文字「${badge}」`);
    });

    await ctx.step(page, "关闭后刷新", "按刷新", "已关闭的失败事项不再出现，仍在的是系统处理中那一条；导航红点不再出现", async () => {
      await page.reload({ waitUntil: "load" });
      await ctx.waitLoaded(page, "加载待处理事项…");
      const body = await text();
      return report({ 失败卡片不再出现: !body.includes("定时任务失败：每周复盘汇总"), 剩一张卡片: (await page.getByRole("article").count()) === 1, 导航无红点: (await navBadge()) === "待办" }, `待处理下剩余 ${await page.getByRole("article").count()} 张卡片`);
    });

    await ctx.step(page, "全部处理完", "点剩下那张卡片上的「已知悉」", "显示「没有需要你处理的事项。」，「待处理」标签不带数字", async () => {
      await page.getByRole("article").first().getByRole("button", { name: "已知悉" }).click();
      await page.getByText("没有需要你处理的事项。").waitFor();
      const body = await text();
      return report({ 没有卡片: (await page.getByRole("article").count()) === 0, 标签不带数字: !body.includes("待处理（"), 空状态文字: body.includes("没有需要你处理的事项。") });
    });

    await ctx.step(page, "空状态持久", "按刷新，再点「提醒」看一眼", "两个标签都是空的，导航没有红点", async () => {
      await page.reload({ waitUntil: "load" });
      await ctx.waitLoaded(page, "加载待处理事项…");
      const pendingEmpty = (await text()).includes("没有需要你处理的事项。");
      await tab("提醒").click();
      await page.getByText("没有需要查看的提醒。").waitFor();
      return report({ 刷新后待处理为空: pendingEmpty, 提醒为空: (await text()).includes("没有需要查看的提醒。"), 导航无红点: (await navBadge()) === "待办" });
    });

    await ctx.dispose(context);
  },
};
export default scenario;
