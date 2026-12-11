/**
 * 使用记录（/usage）。预期来自页面的实际行为：
 * - 入口在左下角账户菜单的「使用记录」；默认范围「近 7 天」；
 * - 四个汇总卡：总开销、调用次数、总 Tokens、失败次数；按天开销、按模型开销两张图；下方调用记录表；
 * - 记录表每页 50 条，有更多时出现「加载更多」；没有数据时显示「暂无数据」「该时间段暂无调用」；
 * - 范围只存在页面状态里，刷新后回到默认的近 7 天。
 * 数据来自模拟连接器的 usage.* 命令（近 30 天每天 9 条，其中两天为空）。
 */
import type { Scenario } from "../harness.mts";

const beijingDay = (offsetDays: number) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + offsetDays * 24 * 3600 * 1000));

const scenario: Scenario = {
  area: "usage",
  title: "使用记录",
  routes: ["/usage"],
  async run(ctx) {
    const context = await ctx.newContext();
    const page = await ctx.page(context);
    const costCard = () => page.getByText("总开销", { exact: true }).locator("..").getByText(/^¥/);
    const cardValue = (label: string) => page.getByText(label, { exact: true }).locator("..").locator(":scope > div").nth(1);
    const waitSummary = async () => {
      await costCard().waitFor({ state: "visible", timeout: 20_000 });
    };
    const rangeButton = (name: string) => page.getByRole("button", { name, exact: true });
    const rows = () => page.locator("tbody tr");
    /** 范围按钮是否处于选中态（选中时按钮是实心深绿）。 */
    const selected = (name: string) => rangeButton(name).evaluate((node) => (node.getAttribute("class") ?? "").includes("bg-[#52705f]"));
    const calls = async () => Number((await cardValue("调用次数").innerText()).replace(/,/g, ""));
    const lastRowTime = async () => ((await rows().count()) ? await rows().last().locator("td:first-child").innerText() : "");
    /** 等新范围的汇总和记录都换掉：调用次数变了，并且记录表的行数或最后一行变了。 */
    const settle = async (beforeCalls: number, beforeCount: number, beforeLast: string) => {
      await page.waitForFunction(([previousCalls, previousCount, previousLast]) => {
        const card = [...document.querySelectorAll("div")].find((node) => node.textContent === "调用次数")?.parentElement;
        if (!card) return false;
        const value = card.textContent.replace("调用次数", "").replace(/,/g, "");
        if (value === "" || Number(value) === previousCalls) return false;
        const rowsNow = document.querySelectorAll("tbody tr").length;
        if (rowsNow !== previousCount) return true;
        return rowsNow > 0 && (document.querySelector("tbody tr:last-child td")?.textContent ?? "") !== previousLast;
      }, [beforeCalls, beforeCount, beforeLast] as [number, number, string]);
    };
    const report = (checks: Record<string, boolean>, extra = "") => ({
      pass: Object.values(checks).every(Boolean),
      observed: `${Object.entries(checks).map(([name, ok]) => `${name}=${ok ? "是" : "否"}`).join("，")}${extra ? `；${extra}` : ""}`,
    });
    const summaryText = async () => `总开销 ${(await costCard().innerText()).trim()}，调用次数 ${(await cardValue("调用次数").innerText()).trim()}，总 Tokens ${(await cardValue("总 Tokens").innerText()).trim()}，失败次数 ${(await cardValue("失败次数").innerText()).trim()}`;

    await ctx.login(page);
    await ctx.open(page, "/attention");
    await ctx.step(page, "从账户菜单进入", "在待办页点左下角账户按钮，再点菜单里的「使用记录」", "进入使用记录页：标题「使用记录」，右上角显示当前账号，默认选中「近 7 天」，四个汇总卡都有数字", async () => {
      const nav = page.getByRole("navigation", { name: "主导航" });
      await nav.getByText(ctx.user.username, { exact: true }).click();
      await page.getByRole("menuitem", { name: "使用记录" }).click();
      await page.waitForURL((url) => url.pathname === "/usage");
      await waitSummary();
      const body = await ctx.text(page);
      return report({ 地址: new URL(page.url()).pathname === "/usage", 标题: body.includes("使用记录"), 账号: body.includes(ctx.user.username), 默认近7天: await selected("近 7 天") }, await summaryText());
    });

    await ctx.step(page, "近 7 天有数据", "承接上一步，看页面主体", "按模型开销列出模型和金额；调用记录表有时间、模型、来源、token、费用、耗时、状态；表里有页面没登记显示名的模型（原样显示编号）和没记到模型的调用（破折号）", async () => {
      const table = await page.locator("table").innerText();
      const dayBars = await page.locator('[title^="20"][title*="：¥"]').count();
      const modelNames = await page.getByText("按模型开销", { exact: true }).locator("..").innerText();
      return report({
        表头: ["时间", "模型", "来源", "输入/输出", "费用", "耗时", "状态"].every((name) => table.includes(name)),
        登记过的模型显示名: table.includes("GPT-5.6 Sol"),
        未登记的模型原样显示: table.includes("glm-9-preview"),
        没记到模型的调用: /—\s*—\s*0\.0k \/ 0\.0k\s*—/.test(table),
        来源有自动和手动: table.includes("自动") && table.includes("手动"),
        成功与失败: table.includes("成功") && table.includes("失败"),
        模型图有金额: /GPT-5\.6 Sol[\s\S]*¥\d/.test(modelNames),
        "按天图有 7 根": dayBars === 7,
      }, `按天图 ${dayBars} 根柱；表格 ${await rows().count()} 行；${await summaryText()}`);
    });

    await ctx.step(page, "切到今天", "点范围按钮「今天」", "「今天」变为选中，数字变小，记录表里每行的时间都是今天", async () => {
      const before = await calls();
      const beforeCount = await rows().count();
      const beforeLast = await lastRowTime();
      await rangeButton("今天").click();
      await settle(before, beforeCount, beforeLast);
      const today = beijingDay(0);
      const times = await rows().locator("td:first-child").allInnerTexts();
      return report({ 今天选中: await selected("今天"), 调用次数变少: (await calls()) < before, 都在今天: times.length > 0 && times.every((time) => time.startsWith(`${today} `)) }, `${await summaryText()}；表里 ${times.length} 行，时间从 ${times[0]} 到 ${times[times.length - 1]}`);
    });

    await ctx.step(page, "切到近 30 天", "点范围按钮「近 30 天」", "按天开销图画满 30 天，其中没有调用的两天没有柱子；记录表先显示 50 行并出现「加载更多」", async () => {
      const before = await calls();
      const beforeCount = await rows().count();
      const beforeLast = await lastRowTime();
      await rangeButton("近 30 天").click();
      await settle(before, beforeCount, beforeLast);
      const titles = await page.locator('[title^="20"][title*="：¥"]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute("title") ?? ""));
      const emptyDays = titles.filter((title) => /：¥0\.000（0 次）$/.test(title));
      const body = await ctx.text(page);
      return report({ "30根柱": titles.length === 30, 没调用的两天: emptyDays.length === 2, 第一页50行: (await rows().count()) === 50, 有加载更多: body.includes("加载更多"), 近30天选中: await selected("近 30 天") }, `${await summaryText()}；没有调用的日期：${emptyDays.map((title) => title.slice(0, 10)).join("、")}`);
    });

    await ctx.step(page, "按天开销图看得清", "承接上一步，看按天开销图的数字和日期；再把鼠标依次移到几根柱子上", "天数多时不逐根写金额：图右上角显示某一天的日期、金额和次数，鼠标移到哪根柱子上就换成哪天，只有那根柱子上方写金额；底下的日期能读全，金额互不重叠", async () => {
      const chart = page.locator('[title^="20"][title*="：¥"]').first().locator("xpath=../..");
      const readability = await chart.evaluate((node) => {
        const groups = [...node.querySelectorAll("div.group")];
        const values: Array<{ text: string; box: DOMRect }> = [];
        const dates: Array<{ text: string; clipped: boolean }> = [];
        for (const group of groups) {
          const spans = group.querySelectorAll(":scope > span");
          for (const span of [spans[0]]) {
            if (span && (span.textContent ?? "").trim() !== "") values.push({ text: span.textContent ?? "", box: span.getBoundingClientRect() });
          }
          const label = spans[spans.length - 1];
          if (label && (label.textContent ?? "").trim() !== "") dates.push({ text: label.textContent ?? "", clipped: label.scrollWidth > label.clientWidth + 1 });
        }
        let valueOverlaps = 0;
        for (let i = 0; i < values.length; i++) {
          for (let j = i + 1; j < values.length; j++) {
            const a = values[i].box;
            const b = values[j].box;
            if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) { valueOverlaps++; break; }
          }
        }
        return { values: values.length, valueOverlaps, dates: dates.length, clippedDates: dates.filter((item) => item.clipped).length, sample: dates.slice(0, 6).map((item) => item.text) };
      });
      /** 悬停某根柱子后读出的内容：图右上角的读数和柱子上方的金额。 */
      const hoverReadout = async (index: number) => {
        const bar = page.locator('[title^="20"][title*="：¥"]').nth(index);
        const title = (await bar.getAttribute("title")) ?? "";
        const amount = title.split("：")[1] ?? "";
        const number = amount.replace("¥", "").split("（")[0];
        await bar.hover();
        await page.waitForFunction(([day, text, expected]) => {
          const card = [...document.querySelectorAll("div")].find((node) => node.textContent === "按天开销")?.parentElement;
          const shown = [...document.querySelectorAll('[title^="20"][title*="：¥"] > span:first-child')].filter((node) => node.textContent === expected);
          return Boolean(card?.textContent?.includes(day)) && Boolean(card?.textContent?.includes(text)) && shown.length === 1;
        }, [title.slice(5, 10), amount, number] as [string, string, string]);
        return title;
      };
      const hovered = [];
      for (const index of [0, 7, 29]) hovered.push(await hoverReadout(index));
      return report({ 金额标签互不重叠: readability.valueOverlaps === 0, 日期标签没有被截断: readability.clippedDates === 0, 日期标签不止一个: readability.dates >= 4, 悬停哪天就读出哪天: new Set(hovered).size === 3 }, `前几个日期标签：${readability.sample.map((t) => `「${t}」`).join("")}；共 ${readability.values} 个金额标签，其中 ${readability.valueOverlaps} 个与别的标签重叠；共 ${readability.dates} 个日期标签，其中 ${readability.clippedDates} 个被截断；悬停读出：${hovered.join("、")}`);
    });

    await ctx.step(page, "加载更多", "点记录表下方的「加载更多」", "表里追加下一页（共 100 行），仍然有「加载更多」；追加后最早一行比追加前更早", async () => {
      const lastBefore = await rows().last().locator("td:first-child").innerText();
      await page.getByRole("button", { name: "加载更多" }).click();
      await page.waitForFunction(() => document.querySelectorAll("tbody tr").length === 100);
      const lastAfter = await rows().last().locator("td:first-child").innerText();
      return report({ 追加到100行: (await rows().count()) === 100, 更早的记录在前: lastAfter < lastBefore, 仍有加载更多: (await ctx.text(page)).includes("加载更多") }, `追加前最后一行 ${lastBefore}，追加后最后一行 ${lastAfter}`);
    });

    await ctx.step(page, "自定义范围：没有调用", "点「自定义」，把起止日期改成 2020-01-01 至 2020-01-02", "出现两个日期框；总开销 ¥0.000、次数 0，按模型开销写「暂无数据」，按天开销只剩两根灰色基线，表里写「该时间段暂无调用」，没有「加载更多」", async () => {
      await rangeButton("自定义").click();
      const dates = page.locator('input[type="date"]');
      await dates.nth(1).waitFor();
      const defaults = `${await dates.nth(0).inputValue()} 至 ${await dates.nth(1).inputValue()}`;
      const before = await calls();
      const beforeCount = await rows().count();
      const beforeLast = await lastRowTime();
      await dates.nth(0).fill("2020-01-01");
      await dates.nth(1).fill("2020-01-02");
      await settle(before, beforeCount, beforeLast);
      await page.getByText("该时间段暂无调用").waitFor();
      const body = await ctx.text(page);
      const dayTitles = await page.locator('[title^="20"]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute("title") ?? ""));
      return report({
        自定义选中: await selected("自定义"),
        总开销为零: (await costCard().innerText()).trim() === "¥0.000",
        次数为零: (await cardValue("调用次数").innerText()).trim() === "0",
        模型图暂无数据: (await page.getByText("暂无数据", { exact: true }).count()) === 1,
        按天图两天都是零: dayTitles.length === 2 && dayTitles.every((title) => /：¥0\.000（0 次）$/.test(title)),
        表里无调用: body.includes("该时间段暂无调用"),
        没有加载更多: !body.includes("加载更多"),
      }, `日期框默认值 ${defaults}；按天图 ${dayTitles.join("｜")}；${await summaryText()}`);
    });

    await ctx.step(page, "自定义范围：起止写反", "把起始日期改到结束日期之后（2020-01-05 至 2020-01-02）", "页面不报错，按没有数据展示", async () => {
      const before = await calls();
      const beforeLast = await lastRowTime();
      await page.locator('input[type="date"]').nth(0).fill("2020-01-05");
      // 调用次数本来就是 0：等记录表先清空、再重新给出结论。
      await page.getByText("该时间段暂无调用").waitFor({ state: "detached" }).catch(() => undefined);
      await page.getByText("该时间段暂无调用").waitFor();
      if (before === 0 && beforeLast === "") await page.waitForTimeout(800);
      const body = await ctx.text(page);
      return report({ 没有报错: !body.includes("网络错误") && !body.includes("加载失败"), 按无数据展示: body.includes("该时间段暂无调用") && (await costCard().innerText()).trim() === "¥0.000" }, await summaryText());
    });

    await ctx.step(page, "刷新后回到默认范围", "按刷新", "回到默认的「近 7 天」，有数据；日期框不再显示", async () => {
      await page.reload({ waitUntil: "load" });
      await waitSummary();
      return report({ 地址: new URL(page.url()).pathname === "/usage", 默认近7天: await selected("近 7 天"), 日期框隐藏: (await page.locator('input[type="date"]').count()) === 0, 有数据: (await rows().count()) > 0 }, await summaryText());
    });

    const anon = await ctx.newContext();
    const anonPage = await ctx.page(anon);
    await ctx.step(anonPage, "未登录不能看", "新开一个没有登录状态的窗口，打开 /usage", "被送回登录页", async () => {
      await anonPage.goto(`${ctx.base}/usage`, { waitUntil: "load" });
      await anonPage.waitForURL((url) => url.pathname === "/login");
      return report({ 送回登录页: new URL(anonPage.url()).pathname === "/login" }, `地址 ${new URL(anonPage.url()).pathname}`);
    });
    await ctx.dispose(anon);
    await ctx.dispose(context);
  },
};
export default scenario;
