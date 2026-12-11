/**
 * 选股。预期来自页面的实际行为：方案就是任务名以“选股”开头的自动化任务；页面只配置范围、条件、数量、复核方式和运行时间，
 * 不在页面上算条件。新建先让助手预检，用户确认后才建；编辑直接保存。保存过的取值会成为下次新建的默认值。
 * 候选表 = 最近一次成功运行产出的 xlsx：模拟连接器的运行不产出文件，所以“有候选表 / 打开文件 / 追问”验不了。
 */
import { sleep, type Scenario } from "../harness.mts";
import type { Page } from "playwright-core";

const scenario: Scenario = {
  area: "screen",
  title: "选股",
  routes: ["/screen"],
  async run(ctx) {
    const url = (page: Page) => page.url().replace(ctx.base, "");
    const h1 = async (page: Page) => ((await page.getByRole("heading", { level: 1 }).first().textContent()) ?? "").trim();
    const sidebar = (page: Page) => page.getByRole("complementary", { name: "选股方案" });
    const radio = (page: Page, group: string, name: string) => page.getByRole("radiogroup", { name: group, exact: true }).getByRole("radio", { name });
    const checked = (page: Page, group: string, name: string) => radio(page, group, name).getAttribute("aria-checked");
    const create = (page: Page) => page.getByRole("button", { name: "创建方案", exact: true });
    const titleInput = (page: Page) => page.getByLabel("方案名", { exact: true });
    const settle = (page: Page) => ctx.waitLoaded(page, /加载选股方案|读取候选表|正在加载选股方案/, 20_000);

    const context = await ctx.newContext();
    const page = await ctx.page(context);
    try {
      await ctx.login(page);
      await ctx.open(page, "/screen");
      await ctx.step(page, "打开选股页（没有方案）", "登录后打开 /screen", "左侧提示“还没有选股方案…”；主区标题“选股”，说明“这里只配置范围、条件和运行时间，选股由助手完成”，有“新建选股方案”按钮", async () => {
        const loaded = await settle(page);
        const text = await ctx.text(page);
        return { pass: loaded && (await h1(page)) === "选股" && text.includes("还没有选股方案") && text.includes("这里只配置范围、条件和运行时间，选股由助手完成") && (await page.getByRole("button", { name: "新建选股方案" }).count()) === 1, observed: `加载提示已消失=${loaded}；标题“${await h1(page)}”；${text.includes("还没有选股方案") ? "左侧提示“还没有选股方案”" : "左侧没有空状态提示"}；${text.includes("这里只配置范围、条件和运行时间") ? "主区说明在" : "主区说明：" + text.slice(0, 80)}；主区文字：${text.slice(text.indexOf("选股由助手完成"), text.indexOf("选股由助手完成") + 70)}` };
      });

      await ctx.step(page, "点新建方案", "点左上角“新建方案”", "出现“新建选股方案”表单：三个步骤（在哪里选 / 按什么选 / 要几只、看多深）、示例按钮、方案名和补充条件；默认 我的自选、主策略、5 只、快速初筛、手动运行", async () => {
        await sidebar(page).getByRole("button", { name: "新建方案" }).click();
        await page.getByRole("heading", { name: "新建选股方案" }).waitFor({ timeout: 10_000 });
        await sleep(1500);
        const strategy = (await page.getByRole("combobox", { name: "按什么策略或条件" }).locator("option:checked").textContent()) ?? "";
        const state = [`范围=${await checked(page, "范围", /我的自选/)}`, `数量=${await checked(page, "候选数量上限", /5 只/)}`, `复核=${await checked(page, "复核方式", /快速初筛/)}`, `运行=${await checked(page, "运行时间", /手动运行/)}`];
        return { pass: state.every((item) => item.endsWith("true")) && strategy.includes("主策略") && (await create(page).isEnabled()), observed: `地址 ${url(page)}；${state.join("，")}；策略下拉默认“${strategy}”；创建按钮可点=${await create(page).isEnabled()}；示例按钮 ${await page.getByTitle(/最常见|不限范围|不选新股/).count()} 个` };
      });
      const basis = (page: Page) => page.getByRole("textbox", { name: "选股条件", exact: true });
      const scopeText = (page: Page) => page.getByRole("textbox", { name: "范围说明", exact: true });
      const supplement = (page: Page) => page.getByRole("textbox", { name: "补充条件", exact: true });
      const precheckCard = (page: Page) => page.getByRole("region", { name: "助手整理结果" });

      await ctx.step(page, "点一个示例填入", "点示例“全市场初筛前 10”", "表单被填成示例的样子：范围“我来描述范围”且写着“全市场”，条件是自己写的那句话，10 只、快速初筛、每交易日 15:30，方案名“全市场初筛前 10”", async () => {
        await page.getByRole("button", { name: "全市场初筛前 10", exact: true }).click();
        const state = [`我来描述范围=${await checked(page, "范围", /我来描述范围/)}`, `10 只=${await checked(page, "候选数量上限", /10 只/)}`, `快速初筛=${await checked(page, "复核方式", /快速初筛/)}`, `每交易日=${await checked(page, "运行时间", /每交易日/)}`];
        const scope = await scopeText(page).inputValue();
        const text = await basis(page).inputValue();
        const time = (await page.getByLabel("时间", { exact: true }).count()) ? await page.getByLabel("时间", { exact: true }).inputValue() : "（没有时间框）";
        const title = await titleInput(page).inputValue();
        return { pass: state.every((item) => item.endsWith("true")) && scope === "全市场" && text.startsWith("成交额与涨幅居前") && time === "15:30" && title === "全市场初筛前 10", observed: `${state.join("，")}；范围说明“${scope}”；条件“${text.slice(0, 24)}…”；时间 ${time}；方案名“${title}”` };
      });

      await ctx.step(page, "必填项没写完不能提交", "范围改选“指定行业或概念”，清空范围说明；再到“按什么选”选“自己写条件”并清空条件", "这两种情况下“创建方案”按钮都是灰的、点不动", async () => {
        await radio(page, "范围", /指定行业或概念/).click();
        await scopeText(page).fill("");
        const scopeMissing = await create(page).isDisabled();
        await scopeText(page).fill("半导体、新能源");
        const scopeBack = !(await create(page).isDisabled());
        await page.getByRole("combobox", { name: "按什么策略或条件" }).selectOption("__custom__");
        await basis(page).waitFor({ timeout: 5000 });
        const prefilled = (await basis(page).inputValue()).length > 0;
        await basis(page).fill("");
        const basisMissing = await create(page).isDisabled();
        await basis(page).fill("站上 20 日均线且成交量放大；排除 ST");
        const basisBack = !(await create(page).isDisabled());
        return { pass: scopeMissing && basisMissing && scopeBack && basisBack, observed: `范围说明清空后不可点=${scopeMissing}，填上后可点=${scopeBack}；改选“自己写条件”后条件框里${prefilled ? "保留着原来的条件" : "是空的"}；清空条件后不可点=${basisMissing}，填上后可点=${basisBack}` };
      });

      await ctx.step(page, "补充条件", "点“排除 ST 和停牌”“只看 20 日均线上方”两个补充按钮，再自己补一句", "补充条件框里依次出现这三条，用“；”连起来", async () => {
        await page.getByRole("button", { name: "排除 ST 和停牌", exact: true }).click();
        await page.getByRole("button", { name: "只看 20 日均线上方", exact: true }).click();
        await supplement(page).fill((await supplement(page).inputValue()) + "；换手率低于 10%");
        const value = await supplement(page).inputValue();
        return { pass: value === "排除 ST 和停牌；只看 20 日均线上方；换手率低于 10%", observed: `补充条件框：“${value}”` };
      });

      await ctx.step(page, "提交后先预检", "改方案名为“半导体放量突破”，点右下角“创建方案”", "先不直接建：表单整体变灰，提示“助手正在整理条件、确认能不能运行”；随后出现“助手整理结果”卡片，有能否运行的结论，以及“确认，按这个方案创建”“返回修改”", async () => {
        await titleInput(page).fill("半导体放量突破");
        await create(page).click();
        await precheckCard(page).waitFor({ timeout: 40_000 });
        const text = (await precheckCard(page).textContent()) ?? "";
        const body = await ctx.text(page);
        const disabled = await titleInput(page).isDisabled();
        const confirm = page.getByRole("button", { name: "确认，按这个方案创建", exact: true });
        return { pass: disabled && (await confirm.count()) === 1 && (await page.getByRole("button", { name: "返回修改", exact: true }).count()) === 1 && text.includes("助手整理结果"), observed: `预检期间输入框不可改=${disabled}；卡片里有“助手整理结果”；结论：${(/可以运行|有条件可以运行|不能运行|未能判断/.exec(text)?.[0]) ?? "未显示"}；小节“整理后的条件”“判断依据”“量筛表达式”“建议修正”${["整理后的条件", "判断依据", "量筛表达式", "建议修正"].every((name) => text.includes(name)) ? "都在" : "不全"}；表单里还${body.includes("方案预检") ? "" : "没有"}出现临时任务的痕迹` };
      });

      await ctx.step(page, "返回修改不丢内容", "点“返回修改”", "回到表单，之前填的范围、条件、数量、方案名都还在，可以继续改", async () => {
        await page.getByRole("button", { name: "返回修改", exact: true }).click();
        await precheckCard(page).waitFor({ state: "detached", timeout: 8000 });
        const title = await titleInput(page).inputValue();
        const scope = await scopeText(page).inputValue();
        const count = await checked(page, "候选数量上限", /10 只/);
        return { pass: title === "半导体放量突破" && scope === "半导体、新能源" && count === "true" && (await create(page).isEnabled()), observed: `方案名“${title}”；范围说明“${scope}”；候选数量仍是 10 只=${count === "true"}；创建按钮可点=${await create(page).isEnabled()}` };
      });

      await ctx.step(page, "确认创建", "再点“创建方案”，预检卡片出来后点“确认，按这个方案创建”", "进入方案详情：标题“选股 · 半导体放量突破”，副标题“自动运行 · 交易日 15:30”；右侧“本次筛选条件”列出范围、策略条件、候选上限 10 只、复核方式；主区提示“这个方案还没有运行过”；左侧“自动运行”下出现这个方案", async () => {
        await create(page).click();
        await precheckCard(page).waitFor({ timeout: 40_000 });
        await page.getByRole("button", { name: "确认，按这个方案创建", exact: true }).click();
        await page.getByRole("heading", { name: "选股 · 半导体放量突破" }).waitFor({ timeout: 20_000 });
        await settle(page);
        // 启用自动运行为创建流程的一部分：详情页出来时不等刷新就该是启用后的状态。
        const text = await ctx.text(page);
        const wanted = ["自动运行 · 交易日 15:30", "范围", "半导体、新能源", "候选上限", "10 只", "快速初筛", "这个方案还没有运行过", "还没有运行记录"];
        const missing = wanted.filter((word) => !text.includes(word));
        const item = sidebar(page).getByRole("button", { name: /半导体放量突破/ });
        const grouped = (await sidebar(page).getByText(/^自动运行\s*\d*$/).count()) > 0 && (await sidebar(page).getByText("手动 / 已暂停", { exact: true }).count()) === 0;
        return { pass: missing.length === 0 && (await item.count()) === 1 && grouped && !text.includes("方案预检"), observed: `方案已建好：标题、范围、条件、候选上限、复核情况${missing.length ? `缺 ${missing.join("、")}` : "都对"}；详情显示“${(/自动运行 · 交易日 15:30|手动运行/.exec(text)?.[0] ?? "未显示")}”，左侧把它归在“${grouped ? "自动运行" : "手动 / 已暂停"}”；预检用的临时任务${text.includes("方案预检") ? "还留在列表里" : "已清掉"}` };
      });

      await ctx.step(page, "方案刷新后还在", "按刷新", "左侧仍有“选股 · 半导体放量突破”，打开的还是它的详情", async () => {
        await page.reload({ waitUntil: "load" });
        await page.getByRole("heading", { name: "选股 · 半导体放量突破" }).waitFor({ timeout: 20_000 });
        await settle(page);
        const item = sidebar(page).getByRole("button", { name: /半导体放量突破/ });
        return { pass: (await item.count()) === 1 && url(page).startsWith("/screen?task="), observed: `刷新后地址 ${url(page).split("?")[0]}?task=…；左侧方案 ${await sidebar(page).getByRole("listitem").count()} 个，含“半导体放量突破”=${(await item.count()) === 1}` };
      });

      await ctx.step(page, "立即选股", "点右上角“立即选股”", "提示“已交给助手选股，通常需要几分钟…”；稍后“最近运行”里出现这次运行。模拟连接器不产文件，所以候选表位置说明“没有产出候选表”", async () => {
        await page.getByRole("button", { name: "立即选股", exact: true }).click();
        await page.getByText("已交给助手选股，通常需要几分钟。").waitFor({ timeout: 15_000 });
        const notice = (await page.getByText(/已交给助手选股/).textContent()) ?? "";
        await page.getByText(/最近一次运行/).waitFor({ timeout: 25_000 });
        await settle(page);
        const text = await ctx.text(page);
        return { pass: text.includes("最近一次运行") && (await page.getByRole("button", { name: "打开文件", exact: true }).isDisabled()), observed: `提示“${notice}”；主区：${(/最近一次运行[^ ]{0,3}[^。]{0,20}。/.exec(text)?.[0]) ?? "未出现运行说明"}；“最近运行”里${/已完成/.test(text.slice(text.indexOf("最近运行"))) ? "有已完成记录" : "没有记录"}；“打开文件”不可点=${await page.getByRole("button", { name: "打开文件", exact: true }).isDisabled()}（模拟运行不产出候选表）` };
      });

      await ctx.step(page, "编辑方案", "点“编辑”，把候选数量改成 3 只、方案名改成“半导体缩量”，点“创建方案”", "编辑不改结构、直接保存：回到详情，标题变为“选股 · 半导体缩量”，候选上限 3 只，其余不变", async () => {
        await page.getByRole("button", { name: "编辑", exact: true }).click();
        await page.getByRole("heading", { name: "编辑选股方案" }).waitFor({ timeout: 10_000 });
        await sleep(1200);
        const before = [`范围=${await checked(page, "范围", /指定行业或概念/)}`, `3 只=${await checked(page, "候选数量上限", /3 只/)}`];
        await radio(page, "候选数量上限", /3 只/).click();
        await titleInput(page).fill("半导体缩量");
        await create(page).click();
        await page.getByRole("heading", { name: "选股 · 半导体缩量" }).waitFor({ timeout: 20_000 });
        await settle(page);
        const text = await ctx.text(page);
        return { pass: before[0]!.endsWith("true") && text.includes("3 只") && text.includes("自动运行 · 交易日 15:30") && !text.includes("半导体放量突破"), observed: `编辑表单带出了原设置（${before.join("，")}）；保存后标题“${await h1(page)}”；候选上限${text.includes("3 只") ? "3 只" : "未更新"}；旧的方案名已不在=${!text.includes("半导体放量突破")}` };
      });

      await ctx.step(page, "编辑结果刷新后还在", "按刷新", "仍是“选股 · 半导体缩量”、候选上限 3 只", async () => {
        await page.reload({ waitUntil: "load" });
        await settle(page);
        const text = await ctx.text(page);
        return { pass: (await h1(page)) === "选股 · 半导体缩量" && text.includes("3 只"), observed: `刷新后标题“${await h1(page)}”，候选上限${text.includes("3 只") ? "3 只" : "不是 3 只"}` };
      });

      await ctx.step(page, "上次保存的取值成为新建的默认值", "点“新建方案”", "新表单默认沿用上次保存的取值：范围“指定行业或概念”及范围说明、候选上限 3 只、每交易日 15:30；方案名和补充条件不沿用", async () => {
        await sidebar(page).getByRole("button", { name: "新建方案" }).click();
        await page.getByRole("heading", { name: "新建选股方案" }).waitFor({ timeout: 10_000 });
        await sleep(1500);
        const state = [`指定行业或概念=${await checked(page, "范围", /指定行业或概念/)}`, `3 只=${await checked(page, "候选数量上限", /3 只/)}`, `每交易日=${await checked(page, "运行时间", /每交易日/)}`];
        const scope = (await scopeText(page).count()) ? await scopeText(page).inputValue() : "";
        const title = await titleInput(page).inputValue();
        const extra = await supplement(page).inputValue();
        const strategy = (await page.getByRole("combobox", { name: "按什么策略或条件" }).locator("option:checked").textContent()) ?? "";
        const ownCondition = (await basis(page).count()) ? await basis(page).inputValue() : "（没有自己写条件的输入框）";
        return { pass: state.every((item) => item.endsWith("true")) && title === "" && extra === "", observed: `${state.join("，")}；范围说明“${scope}”；方案名“${title}”（空=${title === ""}）；补充条件“${extra}”（空=${extra === ""}）；上次选的是“自己写条件”、条件“站上 20 日均线且成交量放大；排除 ST”，这次策略下拉却是“${strategy}”，条件框：${ownCondition}` };
      });

      await ctx.step(page, "取消新建", "点表单底部的“取消”", "不创建任何东西，回到方案页；左侧仍只有 1 个方案", async () => {
        await page.getByRole("button", { name: "取消", exact: true }).click();
        await page.getByRole("heading", { name: "选股", exact: true }).waitFor({ timeout: 10_000 });
        await settle(page);
        const items = sidebar(page).getByRole("listitem");
        return { pass: (await items.count()) === 1, observed: `地址 ${url(page).split("?")[0]}；左侧方案 ${await items.count()} 个` };
      });

      await ctx.step(page, "搜索方案", "在“搜索选股方案”里输入“缩量”，再输入“不存在”", "输入能匹配的字时方案还在；输入匹配不到的字时提示“还没有选股方案…”（当前详情仍显示）", async () => {
        const search = sidebar(page).getByRole("textbox", { name: "搜索选股方案" });
        await search.fill("缩量");
        const hit = await sidebar(page).getByRole("listitem").count();
        await search.fill("不存在");
        const miss = (await sidebar(page).getByRole("listitem").count()) === 0 && (await ctx.text(page)).includes("还没有选股方案");
        await search.fill("");
        const title = await h1(page);
        return { pass: hit === 1 && miss, observed: `搜“缩量”：左侧 ${hit} 个；搜“不存在”：左侧 0 个且显示空状态提示=${miss}；清空后主区标题“${title}”` };
      });

      await ctx.step(page, "候选表、打开文件、追问", "需要一个成功运行并产出 xlsx 候选表的方案", "主区列出“本次候选 N 只”，每只有为什么入选、当前判断、下一步条件，可“追问”；“打开文件”可点。验不了：候选表读的是运行产出的 xlsx 文件，模拟连接器的运行不产出文件", async () => ({
        pass: false,
        observed: "验不了：候选表来自 /api/assets/:id/versions/:vid/workbook，需要一次产出 xlsx 的运行；模拟连接器的 automation.run_now 只补占位运行记录，asset.version.get 也只认它自带的两份 markdown 文件",
      }));

      await ctx.step(page, "打开不存在的方案", "地址栏打开 /screen?task=no-such-task", "不报错、不空白：回到没有选中方案时的“选股”首页", async () => {
        await page.goto(`${ctx.base}/screen?task=no-such-task`, { waitUntil: "load" });
        await settle(page);
        const text = await ctx.text(page);
        return { pass: (await h1(page)) === "选股" && !text.includes("no-such-task") && (await page.getByRole("button", { name: "新建选股方案" }).count()) === 1, observed: `标题“${await h1(page)}”；页面${text.includes("no-such-task") ? "把不存在的 ID 显示了出来" : "没有把不存在的 ID 显示出来"}；左侧方案 ${await sidebar(page).getByRole("listitem").count()} 个` };
      });
    } finally {
      await context.close().catch(() => undefined);
    }
  },
};
export default scenario;
