/**
 * 复盘。预期来自页面的实际行为：左侧是方法列表，默认打开第一个方法；
 * 主区按契约推导：结论卡 → 指标卡 → 图（趋势 / 排行 / 热度）→ 验证条件 → 明细 → 数据说明；页面只读，不算任何口径，
 * 没取到的数字显示「—」。图表类型和指标是本机的展示偏好（localStorage），刷新后保留。
 * 模拟数据里的方法没有绑定任务：“立即复盘 / 暂停定时”只给出说明，不发起运行；采用模板只把方法加进列表，没有结果。
 */
import { sleep, type Scenario } from "../harness.mts";
import type { Locator, Page } from "playwright-core";

const scenario: Scenario = {
  area: "review",
  title: "复盘",
  routes: ["/review"],
  async run(ctx) {
    const url = (page: Page) => page.url().replace(ctx.base, "");
    const h1 = async (page: Page) => ((await page.getByRole("heading", { level: 1 }).first().textContent()) ?? "").trim();
    const period = async (page: Page) => ((await page.getByRole("navigation", { name: "切换周期" }).locator("span").first().textContent()) ?? "").trim();
    const chartPressed = (page: Page, label: string) => page.getByRole("group", { name: "图表类型" }).getByRole("button", { name: label, exact: true }).getAttribute("aria-pressed");
    /** 按卡片里的二级标题找卡片。 */
    const card = (page: Page, title: string | RegExp) => page.locator("section").filter({ has: page.getByRole("heading", { name: title, level: 2 }) });
    const conclusion = (page: Page) => page.locator("section").filter({ hasText: "本期结论" });
    const filter = (page: Page) => page.getByRole("group", { name: "按状态筛选" }).getByRole("button");
    const sidebar = (page: Page) => page.getByRole("complementary", { name: "复盘方法" });
    const settle = (page: Page) => ctx.waitLoaded(page, /加载复盘方法|加载本期结果|图表加载中/, 20_000);
    const entryStatuses = (list: Locator) => list.locator("ul").getByRole("button").evaluateAll((nodes) => nodes.map((node) => node.textContent?.trim().slice(-3) ?? ""));

    /** 从复盘页跳到问股：输入框预填了句子，但没有作为消息发出去。 */
    const prefillCheck = async (page: Page, expected: string) => {
      await page.waitForURL((target) => target.pathname === "/chat", { timeout: 15_000 });
      const composer = page.locator("textarea").first();
      await composer.waitFor({ timeout: 15_000 });
      await page.waitForFunction(() => (document.querySelector("textarea") as HTMLTextAreaElement | null)?.value.length > 0, undefined, { timeout: 10_000 });
      const value = await composer.inputValue();
      const occurrences = await page.getByText(expected.slice(0, 12), { exact: false }).count();
      return { pass: value.startsWith(expected) && occurrences === 1 && !url(page).includes("prompt="), observed: `地址 ${url(page).split("?")[0]}（prompt 参数已从地址栏清掉=${!url(page).includes("prompt=")}）；输入框内容“${value.slice(0, 40)}${value.length > 40 ? "…" : ""}”；页面上出现这句话的地方 ${occurrences} 处（1 = 只在输入框里，没有发出去）` };
    };

    const context = await ctx.newContext();
    const page = await ctx.page(context);
    try {
      await ctx.login(page);
      await ctx.open(page, "/review");
      await ctx.step(page, "打开复盘页", "登录后打开 /review", "左侧方法列表里有“行业复盘 · 交易日 19:30 · 已积累 20 期”并处于选中；主区标题“行业复盘”，显示当前周期、“第 1 版契约 · 定时运行中”；最上面是结论卡（本期结论、行动状态）和指标卡（上榜行业数、涨跌幅最高的行业、待验证条数）", async () => {
        const loaded = await settle(page);
        const text = await ctx.text(page);
        const item = sidebar(page).getByRole("button", { name: /行业复盘/ });
        const title = await h1(page);
        const conclusionCard = conclusion(page);
        const action = (await conclusionCard.textContent()) ?? "";
        return { pass: loaded && (await item.count()) === 1 && title === "行业复盘" && /^\d{4}-\d{2}-\d{2}$/.test(await period(page)) && text.includes("已积累 20 期") && text.includes("第 1 版契约 · 定时运行中") && /行动状态：/.test(action) && text.includes("当日涨跌幅最高："), observed: `加载提示已消失=${loaded}；标题“${title}”；周期 ${await period(page)}；${text.includes("已积累 20 期") ? "列表显示“已积累 20 期”" : "没看到“已积累 20 期”"}；${text.includes("第 1 版契约 · 定时运行中") ? "显示“第 1 版契约 · 定时运行中”" : "没显示契约版本与定时状态"}；结论卡 ${await conclusionCard.count()} 个（${/行动状态：[^\s]+/.exec(action)?.[0] ?? "没有行动状态"}）；指标卡${text.includes("当日涨跌幅最高：") ? "有“当日涨跌幅最高”" : "没有“当日涨跌幅最高”"}` };
      });

      await ctx.step(page, "缺失数字显示占位，同行其它数字不补位", "看最新一期“行业”明细表的“社会服务”行", "“5日主力净流入”单元格显示“—”；同一行的当日涨跌幅、主力净流入和成交额仍是正常数字", async () => {
        const table = card(page, "行业");
        const row = table.locator("tbody tr").filter({ has: page.getByRole("button", { name: "社会服务", exact: true }) });
        await row.scrollIntoViewIfNeeded();
        const cells = row.locator("td");
        const missing = ((await cells.nth(3).textContent()) ?? "").trim();
        const siblings = await Promise.all([1, 2, 4].map(async (index) => ((await cells.nth(index).textContent()) ?? "").trim()));
        const populated = siblings.every((value) => value !== "—" && /\d/.test(value));
        return { pass: (await row.count()) === 1 && missing === "—" && populated, observed: `社会服务行 ${await row.count()} 条；5日主力净流入“${missing}”；同行其它数字：${siblings.join(" / ")}` };
      });

      await ctx.step(page, "走势图", "看图区", "标题“行业：当日涨跌幅”；图表已画出（不是一直“图表加载中…”）；右侧可切换趋势 / 排行 / 热度，默认趋势", async () => {
        const chart = card(page, /：.+$/).first();
        await chart.scrollIntoViewIfNeeded();
        const loaded = await settle(page);
        const canvas = await chart.locator("canvas").count();
        const pressed = await chartPressed(page, "趋势");
        return { pass: (await chart.count()) === 1 && loaded && canvas > 0 && pressed === "true", observed: `图区卡片 ${await chart.count()} 个；“图表加载中…”已消失=${loaded}；画布 ${canvas} 个；“趋势”按下=${pressed === "true"}` };
      });

      await ctx.step(page, "切换图表类型与指标，刷新后保留", "依次点“排行”“热度”；把“指标”换成“主力净流入”，按刷新，再点回“趋势”", "三种看法都能切换，每次只有一个按钮按下、图都画得出来；换指标后图区标题跟着换；图表类型和指标是本机展示偏好，刷新后都还是刚才选的", async () => {
        const group = page.getByRole("group", { name: "图表类型" });
        const chart = () => card(page, /^行业：.+$/).first();
        const result: string[] = [];
        let ok = true;
        for (const label of ["排行", "热度", "趋势"]) {
          await group.getByRole("button", { name: label, exact: true }).click();
          await settle(page);
          const canvas = await chart().locator("canvas").count();
          const only = (await chartPressed(page, label)) === "true" && (await group.getByRole("button", { pressed: true }).count()) === 1;
          result.push(`${label}：画布 ${canvas} 个，仅它按下=${only}`);
          ok = ok && canvas > 0 && only;
        }
        await group.getByRole("button", { name: "排行", exact: true }).click();
        const select = page.getByRole("combobox", { name: "指标" });
        // 选项文字带单位，卡片标题不带。
        const option = ((await select.locator("option").nth(1).textContent()) ?? "").replace(/（.*$/, "");
        await select.selectOption({ index: 1 });
        await settle(page);
        const title = ((await chart().getByRole("heading", { level: 2 }).first().textContent()) ?? "").trim();
        const changed = title === `行业：${option}`;
        await page.reload({ waitUntil: "load" });
        await settle(page);
        await group.waitFor({ timeout: 15_000 });
        const keptType = (await chartPressed(page, "排行")) === "true";
        const keptMetric = ((await select.locator("option:checked").textContent()) ?? "").replace(/（.*$/, "");
        await group.getByRole("button", { name: "趋势", exact: true }).click();
        await select.selectOption({ index: 0 });
        return { pass: ok && changed && keptType && keptMetric === option, observed: `${result.join("；")}；换指标后图区标题“${title}”；刷新后“排行”仍按下=${keptType}，指标仍是“${keptMetric}”（已改回默认，留给后面的步骤）` };
      });

      await ctx.step(page, "上一期 / 下一期", "点周期导航的“上一期”，再点“下一期”", "周期变成更早的一期，内容跟着换；回到最新一期后“下一期”不可点", async () => {
        const latest = await period(page);
        const prev = page.getByRole("navigation", { name: "切换周期" }).getByRole("button", { name: "上一期" });
        const next = page.getByRole("navigation", { name: "切换周期" }).getByRole("button", { name: "下一期" });
        const nextDisabledAtLatest = await next.isDisabled();
        await prev.click();
        await page.getByText("加载本期结果…").waitFor({ timeout: 3000 }).catch(() => undefined);
        await settle(page);
        const earlier = await period(page);
        const loaded = await settle(page);
        await next.click();
        await settle(page);
        await page.waitForFunction((key: string) => document.querySelector("[aria-label='切换周期'] span")?.textContent?.trim() === key, latest, { timeout: 10_000 });
        return { pass: nextDisabledAtLatest && earlier < latest && (await next.isDisabled()) && loaded, observed: `最新一期 ${latest}（此时“下一期”不可点=${nextDisabledAtLatest}）；点“上一期”后 ${earlier}；再点“下一期”回到 ${await period(page)}（“下一期”不可点=${await next.isDisabled()}）` };
      });

      await ctx.step(page, "明细表展开", "在“行业”明细表里点“社会服务”", "该行下方展开明细面板：这个行业的趋势判断、主要原因，以及它下面的从属表“公司”（涨停公司名单）和挂载的验证条件", async () => {
        const row = card(page, "行业").getByRole("button", { name: "社会服务", exact: true });
        await row.click();
        const close = page.getByRole("button", { name: "收起明细" });
        await close.waitFor({ timeout: 8000 });
        const panel = page.locator("div.rounded-lg").filter({ has: close });
        const panelText = (await panel.textContent()) ?? "";
        return { pass: (await row.getAttribute("aria-expanded")) === "true" && /趋势判断/.test(panelText) && /主要原因/.test(panelText) && /标的1/.test(panelText), observed: `该行 aria-expanded=${await row.getAttribute("aria-expanded")}；面板里有：${["趋势判断", "主要原因"].filter((word) => panelText.includes(word)).join("、")}；从属表“公司”一栏：${/标的1/.test(panelText) ? "列出了这个行业下的公司" : "显示“没有记录。”（数据里这个行业下有涨停公司）"}；挂载的验证条件：${/待验证|已验证|证伪/.test(panelText) ? "有" : "没有"}` };
      });

      await ctx.step(page, "点验证条件条目定位到明细，再按状态筛选", "在“验证条件”里点一条（行业：通信），点“收起明细”；再点“已验证”，点回“全部”", "点条目后下方“行业”明细表里对应的行展开，收起后恢复；点“已验证”后清单里只剩已验证的条目，点“全部”恢复。最新一期的条目全是待验证时，“已验证”下显示“没有这个状态的条目。”", async () => {
        const entry = card(page, "验证条件").getByRole("button", { name: /^行业：通信/ });
        await entry.click();
        const close = page.getByRole("button", { name: "收起明细" });
        await close.waitFor({ timeout: 8000 });
        const openRow = card(page, "行业").getByRole("button", { name: "通信", exact: true });
        const located = (await openRow.getAttribute("aria-expanded")) === "true";
        await close.click();
        await close.waitFor({ state: "detached", timeout: 8000 });
        const collapsed = (await openRow.getAttribute("aria-expanded")) === "false";
        const list = card(page, "验证条件");
        const all = await entryStatuses(list);
        await filter(page).filter({ hasText: /^已验证$/ }).click();
        await sleep(500);
        const verified = all.includes("已验证") ? await entryStatuses(list) : [];
        const emptyText = (await list.textContent()) ?? "";
        await filter(page).filter({ hasText: /^全部$/ }).click();
        await sleep(500);
        const restored = await entryStatuses(list);
        const filtered = all.includes("已验证") ? verified.length > 0 && verified.every((status) => status === "已验证") : emptyText.includes("没有这个状态的条目");
        return { pass: located && collapsed && filtered && restored.length === all.length, observed: `点条目后明细表里“通信”行展开=${located}，点“收起明细”后收起=${collapsed}；验证条件全部 ${all.length} 条，状态：${[...new Set(all)].join("/")}；点“已验证”后：${verified.length ? `${verified.length} 条，全是已验证` : "显示“没有这个状态的条目。”"}；点回“全部”后 ${restored.length} 条` };

      });

      await ctx.step(page, "立即复盘 / 暂停定时（没有绑定任务）", "点“立即复盘”，再点“暂停定时”", "模拟数据的方法没有绑定运行任务：只出现说明“这个方法没有绑定运行任务（演示数据）…”，页面不报错、状态不变", async () => {
        await page.getByRole("button", { name: "立即复盘", exact: true }).click();
        await page.getByText("这个方法没有绑定运行任务（演示数据），无法立即复盘。").waitFor({ timeout: 8000 });
        const afterRun = (await page.getByText(/这个方法没有绑定运行任务/).textContent()) ?? "";
        await page.getByRole("button", { name: "暂停定时", exact: true }).click();
        await page.getByText("这个方法没有绑定运行任务（演示数据）。", { exact: true }).waitFor({ timeout: 8000 });
        const still = (await ctx.text(page)).includes("定时运行中");
        return { pass: still, observed: `点“立即复盘”：“${afterRun}”；点“暂停定时”：提示“这个方法没有绑定运行任务（演示数据）。”；标题下仍显示“定时运行中”=${still}` };
      });

      await ctx.step(page, "从模板开始并打开样例", "点左栏“从模板开始 2 个模板”，再点“日复盘（持仓与自选）”模板卡", "主区变成“从模板开始”：两张模板卡（日复盘（持仓与自选）、行业复盘）和“让助手帮我定”；点开后是样例预览，标题“模板：日复盘（持仓与自选）”，明确标注是样例数据，有“使用这个模板”", async () => {
        await sidebar(page).getByRole("button", { name: /从模板开始/ }).click();
        await page.getByRole("heading", { name: "从模板开始", exact: true }).waitFor({ timeout: 8000 });
        const text = await ctx.text(page);
        const cards = ["日复盘（持仓与自选）", "行业复盘", "让助手帮我定"].filter((name) => text.includes(name));
        const gallery = cards.length === 3 && url(page).startsWith("/review");
        await page.getByRole("button", { name: /^日复盘（持仓与自选）/ }).click();
        await page.getByRole("heading", { name: "模板：日复盘（持仓与自选）" }).waitFor({ timeout: 10_000 });
        await settle(page);
        const preview = await ctx.text(page);
        const sample = preview.includes("下面是样例数据") && preview.includes("样例数据：对象、数字与措辞都是编的");
        return { pass: gallery && sample && (await page.getByRole("button", { name: "使用这个模板" }).count()) === 1, observed: `模板页看到：${cards.join("、")}；点开后地址 ${url(page)}，标题“${await h1(page)}”，标注“下面是样例数据”并说明“对象、数字与措辞都是编的”=${sample}` };
      });

      const apiMethods = async () => {
        const response = await context.request.get(`${ctx.base}/api/review-methods`);
        const body = (await response.json()) as { data?: { methods?: Array<{ methodId: string }> } };
        return body.data?.methods?.map((item) => item.methodId) ?? [];
      };
      await ctx.step(page, "使用模板", "在样例预览里点“使用这个模板”", "方法加进左侧列表并打开它；演示环境不真的运行：提示“演示环境：方法已加进列表，不会真的运行。”，主区显示“这个方法还没有复盘结果。”的空状态；加载提示消失，也不报走势加载失败", async () => {
        await page.getByRole("button", { name: "使用这个模板" }).click();
        await page.getByText("这个方法还没有复盘结果。").waitFor({ timeout: 15_000 });
        const items = sidebar(page).getByRole("button", { name: /已积累/ });
        const listed = await apiMethods();
        // 没有结果的方法不该一直挂着“加载本期结果…”。
        await sleep(8000);
        const text = await ctx.text(page);
        const stuck = (await page.getByText("加载本期结果…").count()) > 0;
        const itemCount = await items.count();
        return { pass: (await h1(page)) === "日复盘（持仓与自选）" && text.includes("演示环境：方法已加进列表，不会真的运行。") && itemCount === 2 && listed.includes("rvm_preset_daily-holdings") && !stuck && !text.includes("没有这列的走势"), observed: `地址 ${url(page)}；标题“${await h1(page)}”；提示“演示环境：方法已加进列表，不会真的运行。”；看到“这个方法还没有复盘结果。”；左侧方法 ${itemCount} 个，列表接口返回 ${listed.join("、")}；等了 8 秒，“加载本期结果…”仍在=${stuck}；出现“没有这列的走势”=${text.includes("没有这列的走势")}` };
      });

      await ctx.step(page, "采用的方法刷新后还在；重复采用", "按刷新；然后再从模板开始，打开同一个模板，再点“使用这个模板”", "刷新后左侧有 2 个方法，打开的仍是“日复盘（持仓与自选）”，仍显示没有复盘结果；重复采用不重复建方法，提示“这个模板之前已经采用过，打开的是已有的方法。”，左侧仍是 2 个方法", async () => {
        await page.reload({ waitUntil: "load" });
        await page.getByText("这个方法还没有复盘结果。").waitFor({ timeout: 20_000 });
        const items = sidebar(page).getByRole("button", { name: /已积累/ });
        const itemCount = await items.count();
        const title = await h1(page);
        const afterReload = itemCount === 2 && title === "日复盘（持仓与自选）" && url(page).includes("rvm_preset_daily-holdings");
        await page.goto(`${ctx.base}/review?preset=daily-holdings`, { waitUntil: "load" });
        await page.getByRole("button", { name: "使用这个模板" }).click();
        await page.getByText(/演示环境|已经采用过/).first().waitFor({ timeout: 15_000 });
        const text = await ctx.text(page);
        const again = (text.match(/演示环境：[^。]+。|这个模板之前已经采用过[^。]+。/) ?? [""])[0];
        const listedAfter = await apiMethods();
        const duplicates = listedAfter.filter((id) => id === "rvm_preset_daily-holdings").length;
        const repeated = again.startsWith("这个模板之前已经采用过") && (await items.count()) === 2 && duplicates === 1;
        return { pass: afterReload && repeated, observed: `（第一件事）刷新后地址 ${url(page)}，标题“${title}”，左侧方法 ${itemCount} 个。（第二件事）再采用同一个模板，提示“${again}”；左侧方法 ${await items.count()} 个，列表接口里 rvm_preset_daily-holdings 出现 ${duplicates} 次` };
      });

      await ctx.step(page, "修改方法 / 新建方法去问股", "点右上角“修改方法”；回到 /review 后再点左上角“新建方法”", "两次都进入问股，输入框里分别填好“我想修改复盘方法「行业复盘」：”和“帮我建一个复盘方法：…”，但都没有发出去", async () => {
        const title = await h1(page);
        await page.getByRole("button", { name: "修改方法", exact: true }).click();
        const edit = await prefillCheck(page, `我想修改复盘方法「${title}」：`);
        await page.goto(`${ctx.base}/review`, { waitUntil: "load" });
        await settle(page);
        await page.getByRole("button", { name: "新建方法", exact: true }).click();
        const create = await prefillCheck(page, "帮我建一个复盘方法：");
        return { pass: edit.pass && create.pass, observed: `修改方法：${edit.observed}；新建方法：${create.observed}` };
      });

      await ctx.step(page, "打开不存在的方法", "地址栏打开 /review?method=no-such-method", "明确提示方法不存在并可重试，不显示空白页或一直加载", async () => {
        await page.goto(`${ctx.base}/review?method=no-such-method`, { waitUntil: "load" });
        await page.getByRole("button", { name: "重试", exact: true }).waitFor({ timeout: 15_000 });
        const loaded = await settle(page);
        const text = await ctx.text(page);
        return { pass: loaded && (await page.getByRole("button", { name: "重试", exact: true }).count()) === 1 && text.includes("复盘方法不存在"), observed: `加载提示已消失=${loaded}；提示：${(/复盘方法不存在|这个周期还没有复盘结果|不存在[^ ]*/.exec(text)?.[0]) ?? "没有看到“不存在”类提示"}；“重试”按钮 ${await page.getByRole("button", { name: "重试", exact: true }).count()} 个` };
      });
    } finally {
      await context.close().catch(() => undefined);
    }
  },
};
export default scenario;
