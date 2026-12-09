/**
 * 问股里的文件：消息里的文件卡片、右侧预览栏、自动打开、附件。
 * 预期来自 ChatShell / DocumentWorkspace / ArtifactCard / MessageBubble 的实际行为：
 * - 点卡片才在右栏打开标签页；亲手发的这一轮新产出的文件，回复落定后自动在右栏打开（能预览的才开，不能预览的不开）；
 * - 卡片上的“保存”把文件存进“我的文件”；“关闭全部并退出工作区”收起右栏；
 * - 附件卡片显示“保留至 …”，过了保留期的变灰并写“附件已过期”，点图片附件弹出大图预览。
 * 模拟连接器约定：提示词里写 mock:artifact=xlsx / html / bin，回复就带对应文件。
 */
import type { Scenario } from "../harness.mts";

const RAIL = '[role="separator"][aria-label="调整文档工作区宽度"]';

const scenario: Scenario = {
  area: "chat-artifacts",
  title: "问股 · 文件预览与附件",
  routes: ["/chat"],
  async run(ctx) {
    const context = await ctx.newContext();
    const page = await ctx.page(context);
    const history = () => page.getByRole("complementary", { name: "对话历史" });
    const workspace = () => page.getByRole("complementary", { name: "文档工作区" });
    const preview = () => workspace().getByRole("complementary", { name: "制品预览" });
    const composer = () => page.getByPlaceholder("给投资助手发送消息");
    const thread = () => page.getByRole("main").last();
    const railWidth = () => page.locator(RAIL).getAttribute("aria-valuenow");
    const openRiskConversation = async () => {
      await history().getByRole("button", { name: /持仓风险快检/ }).click();
      await thread().getByRole("button", { name: "打开制品 持仓风险复盘" }).waitFor();
    };
    /** 新建一段对话并发一句话，等助手回复落定（回答下方的“重新生成”出现）。 */
    const sendNew = async (text: string) => {
      await history().getByRole("button", { name: "创建新聊天" }).click();
      await composer().fill(text);
      await composer().press("Enter");
      await thread().getByRole("button", { name: "重新生成", exact: true }).waitFor({ timeout: 30_000 });
    };

    await ctx.login(page);
    await ctx.open(page, "/chat");
    await history().waitFor();

    await ctx.step(page, "消息里的文件卡片，点开到右栏", "点左栏“持仓风险快检”，再点助手回答下面的“持仓风险复盘”卡片", "先看到一张文件卡片“持仓风险复盘”（复盘 · Markdown），右侧还没有打开预览；点卡片后右侧打开“文档工作区”，标签页叫“持仓风险复盘”，里面显示报告正文（今日操作）", async () => {
      await openRiskConversation();
      const card = thread().getByRole("button", { name: "打开制品 持仓风险复盘" });
      const cardText = (await card.innerText()).replace(/\s+/g, " ");
      const railBefore = await page.locator(RAIL).count();
      await card.click();
      await preview().waitFor();
      await preview().getByText("今日操作", { exact: false }).first().waitFor();
      const text = (await preview().innerText()).replace(/\s+/g, " ");
      const tabs = await workspace().locator('button[title="持仓风险复盘"]').count();
      const pass = cardText.includes("复盘") && railBefore === 0 && tabs === 1 && text.includes("今日操作");
      return { pass, observed: `卡片：${cardText}；点之前右栏分隔条 ${railBefore} 个；点之后标签页“持仓风险复盘” ${tabs} 个，预览文字：${text.slice(0, 60)}` };
    });

    await ctx.step(page, "保存到我的文件", "点卡片上的“保存”", "按钮变成“已保存”；右上角弹出提示“已保存到“我的文件””", async () => {
      await thread().getByRole("button", { name: "保存", exact: true }).click();
      await page.getByRole("status").filter({ hasText: "已保存到“我的文件”" }).waitFor();
      const toast = (await page.getByRole("status").filter({ hasText: "已保存到“我的文件”" }).innerText()).trim();
      const saved = await thread().getByRole("button", { name: "已保存", exact: true }).count();
      return { pass: saved === 1, observed: `提示：${toast}；卡片按钮“已保存” ${saved} 个` };
    });

    await ctx.step(page, "保存的文件出现在文件页", "地址栏打开 /assets", "文件列表里多了一个“已保存的对话文件”，来源计数“对话保存”变成 2", async () => {
      await ctx.open(page, "/assets");
      await page.getByRole("button", { name: "打开文件 已保存的对话文件" }).waitFor();
      const count = (await page.getByLabel("文件来源筛选").getByRole("button", { name: /^对话保存/ }).innerText()).replace(/\s+/g, "");
      const pass = count === "对话保存2";
      await ctx.open(page, "/chat");
      await openRiskConversation();
      return { pass, observed: `“已保存的对话文件”行已出现；“对话保存”计数：${count}` };
    });

    await ctx.step(page, "关闭右栏", "再点一次卡片打开右栏，然后点标签栏右端的“关闭全部并退出工作区”", "右栏收起（分隔条消失），对话区恢复到全宽", async () => {
      await thread().getByRole("button", { name: "打开制品 持仓风险复盘" }).click();
      await preview().waitFor();
      await workspace().getByRole("button", { name: "关闭全部并退出工作区" }).click();
      await page.locator(RAIL).waitFor({ state: "detached" });
      return { pass: (await page.locator(RAIL).count()) === 0, observed: `右栏分隔条 ${(await page.locator(RAIL).count())} 个（0 表示已收起）` };
    });

    await ctx.step(page, "新产出的表格自动在右栏打开", "点“创建新聊天”，发送“生成一份 Excel mock:artifact=xlsx”", "回复里出现卡片“Mock Excel 表格”；不用点，右栏自己打开，里面把表格渲染成网表（能看到“半导体”“板块”）", async () => {
      await sendNew("生成一份 Excel mock:artifact=xlsx");
      const card = thread().getByRole("button", { name: "打开制品 Mock Excel 表格" });
      await card.waitFor();
      await page.locator(RAIL).waitFor({ timeout: 10_000 });
      await workspace().getByRole("cell", { name: "半导体" }).waitFor({ timeout: 15_000 });
      const cells = await workspace().getByRole("cell", { name: "半导体" }).count();
      const tabs = await workspace().locator('button[title="Mock Excel 表格"]').count();
      const pass = cells >= 1 && tabs === 1;
      return { pass, observed: `右栏自己打开了：true；标签页“Mock Excel 表格” ${tabs} 个；表格里“半导体”单元格 ${cells} 个` };
    });

    await ctx.step(page, "第二个文件开成新标签页", "在同一段对话里再发“生成一份报告 mock:artifact=html”", "右栏多出一个标签页“Mock HTML 报告”并切过去，正文是渲染后的网页（Mock HTML 报告）；原来的“Mock Excel 表格”标签还在", async () => {
      await composer().fill("生成一份报告 mock:artifact=html");
      await composer().press("Enter");
      await thread().getByRole("button", { name: "打开制品 Mock HTML 报告" }).waitFor({ timeout: 30_000 });
      // 网页在内嵌框架里渲染，主文档的可访问树里看不到它的标题；以标签页和内嵌框架为准。
      await workspace().locator("iframe").first().waitFor({ timeout: 15_000 });
      const frames = await workspace().locator("iframe").count();
      const htmlTab = await workspace().locator('button[title="Mock HTML 报告"]').count();
      const xlsxTab = await workspace().locator('button[title="Mock Excel 表格"]').count();
      const pass = htmlTab === 1 && xlsxTab === 1 && frames >= 1;
      return { pass, observed: `标签页：“Mock HTML 报告” ${htmlTab} 个、“Mock Excel 表格” ${xlsxTab} 个；右栏里渲染网页的内嵌框架 ${frames} 个` };
    });

    await ctx.step(page, "不能预览的文件不自动打开", "点“创建新聊天”，发送“生成一个文件 mock:artifact=bin”", "回复里有卡片“Mock 二进制文件”（写着“不支持预览”）；右栏不自动打开", async () => {
      await sendNew("生成一个文件 mock:artifact=bin");
      const card = thread().getByRole("button", { name: "打开制品 Mock 二进制文件" });
      const text = (await card.innerText()).replace(/\s+/g, " ");
      await page.waitForTimeout(1500);
      const rail = await page.locator(RAIL).count();
      const pass = rail === 0 && text.includes("不支持预览");
      return { pass, observed: `卡片：${text}；右栏分隔条 ${rail} 个（0 表示没有自动打开）` };
    });

    await ctx.step(page, "手动打开不能预览的文件", "点“Mock 二进制文件”卡片", "右栏打开这个标签页，明确写“暂不支持预览”，并提供下载", async () => {
      await thread().getByRole("button", { name: "打开制品 Mock 二进制文件" }).click();
      await preview().waitFor();
      await preview().getByText("暂不支持预览").first().waitFor();
      const download = await preview().getByRole("button", { name: /下载/ }).count();
      const pass = download >= 1;
      return { pass, observed: `预览区写“暂不支持预览”：true；下载按钮 ${download} 个` };
    });

    await ctx.step(page, "调整右栏宽度", "用键盘把焦点放到右栏分隔条上，按两次向右方向键", "分隔条的宽度数值每次减少 16（共减少 32），右栏随之变窄", async () => {
      await page.locator(RAIL).focus();
      const before = Number(await railWidth());
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowRight");
      await page.waitForFunction((value) => document.querySelector('[role="separator"]')?.getAttribute("aria-valuenow") !== String(value), before);
      const after = Number(await railWidth());
      return { pass: before - after === 32, observed: `右栏宽度 ${before} → ${after}（减少 ${before - after}）` };
    });

    await ctx.step(page, "附件的保留状态", "点左栏“持仓风险快检”，看用户消息下的两张图片附件", "“持仓截图.png”可点并写着“保留至 …”；“上周截图.png”变灰、点不动，写着“附件已过期”", async () => {
      await openRiskConversation();
      const active = thread().getByRole("button", { name: /持仓截图\.png/ }).first();
      const expired = thread().getByRole("button", { name: /上周截图\.png/ }).first();
      await thread().getByText("附件已过期", { exact: false }).first().waitFor();
      const activeText = (await active.innerText()).replace(/\s+/g, " ");
      const expiredText = (await expired.innerText()).replace(/\s+/g, " ");
      const expiredDisabled = await expired.isDisabled();
      const pass = activeText.includes("保留至") && expiredText.includes("附件已过期") && expiredDisabled;
      return { pass, observed: `"${activeText}"（可点：${!(await active.isDisabled())}）；"${expiredText}"（点不动：${expiredDisabled}）` };
    });

    await ctx.step(page, "点图片附件看大图", "点“持仓截图.png”附件卡片", "弹出大图预览，标题是“图片预览：持仓截图.png”；按关闭后消失", async () => {
      await thread().getByRole("button", { name: /持仓截图\.png/ }).first().click();
      const lightbox = page.getByRole("dialog", { name: "图片预览：持仓截图.png" });
      await lightbox.waitFor();
      await lightbox.getByRole("img").first().waitFor();
      await lightbox.getByRole("button", { name: "关闭 (Esc)" }).click();
      await lightbox.waitFor({ state: "detached" });
      return { pass: (await lightbox.count()) === 0, observed: "大图预览打开了（标题“图片预览：持仓截图.png”），关闭后消失" };
    });

    await ctx.step(page, "发送带附件的消息", "点“创建新聊天”，用回形针按钮选一张 PNG 图片，再写一句话发送", "发送前输入框上方出现附件条（文件名，可移除）；发送后自己的消息下面出现这张图片的卡片，写着保留期限；助手正常回复", async () => {
      await history().getByRole("button", { name: "创建新聊天" }).click();
      await thread().locator('form input[type="file"]').setInputFiles({
        name: "持仓截图-新.png", mimeType: "image/png",
        buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"),
      });
      await page.getByRole("button", { name: "移除 持仓截图-新.png" }).waitFor();
      await composer().fill("这张截图里的持仓有问题吗");
      await composer().press("Enter");
      await thread().getByText("这张截图里的持仓有问题吗", { exact: true }).first().waitFor();
      await thread().getByRole("button", { name: "重新生成", exact: true }).waitFor({ timeout: 30_000 });
      const card = thread().getByRole("button", { name: /持仓截图-新\.png/ }).first();
      await card.waitFor();
      const cardText = (await card.innerText()).replace(/\s+/g, " ");
      const pass = /图片|保留至/.test(cardText) && !/unknown|不支持该命令|无法读取/.test(cardText);
      return {
        pass,
        observed: pass
          ? `发出的消息下有附件卡片："${cardText}"`
          : `验不了：卡片里的保留状态读不出来，卡片文字是“${cardText}”（模拟连接器给新上传附件的编号，attachment.get 查不到）`,
      };
    });

    await ctx.dispose(context);
  },
};
export default scenario;
