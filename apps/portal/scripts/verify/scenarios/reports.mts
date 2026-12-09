/**
 * 报告库。预期来自 ReportLibrary 的实际行为：列表读文件库里的报告目录，按研究对象分组；点一份报告后地址带 ?report=…，
 * 右侧复用对话右栏的预览器显示正文；“下载”给出原文件；搜索只按名称过滤；预览面板的关闭会回到未选择状态。
 */
import type { Scenario } from "../harness.mts";

const scenario: Scenario = {
  area: "reports",
  title: "报告库",
  routes: ["/reports"],
  async run(ctx) {
    const context = await ctx.newContext();
    const page = await ctx.page(context);
    const url = () => new URL(page.url());
    const rail = () => page.getByRole("complementary", { name: "研究报告" });
    const preview = () => page.getByRole("complementary", { name: "制品预览" });
    const search = () => page.getByRole("textbox", { name: "搜索报告" });

    await ctx.login(page);
    await ctx.open(page, "/reports");
    await rail().waitFor();

    await ctx.step(page, "打开报告库", "登录后打开 /reports", "左栏“报告”下有一个分组“每日复盘”，计数 1，里面有报告“每日复盘”；右侧提示“从左侧选择一份报告，或按研究对象查看。”", async () => {
      await ctx.waitLoaded(page, "加载报告…");
      const railText = (await rail().innerText()).replace(/\s+/g, " ");
      const body = await ctx.text(page);
      const pass = railText.includes("每日复盘 1") && body.includes("从左侧选择一份报告");
      return { pass, observed: `左栏：${railText.slice(0, 60)}；右侧提示：${body.includes("从左侧选择一份报告") ? "有" : "没有"}` };
    });

    await ctx.step(page, "打开一份报告", "点左栏的“每日复盘”", "地址变成 /reports?report=…；右侧标题“每日复盘”，下方显示报告正文（Markdown 渲染后有一级标题“每日复盘”）", async () => {
      await rail().getByRole("button", { name: /每日复盘/ }).last().click();
      await preview().waitFor();
      await preview().getByRole("heading", { name: "每日复盘" }).first().waitFor();
      await ctx.waitLoaded(page, "正在打开报告…");
      const heading = await page.getByRole("heading", { name: "每日复盘", exact: true }).count();
      const text = (await preview().innerText()).replace(/\s+/g, " ");
      const pass: boolean = url().searchParams.get("report") !== null && heading >= 1 && text.includes("Mock report preview");
      return { pass, observed: `地址 ${url().pathname}${url().search}；预览文字：${text.slice(0, 90)}` };
    });

    await ctx.step(page, "下载报告", "点右上角“下载”", "浏览器下载到 daily-review.md", async () => {
      const downloading = page.waitForEvent("download", { timeout: 15_000 });
      await page.getByRole("button", { name: "下载", exact: true }).first().click();
      const name = (await downloading).suggestedFilename();
      return { pass: name === "daily-review.md", observed: `下载文件名 ${name}` };
    });

    await ctx.step(page, "搜索不到", "在“搜索报告”里输入一个不存在的名字", "左栏提示“没有匹配的报告。”；右侧已打开的报告保持不变", async () => {
      await search().fill("不存在的报告zz");
      await rail().getByText("没有匹配的报告。").waitFor();
      const stillOpen = await preview().count();
      const pass = stillOpen === 1;
      return { pass, observed: `左栏提示“没有匹配的报告。”；右侧预览${stillOpen ? "仍在" : "消失"}` };
    });

    await ctx.step(page, "搜索命中并折叠分组", "把搜索词改成“复盘”，再点分组标题“每日复盘”", "搜索词“复盘”能匹配到这一份；点分组后条目收起（展开状态为否），再点一次重新展开", async () => {
      await search().fill("复盘");
      await rail().getByRole("button", { name: /每日复盘/ }).last().waitFor();
      const group = rail().getByRole("button", { name: /^每日复盘/ }).first();
      await group.click();
      await page.waitForFunction(() => document.querySelector('[aria-label="研究报告"] button[aria-expanded="false"]') !== null);
      const collapsed = await rail().getByRole("button", { name: /每日复盘/ }).count() === 1;
      await group.click();
      await rail().getByRole("button", { name: /每日复盘/ }).last().waitFor();
      return { pass: collapsed, observed: `折叠后分组下${collapsed ? "不再显示" : "仍显示"}报告条目；重新展开后条目恢复` };
    });

    await ctx.step(page, "刷新后仍是这份报告", "清空搜索，按刷新", "地址仍带 ?report=…，右侧自动重新打开“每日复盘”并显示正文", async () => {
      await search().fill("");
      await page.reload({ waitUntil: "load" });
      await preview().waitFor();
      await ctx.waitLoaded(page, "正在打开报告…");
      await preview().getByText("Mock report preview").waitFor();
      const text = (await preview().innerText()).replace(/\s+/g, " ");
      return { pass: text.includes("Mock report preview"), observed: `地址 ${url().pathname}${url().search}；刷新后预览文字：${text.slice(0, 60)}` };
    });

    await ctx.step(page, "地址栏打开不存在的报告", "在地址栏把 report 参数改成一个不存在的编号", "不报错、不白屏；右侧回到“从左侧选择一份报告”的未选择状态", async () => {
      await ctx.open(page, "/reports?report=report%3Ano-such-report-zz");
      await ctx.waitLoaded(page, "正在加载报告…");
      const body = await ctx.text(page);
      const pass = body.includes("从左侧选择一份报告") && (await preview().count()) === 0;
      return { pass, observed: `右侧预览面板 ${(await preview().count())} 个；页面文字：${body.slice(body.indexOf("报告按研究对象") + 9, body.indexOf("报告按研究对象") + 50)}` };
    });

    await ctx.step(page, "关闭预览", "再打开“每日复盘”，点预览面板右上角的关闭按钮", "回到未选择状态；地址上的 report 参数被去掉", async () => {
      await rail().getByRole("button", { name: /每日复盘/ }).last().click();
      await preview().waitFor();
      await preview().getByRole("button", { name: "关闭制品预览" }).click();
      await preview().waitFor({ state: "detached" });
      const body = await ctx.text(page);
      const pass: boolean = url().searchParams.get("report") === null && body.includes("从左侧选择一份报告");
      return { pass, observed: `地址 ${url().pathname}${url().search}；右侧提示“从左侧选择一份报告”：${body.includes("从左侧选择一份报告")}` };
    });

    await ctx.step(page, "在对话中继续", "打开“每日复盘”，点右上角“在对话中继续”", "跳到问股的新对话，输入框上方出现引用标记“文件 每日复盘”，地址上的引用参数已被清掉", async () => {
      await rail().getByRole("button", { name: /每日复盘/ }).last().click();
      await preview().waitFor();
      await page.getByRole("button", { name: "在对话中继续" }).click();
      await page.getByLabel("本轮引用上下文").waitFor({ timeout: 15_000 });
      const chip = (await page.getByLabel("本轮引用上下文").innerText()).replace(/\s+/g, " ");
      const pass: boolean = url().pathname === "/chat" && chip.includes("文件") && chip.includes("每日复盘") && url().searchParams.get("contextId") === null;
      return { pass, observed: `地址 ${url().pathname}${url().search}；引用标记：“${chip}”` };
    });

    await ctx.dispose(context);
  },
};
export default scenario;
