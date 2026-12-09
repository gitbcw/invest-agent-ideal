/**
 * 使用手册（/manual）与规则巡检（/patrol → /automations?view=patrol）。
 *
 * 使用手册的预期来自 ManualShell：入口在账户菜单；有「网页查看」「文档查看」两种看法，
 * 文档查看内嵌 PDF、可切成 Markdown，并能下载 MD / PDF；看法不记忆，刷新回到网页查看。
 *
 * 规则巡检的预期来自 PatrolShell：旧地址 /patrol 跳到任务页的「规则巡检」视图；可以新建、编辑、启停、
 * 试运行、删除规则和手动巡检；规则为空时「立即巡检」不可点。数据来自模拟连接器的 rule_patrol.* 命令。
 */
import { readFileSync } from "node:fs";
import type { Locator } from "playwright-core";
import type { Scenario } from "../harness.mts";

const scenario: Scenario = {
  area: "manual",
  title: "使用手册与规则巡检",
  routes: ["/manual", "/patrol"],
  async run(ctx) {
    const context = await ctx.newContext();
    const page = await ctx.page(context);
    const report = (checks: Record<string, boolean>, extra = "") => ({
      pass: Object.values(checks).every(Boolean),
      observed: `${Object.entries(checks).map(([name, ok]) => `${name}=${ok ? "是" : "否"}`).join("，")}${extra ? `；${extra}` : ""}`,
    });
    const openAccountMenuItem = async (name: string) => {
      await page.getByRole("navigation", { name: "主导航" }).getByText(ctx.user.username, { exact: true }).click();
      await page.getByRole("menuitem", { name }).click();
    };

    // ---------- 使用手册 ----------
    await ctx.login(page);
    await ctx.open(page, "/attention");
    await ctx.step(page, "打开使用手册（网页查看）", "在待办页点左下角账户按钮，再点菜单里的「使用手册」", "进入使用手册，默认是「网页查看」：产品介绍、最终目标、核心优势、新手引导 4 步、最终为您实现和风险说明都在", async () => {
      await openAccountMenuItem("使用手册");
      await page.waitForURL((url) => url.pathname === "/manual");
      await page.getByRole("heading", { name: "核心优势" }).waitFor();
      const body = await ctx.text(page);
      const stepsShown = await page.locator("ol li").count();
      return report({
        标题: body.includes("AI 投资决策分析助手"),
        最终目标: body.includes("标的异常主动触达，辅助纠正目标偏移，释放个人精力。"),
        三项核心优势: ["资产配置管理", "个性化投资分析决策", "复盘和盯盘持续沉淀"].every((name) => body.includes(name)),
        新手引导四步: body.includes("新手引导：4 步完成设置") && stepsShown === 4,
        最终为您实现: body.includes("最终为您实现"),
        风险说明: body.includes("投资有风险，最终决策需由用户自行确认"),
      }, `新手引导 ${stepsShown} 步`);
    });

    await ctx.step(page, "返回聊天", "点左上角的「‹」（返回聊天）", "回到问股页", async () => {
      await page.getByRole("button", { name: "返回聊天" }).click();
      await page.waitForURL((url) => url.pathname === "/chat");
      return report({ 回到问股页: new URL(page.url()).pathname === "/chat" }, `地址 ${new URL(page.url()).pathname}`);
    });

    await ctx.step(page, "文档查看：内嵌 PDF", "后退回手册，点「文档查看」", "默认停在 PDF：页面里内嵌使用手册的 PDF，这份文件按地址能直接打开", async () => {
      await page.goBack({ waitUntil: "load" });
      await page.getByRole("button", { name: "文档查看" }).click();
      const pdf = page.locator('object[type="application/pdf"]');
      await pdf.waitFor();
      const pdfSource = await pdf.getAttribute("data");
      const direct = await page.request.get(`${ctx.base}${pdfSource ?? ""}`);
      return report({
        内嵌的PDF地址: pdfSource === "/manual/invest-agent-user-manual.pdf",
        占满预览区: (await pdf.boundingBox())?.height ?? 0 > 500,
        PDF能打开: direct.status() === 200 && (direct.headers()["content-type"] ?? "").includes("application/pdf"),
      }, `PDF 直接打开：${direct.status()} ${direct.headers()["content-type"]}`);
    });

    await ctx.step(page, "文档查看：Markdown", "点「Markdown」", "是一篇文档：大标题是手册名，章节与网页查看一致，并多一行更新日期和风险说明", async () => {
      await page.getByRole("button", { name: "Markdown", exact: true }).click();
      const article = page.locator("article");
      await article.getByRole("heading", { name: "核心优势" }).waitFor();
      const articleText = (await article.innerText()).replace(/\s+/g, " ");
      const headings = await article.getByRole("heading").allInnerTexts();
      return report({
        大标题: headings[0] === "AI 投资决策分析助手",
        章节: ["核心优势", "新手引导：4 步完成设置", "最终为您实现"].every((name) => headings.includes(name)),
        更新日期: articleText.includes("更新日期：2026-07-13"),
        风险说明: articleText.includes("投资有风险"),
      }, `文档章节：${headings.join(" / ")}`);
    });

    await ctx.step(page, "Markdown 文档的排版", "承接上一步，看这篇文档的样子", "像一份排版好的手册：大标题、章节标题、正文有层级差别；不露出 Markdown 源码记号（例如 **）", async () => {
      const article = page.locator("article");
      const articleText = (await article.innerText()).replace(/\s+/g, " ");
      const size = async (locator: Locator) => Number.parseFloat(await locator.evaluate((node) => getComputedStyle(node).fontSize));
      const titleSize = await size(article.getByRole("heading", { level: 1 }));
      const chapterSize = await size(article.getByRole("heading", { name: "核心优势", exact: true }));
      const bodySize = await size(article.locator("p").first());
      return report({ 大标题比正文大: titleSize > bodySize, 章节标题比正文大: chapterSize > bodySize, 没有露出源码记号: !articleText.includes("**") }, `字号：大标题 ${titleSize}px，章节标题 ${chapterSize}px，正文 ${bodySize}px；正文里有 ${((articleText.match(/\*\*/g) ?? []).length / 2).toFixed(0)} 处露出 **`);
    });

    await ctx.step(page, "下载 MD", "点「下载 MD」", "下载到 invest-agent-user-manual.md，内容与网页查看的文字一致", async () => {
      const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "下载 MD" }).click()]);
      const content = readFileSync((await download.path()) ?? "", "utf8");
      const required = ["# AI 投资决策分析助手", "## 核心优势", "### 资产配置管理", "## 新手引导：4 步完成设置", "### 4. 开启分析与提醒", "## 最终为您实现", "更新日期：2026-07-13", "投资有风险，最终决策需由用户自行确认"];
      const missing = required.filter((part) => !content.includes(part));
      return report({ 文件名: download.suggestedFilename() === "invest-agent-user-manual.md", 内容完整: missing.length === 0 }, `文件名 ${download.suggestedFilename()}，${content.length} 个字符${missing.length ? `；缺少：${missing.join("、")}` : ""}`);
    });

    await ctx.step(page, "下载 PDF", "点「下载 PDF」", "下载到 invest-agent-user-manual.pdf，是一份真正的 PDF 文件", async () => {
      const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "下载 PDF" }).click()]);
      const bytes = readFileSync((await download.path()) ?? "");
      return report({ 文件名: download.suggestedFilename() === "invest-agent-user-manual.pdf", 是PDF文件: bytes.subarray(0, 5).toString() === "%PDF-" && bytes.length > 10_000 }, `文件名 ${download.suggestedFilename()}，${bytes.length} 字节，文件头 ${bytes.subarray(0, 8).toString()}`);
    });

    await ctx.step(page, "刷新后回到网页查看", "按刷新", "回到默认的「网页查看」（看法不记忆），内容仍在", async () => {
      await page.reload({ waitUntil: "load" });
      await page.getByRole("heading", { name: "核心优势" }).waitFor();
      return report({ 网页查看: (await page.getByRole("button", { name: "网页查看" }).evaluate((node) => (node.getAttribute("class") ?? "").includes("shadow-sm"))), 内容仍在: (await ctx.text(page)).includes("资产配置管理") });
    });

    // ---------- 规则巡检 ----------
    const PATROL = "/automations?view=patrol";
    const openPatrol = async () => {
      await ctx.open(page, PATROL);
      await page.getByRole("heading", { name: "到价规则巡检面板" }).waitFor();
      await ctx.waitLoaded(page, "加载中...");
      await page.getByRole("cell", { name: "600519" }).waitFor();
      await waitStats();
    };
    /** 等顶部统计卡拿到数字（加载中时显示“-”）。 */
    const waitStats = () => page.waitForFunction(() => {
      const card = [...document.querySelectorAll("div")].find((node) => node.textContent === "规则总数")?.parentElement;
      return /^规则总数\d+$/.test(card?.textContent ?? "");
    });
    const statCard = async (label: string) => (await page.getByText(label, { exact: true }).locator("..").locator(":scope > div").nth(1).innerText()).trim();
    const ruleRow = (code: string) => page.getByRole("row").filter({ hasText: code });
    const rulesTable = () => page.getByRole("heading", { name: "我的规则" }).locator("../..").locator("table");
    const bodyText = () => ctx.text(page);

    await ctx.step(page, "旧地址跳到规则巡检", "在地址栏打开旧地址 /patrol", "跳到任务页的「规则巡检」视图：3 条规则、启用 2 条，自动节奏每 5 分钟；运行历史 3 条，失败那条写明原因", async () => {
      await page.goto(`${ctx.base}/patrol`, { waitUntil: "load" });
      await openPatrol();
      const body = await bodyText();
      const historyRows = await page.getByRole("heading", { name: "运行历史" }).locator("..").locator("tbody tr").count();
      return report({
        地址: new URL(page.url()).pathname + new URL(page.url()).search === PATROL,
        规则巡检选中: await page.getByRole("link", { name: "规则巡检" }).getAttribute("aria-current") === "page",
        规则总数3: (await statCard("规则总数")) === "3",
        启用中2: (await statCard("启用中")) === "2",
        自动节奏: body.includes("交易日盘中 · 每 5 分钟") && body.includes("交易时段每 5 分钟"),
        到价规则: (await rulesTable().innerText()).includes("上穿 ≥ 1500") && (await rulesTable().innerText()).includes("下破 ≤ 45"),
        均线规则: (await rulesTable().innerText()).includes("下破 25 日均线"),
        停用的规则: (await ruleRow("300750").innerText()).includes("已停用"),
        历史3条: historyRows === 3,
        历史有失败原因: body.includes("行情数据源超时，本轮未完成评估"),
        历史有已推送: body.includes("已推送"),
      });
    });

    await ctx.step(page, "新建规则", "点「新建规则」：先填 5 位代码和名称点「创建」；再改成 6 位代码但清空名称点「创建」；最后名称填「招商银行」、阈值 40 点「创建」", "前两次被页面拦下并说明原因（股票代码必须是 6 位数字 / 请填写股票名称），没有发出去；第三次成功：新规则出现在列表里、启用中，规则总数变 4", async () => {
      await page.getByRole("button", { name: "新建规则" }).click();
      const code = page.getByPlaceholder("600519");
      const name = page.getByPlaceholder("贵州茅台");
      const submit = () => page.getByRole("button", { name: "创建", exact: true }).click();
      await code.fill("60051");
      await name.fill("招商银行");
      await submit();
      await page.getByText("股票代码必须是 6 位数字（如 600519）").waitFor();
      await code.fill("600036");
      await name.fill("");
      await submit();
      await page.getByText("请填写股票名称").waitFor();
      await name.fill("招商银行");
      await page.getByPlaceholder("1600").fill("40");
      await page.getByLabel("触发条件").selectOption(">=");
      await submit();
      await page.getByText("新建到价规则").waitFor({ state: "detached" });
      await ruleRow("600036").waitFor();
      const row = (await ruleRow("600036").innerText()).replace(/\s+/g, " ");
      return report({ 表单已收起: (await page.getByText("新建到价规则").count()) === 0, 新规则在列表: row.includes("招商银行") && row.includes("上穿 ≥ 40") && row.includes("启用中"), 规则总数4: (await statCard("规则总数")) === "4" }, `新规则一行：${row}`);
    });

    await ctx.step(page, "编辑规则", "点「宁德时代」那行的编辑：股票代码和规则类型应是锁定的；把均线周期改成 300 点「保存修改」，再改成 20 点「保存修改」", "300 被页面拦下（均线周期必须是 2 到 250 之间的整数）；20 保存成功，列表显示「下破 20 日均线」", async () => {
      await ruleRow("300750").getByRole("button", { name: "编辑" }).click();
      await page.getByText("编辑规则（宁德时代）").waitFor();
      const codeLocked = await page.getByPlaceholder("600519").isDisabled();
      const typeLocked = await page.getByLabel("规则类型").isDisabled();
      await page.getByPlaceholder("25").fill("300");
      await page.getByRole("button", { name: "保存修改" }).click();
      await page.getByText("均线周期必须是 2 到 250 之间的整数").waitFor();
      await page.getByPlaceholder("25").fill("20");
      await page.getByRole("button", { name: "保存修改" }).click();
      await page.getByText("编辑规则（宁德时代）").waitFor({ state: "detached" });
      const row = (await ruleRow("300750").innerText()).replace(/\s+/g, " ");
      return report({ 代码锁定: codeLocked, 类型锁定: typeLocked, 保存后显示新周期: row.includes("下破 20 日均线"), 仍是停用: row.includes("已停用") }, `这一行：${row}`);
    });

    await ctx.step(page, "停用一条规则", "点「招商银行」那行的「启用中」", "状态变成「已停用」，整行变淡，启用中由 3 变 2", async () => {
      await ruleRow("600036").getByRole("button", { name: "启用中" }).click();
      await ruleRow("600036").getByRole("button", { name: "已停用" }).waitFor();
      return report({ 状态已停用: (await ruleRow("600036").innerText()).includes("已停用"), "启用中由3变2": (await statCard("启用中")) === "2" }, `启用中 ${await statCard("启用中")}`);
    });

    await ctx.step(page, "试运行（查当前价）", "点「贵州茅台」那行的试运行", "提示这条规则的当前价（样例行情 1523.5）和条件是否满足", async () => {
      await ruleRow("600519").getByRole("button", { name: "试运行" }).click();
      await page.locator(".bg-\\[\\#eef4ef\\]").waitFor();
      const note = (await page.locator(".bg-\\[\\#eef4ef\\]").first().innerText()).trim();
      return report({ 写出当前价: note.includes("1523.5"), 写出条件已满足: note.includes("条件已满足") }, `提示原文：「${note}」`);
    });

    await ctx.step(page, "立即巡检", "点右上角「立即巡检」", "出现手动巡检结果，列出命中的规则（贵州茅台、中国平安），并说明手动巡检不会推送", async () => {
      await page.getByRole("button", { name: "立即巡检" }).click();
      await page.getByText(/^手动巡检结果/).waitFor();
      const panel = (await page.getByText(/^手动巡检结果/).locator("..").innerText()).replace(/\s+/g, " ");
      return report({ 出现结果: true, 命中贵州茅台: panel.includes("贵州茅台（600519）"), 命中中国平安: panel.includes("中国平安（601318）"), 没有停用的规则: !panel.includes("招商银行") && !panel.includes("宁德时代") }, `结果面板：${panel.replace(/^手动巡检结果（[^）]*）/, "")}`);
    });

    await ctx.step(page, "删除规则要确认", "点「招商银行」那行的删除，先点「取消」；再点删除，点「确认删除」", "取消后规则还在；确认后规则从列表消失，规则总数变 3", async () => {
      await ruleRow("600036").getByRole("button", { name: "删除" }).click();
      await ruleRow("600036").getByRole("button", { name: "取消", exact: true }).click();
      const keptAfterCancel = (await ruleRow("600036").count()) === 1;
      await ruleRow("600036").getByRole("button", { name: "删除" }).click();
      await ruleRow("600036").getByRole("button", { name: "确认删除" }).click();
      await ruleRow("600036").waitFor({ state: "detached" });
      return report({ 取消后还在: keptAfterCancel, 确认后消失: (await ruleRow("600036").count()) === 0, 规则总数3: (await statCard("规则总数")) === "3" }, `规则总数 ${await statCard("规则总数")}`);
    });

    await ctx.step(page, "改动刷新后还在", "按刷新", "编辑过的均线周期、删除的规则都保持刷新前的样子", async () => {
      await page.reload({ waitUntil: "load" });
      await openPatrol();
      return report({ 周期仍是20: (await ruleRow("300750").innerText()).includes("下破 20 日均线"), 已删除的没有回来: (await ruleRow("600036").count()) === 0, 规则总数3: (await statCard("规则总数")) === "3", 启用中2: (await statCard("启用中")) === "2" }, `规则总数 ${await statCard("规则总数")}，启用中 ${await statCard("启用中")}`);
    });

    const other = await ctx.page(context);
    await ctx.step(other, "规则在别的标签页被删了", "新开一个标签页打开规则巡检（看到 3 条规则）；回到原标签页删除「宁德时代」；再到新标签页点「宁德时代」那行的试运行", "新标签页提示「试运行失败：规则不存在」——不会假装成功，也不会显示过期的行情", async () => {
      await ctx.open(other, PATROL);
      await other.getByRole("cell", { name: "300750" }).waitFor();
      await ruleRow("300750").getByRole("button", { name: "删除" }).click();
      await ruleRow("300750").getByRole("button", { name: "确认删除" }).click();
      await ruleRow("300750").waitFor({ state: "detached" });
      await other.getByRole("row").filter({ hasText: "300750" }).getByRole("button", { name: "试运行" }).click();
      await other.getByText(/^试运行失败/).waitFor();
      const note = (await other.getByText(/^试运行失败/).innerText()).trim();
      return report({ 失败提示: note.includes("试运行失败：规则不存在") }, `提示原文：「${note}」`);
    });

    await ctx.step(page, "规则清空", "在原标签页把剩下两条规则也删掉，然后刷新", "显示「还没有规则。…」，规则总数 0，启用中 0，「立即巡检」变灰点不动；刷新后仍是空的", async () => {
      for (const code of ["600519", "601318"]) {
        await ruleRow(code).getByRole("button", { name: "删除" }).click();
        await ruleRow(code).getByRole("button", { name: "确认删除" }).click();
        await ruleRow(code).waitFor({ state: "detached" });
      }
      const emptyText = page.getByText("还没有规则。点右上角「新建规则」", { exact: false });
      await emptyText.waitFor();
      await waitStats();
      const disabled = await page.getByRole("button", { name: "立即巡检" }).isDisabled();
      const stats = `规则总数 ${await statCard("规则总数")}，启用中 ${await statCard("启用中")}`;
      await page.reload({ waitUntil: "load" });
      await emptyText.waitFor();
      await waitStats();
      return report({ 空状态文字: true, 规则总数0: stats.includes("规则总数 0"), 启用中0: stats.includes("启用中 0"), 立即巡检不可点: disabled, 刷新后仍为空: (await rulesTable().count()) === 0 && (await statCard("规则总数")) === "0" }, `刷新后规则总数 ${await statCard("规则总数")}，立即巡检不可点=${await page.getByRole("button", { name: "立即巡检" }).isDisabled()}`);
    });

    await ctx.dispose(context);
  },
};
export default scenario;
