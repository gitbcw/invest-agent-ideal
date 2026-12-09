/**
 * 自动化任务：列表 / 新建 / 详情 / 模板。预期来自页面源码（src/components/automation/workspace/*、src/app/globals.css）：
 * - 归档与删除的任务默认不出现，筛选里勾选“显示已归档和已删除”才出现；
 * - 模板页是 /automations/templates 重定向到 /automations?view=templates，点卡片带着模板进新建页并预填；
 * - 新建页的“保存 / 取消”在页头，表单底部和“返回”链接被样式隐藏；
 * - 新建的任务先保持暂停；启用、暂停、删除的结果在刷新后仍然成立；
 * - 连接器返回错误时，页面顶部出现红色提示条，带“重试”和关闭。
 *
 * 模拟连接器约定：taskId 为 task-busy 的“故障样本”任务，暂停/启用/删除会返回“任务正在执行”。
 */
import type { Scenario } from "../harness.mts";

const scenario: Scenario = {
  area: "automation",
  title: "自动化任务",
  routes: ["/automations", "/automations/new", "/automations/[taskId]", "/automations/templates"],
  async run(ctx) {
    const context = await ctx.newContext();
    const page = await ctx.page(context);
    page.on("dialog", (dialog) => void dialog.accept());
    const url = () => new URL(page.url());
    const path = () => url().pathname + url().search;
    /** 等到页面可见文字满足条件（最多 15 秒），返回这份文字。任务行在页面里有移动端、桌面端两份，
     * 其中一份是隐藏的，所以按“看得见的文字”等，而不是按第一个匹配的元素等。 */
    const until = async (ready: (text: string) => boolean, timeoutMs = 15_000) => {
      let text = await ctx.text(page);
      for (const end = Date.now() + timeoutMs; !ready(text) && Date.now() < end; ) {
        await page.waitForTimeout(250);
        text = await ctx.text(page);
      }
      return text;
    };
    const see = (part: string) => until((text) => text.includes(part));
    const noSee = async (part: string, after: string) => until((text) => !text.includes(part) && text.includes(after));
    const waitValue = async (placeholder: string, value: string) => {
      const input = page.getByPlaceholder(placeholder);
      for (let i = 0; i < 60 && (await input.inputValue()) !== value; i++) await page.waitForTimeout(250);
      return input.inputValue();
    };
    const row = (name: string) => page.locator("div.relative.grid").filter({ hasText: name });
    const rowMenu = (name: string) => row(name).getByRole("button", { name: /的更多操作/ });
    const openFilter = async () => {
      await page.getByRole("button", { name: /^筛选/ }).click();
    };
    const NAME_PLACEHOLDER = "例如：每周整理我的研究资料";
    const DESC_PLACEHOLDER = "描述要处理什么、关注哪些规则，以及你希望看到什么结果。";

    await ctx.login(page);
    await ctx.open(page, "/automations");
    await ctx.step(page, "任务列表有数据", "登录后打开 /automations", "列出模拟数据里的任务，每行有名称、执行规则、最近一次、下次执行和状态；已归档、已删除的任务默认不出现", async () => {
      const text = await see("每日市场重要信息");
      const names = ["每日市场重要信息", "每周观察池复盘", "持仓公司公告摘要", "盘中数据盯盘", "定期更新投资跟踪表", "故障样本（操作会失败）"];
      const shown = names.every((name) => text.includes(name));
      const hidden = !text.includes("旧版复盘任务") && !text.includes("已删除的测试任务");
      const columns = ["任务名称 / 说明", "执行规则", "最近一次", "下次执行", "状态", "操作"].every((label) => text.includes(label));
      const states = ["已启用", "已暂停", "需要处理", "尚未运行", "运行中 ·"].every((label) => text.includes(label));
      return { pass: shown && hidden && columns && states, observed: `${names.length} 个默认任务都出现=${shown}；已归档/已删除被隐藏=${hidden}；表头齐全=${columns}；已启用 / 已暂停 / 需要处理 / 尚未运行 / 运行中这些样子都出现=${states}；“全部”计数：${text.slice(text.indexOf("全部"), text.indexOf("全部") + 6)}` };
    });

    await ctx.step(page, "搜索不到任务", "在右上角搜索框输入一个不存在的关键词", "列表变成空状态：没有找到匹配的任务，并给出“清除搜索和筛选”按钮；点它后列表恢复", async () => {
      await page.getByLabel("搜索定时任务").fill("不存在的任务zzz");
      const empty = await noSee("每日市场重要信息", "没有找到匹配的任务");
      const searchUrl = path();
      await page.getByRole("button", { name: "清除搜索和筛选" }).first().click();
      const restored = await noSee("没有找到匹配的任务", "每日市场重要信息");
      return { pass: empty.includes("试试换个关键词") && searchUrl.includes("query=") && !url().search && restored.includes("故障样本"), observed: `搜索后地址 ${searchUrl}，出现“没有找到匹配的任务”=${empty.includes("没有找到匹配的任务")}；点清除后地址 ${path()}，列表恢复=${restored.includes("每日市场重要信息") && restored.includes("故障样本")}` };
    });

    await ctx.step(page, "按状态、频率筛选，并显示已归档和已删除", "点状态“需要处理”；再点“全部”后到筛选里选执行频率“每周指定日期”；清除后再到筛选里勾选“显示已归档和已删除”", "每一步只剩符合条件的任务：需要处理只剩“持仓公司公告摘要”；每周指定日期只剩“每周观察池复盘”；勾选后出现“旧版复盘任务”“已删除的测试任务”，地址栏带着筛选条件", async () => {
      await page.getByRole("button", { name: "需要处理" }).click();
      const attention = await noSee("每日市场重要信息", "持仓公司公告摘要");
      const attentionUrl = path();
      await page.getByRole("button", { name: /^全部/ }).click();
      await noSee("持仓公司公告摘要", "每日市场重要信息");
      await openFilter();
      await page.getByLabel("执行频率").selectOption({ label: "每周指定日期" });
      const weekly = await noSee("每日市场重要信息", "每周观察池复盘");
      const weeklyUrl = path();
      await page.getByRole("button", { name: "清除筛选" }).click();
      await noSee("每周观察池复盘", "每日市场重要信息");
      await openFilter();
      await page.getByLabel("显示已归档和已删除").click();
      const withArchived = await until((text) => text.includes("旧版复盘任务") && text.includes("已删除的测试任务"));
      const archivedUrl = path();
      await page.getByRole("button", { name: "清除筛选" }).click();
      const cleared = await noSee("旧版复盘任务", "每日市场重要信息");
      const onlyWeekly = !weekly.includes("盘中数据盯盘") && !weekly.includes("故障样本");
      return {
        pass: onlyWeekly && weeklyUrl.includes("frequencies=weekly") && !weeklyUrl.includes("status=") && archivedUrl === "/automations?archived=1" && withArchived.includes("已删除的测试任务") && cleared.includes("持仓公司公告摘要"),
        observed: `需要处理后只剩公告摘要=${!attention.includes("每日市场重要信息")}，地址 ${attentionUrl}；每周指定日期后只剩观察池复盘=${onlyWeekly}，地址 ${weeklyUrl}；勾选后出现“旧版复盘任务”“已删除的测试任务”=${withArchived.includes("已删除的测试任务")}，地址 ${archivedUrl}；清除后恢复默认=${cleared.includes("持仓公司公告摘要") && cleared.includes("每日市场重要信息")}，地址 ${path()}`,
      };
    });

    await ctx.step(page, "模板页与模板预填", "地址栏打开 /automations/templates，再点“每日市场重要信息推送”卡片", "模板页落到 /automations?view=templates，列出 7 张模板卡片并带分类；点卡片进入新建页，已填好名称、说明、交易日 08:30，并打开结果通知", async () => {
      await ctx.open(page, "/automations/templates");
      const landed = path();
      await page.getByRole("heading", { name: "每日市场重要信息推送" }).waitFor({ state: "visible", timeout: 15_000 });
      const cards = await page.getByRole("heading", { level: 3 }).allInnerTexts();
      const categories: string[] = [];
      for (const name of ["信息跟踪", "复盘整理", "文件处理", "选股"]) {
        if ((await page.getByText(name, { exact: true }).count()) > 0) categories.push(name);
      }
      await page.getByRole("link", { name: /每日市场重要信息推送/ }).click();
      await page.waitForURL((current) => current.pathname === "/automations/new");
      const name = await waitValue(NAME_PLACEHOLDER, "每日市场重要信息");
      const description = await page.getByPlaceholder(DESC_PLACEHOLDER).inputValue();
      const frequency = await page.getByLabel("执行频率").inputValue();
      const time = await page.getByLabel("执行时间").inputValue();
      const notice = await page.getByLabel("发送执行结果通知").isChecked();
      const pass = landed.startsWith("/automations?view=templates") && cards.length === 7 && categories.length === 4 && path() === "/automations/new?template=daily-market-information" && name === "每日市场重要信息" && frequency === "trading_days" && time === "08:30" && notice && description.length > 0;
      return { pass, observed: `模板页地址 ${landed}，卡片 ${cards.length} 张（${cards.join("｜")}），分类 ${categories.length} 种；点卡片后地址 ${path()}；预填名称“${name}”、说明 ${description.length} 字、频率=${frequency}、时间=${time}、通知开关=${notice}` };
    });

    await ctx.step(page, "任务名称为空时不能保存", "在新建页把任务名称清空，点右上角“保存”", "不发起创建，仍停在新建页，名称输入框被标为必填", async () => {
      const nameInput = page.getByPlaceholder(NAME_PLACEHOLDER);
      await nameInput.fill("");
      const before = path();
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await page.waitForTimeout(1000);
      const validation = await nameInput.evaluate((element) => (element as HTMLInputElement).validationMessage);
      const stillNew = path() === before;
      return { pass: stillNew && validation !== "", observed: `点击后地址 ${path()}（之前 ${before}）；停留在新建页=${stillNew}；浏览器对名称框的校验提示：“${validation}”` };
    });

    const createdName = "验证任务-界面验证";
    await ctx.step(page, "新建任务后出现在列表里", "填任务名称“验证任务-界面验证”、说明，频率选每周指定日期并勾周三（周一默认已选），时间 09:15，点右上角“保存”", "回到任务列表，新任务排在最前，状态是已暂停，执行规则“每周 周一、周三 09:15”，最近一次“尚未运行”，下次执行“已暂停”", async () => {
      await page.getByPlaceholder(NAME_PLACEHOLDER).fill(createdName);
      await page.getByPlaceholder(DESC_PLACEHOLDER).fill("每周一、周三整理我关注公司的最新动态。");
      await page.getByLabel("执行频率").selectOption({ label: "每周指定日期" });
      await page.getByText("周三", { exact: true }).click();
      await page.getByLabel("执行时间").fill("09:15");
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await page.waitForURL((current) => current.pathname === "/automations" && (current.searchParams.get("view") === "tasks" || !current.search));
      const text = await until((value) => value.includes(createdName) && value.includes("每周 周一、周三 09:15"));
      const at = text.indexOf(createdName);
      const rowText = text.slice(at, at + 80);
      const pass = text.indexOf(createdName) < text.indexOf("故障样本") && rowText.includes("尚未运行") && rowText.includes("已暂停");
      return { pass, observed: `回到 ${path()}；新任务排在第一位=${text.indexOf(createdName) < text.indexOf("故障样本")}；该行文字：${rowText}` };
    });

    let taskId = "";
    await ctx.step(page, "新任务的详情页", "在列表里点“验证任务-界面验证”", "进入 /automations/[taskId]：状态已暂停、版本 1、执行规则“每周 周一、周三 09:15”、下次执行“已暂停”、附件“未添加附件”、结果投递“有重要变化时推送通知”，最近运行显示“还没有运行记录”，顶部有任务目标 / 依赖与产物 / 最近结果 / 需要注意四块", async () => {
      await page.getByRole("link", { name: new RegExp(createdName) }).click();
      await page.waitForURL((current) => /^\/automations\/task-/.test(current.pathname));
      taskId = url().pathname;
      const text = await until((value) => value.includes("需要注意") && value.includes("最近结果") && value.includes("还没有运行记录"));
      const parts = ["已暂停", "版本 1", "每周 周一、周三 09:15", "未添加附件", "有重要变化时推送通知", "还没有运行记录", "任务目标", "依赖与产物", "最近结果", "需要注意"].map((part) => [part, text.includes(part)] as const);
      const next = text.slice(text.indexOf("下次执行"), text.indexOf("下次执行") + 10);
      const buttons: Array<[string, boolean]> = [];
      for (const label of ["删除", "立即运行一次", "启用定时"]) {
        buttons.push([label, (await page.getByRole("button", { name: label, exact: true }).count()) > 0]);
      }
      buttons.push(["编辑", (await page.getByRole("link", { name: "编辑", exact: true }).count()) > 0]);
      return { pass: parts.every(([, found]) => found) && next.includes("已暂停") && buttons.every(([, found]) => found), observed: `地址 ${taskId}；${parts.map(([part, found]) => `${part}=${found ? "有" : "无"}`).join("，")}；${next}；入口（删除 / 立即运行一次 / 启用定时 是按钮，编辑是链接）${buttons.map(([label, found]) => `${label}=${found ? "有" : "无"}`).join("，")}` };
    });

    const renamedName = "验证任务-已改名";
    await ctx.step(page, "编辑任务并保存", "在详情页点“编辑”，把任务名称改成“验证任务-已改名”，点右上角“保存”（编辑时页头按钮仍叫“保存”）", "回到任务列表，显示新名称、旧名称消失；刷新后仍是新名称；详情页版本变成 2", async () => {
      await page.getByRole("link", { name: "编辑", exact: true }).click();
      await page.waitForURL((current) => current.pathname === "/automations/new" && current.searchParams.get("edit") !== null);
      await waitValue(NAME_PLACEHOLDER, createdName);
      await page.getByPlaceholder(NAME_PLACEHOLDER).fill(renamedName);
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await page.waitForURL((current) => current.pathname === "/automations");
      const text = await until((value) => value.includes(renamedName));
      const listPath = path();
      await page.reload({ waitUntil: "load" });
      const reloaded = await until((value) => value.includes(renamedName));
      await page.goto(`${ctx.base}${taskId}`, { waitUntil: "load" });
      const detail = await until((value) => value.includes("需要注意") && value.includes("版本 2"));
      return { pass: !text.includes(createdName) && !reloaded.includes(createdName) && detail.includes("版本 2") && detail.includes(renamedName), observed: `保存后回到 ${listPath}，列表显示新名称=${text.includes(renamedName)}、旧名称消失=${!text.includes(createdName)}；刷新后仍是新名称=${reloaded.includes(renamedName)}；详情页版本=${detail.includes("版本 2") ? "2" : "不是 2"}、名称=${detail.includes(renamedName) ? renamedName : "未更新"}` };
    });

    await ctx.step(page, "在详情页启用定时，刷新后仍为启用", "在详情页点“启用定时”，然后按刷新", "状态从“已暂停”变成“定时执行中”，按钮变成“暂停执行”，“下次执行”显示具体时间；刷新后仍然是启用状态", async () => {
      await page.getByRole("button", { name: "启用定时" }).click();
      const enabled = await until((value) => value.includes("暂停执行") && !value.includes("启用定时"));
      const next = enabled.slice(enabled.indexOf("下次执行"), enabled.indexOf("下次执行") + 24);
      await page.reload({ waitUntil: "load" });
      const reloaded = await until((value) => value.includes("需要注意") && value.includes("暂停执行"));
      return { pass: enabled.includes("定时执行中") && !next.includes("已暂停") && reloaded.includes("定时执行中"), observed: `启用后状态=${enabled.includes("定时执行中") ? "定时执行中" : "未变"}，按钮已换成“暂停执行”=${enabled.includes("暂停执行")}，${next}；刷新后仍为定时执行中=${reloaded.includes("定时执行中")}` };
    });

    await ctx.step(page, "在列表里用开关暂停，刷新后仍为暂停", "点“返回任务列表”，点“验证任务-已改名”这一行的开关（暂停定时执行），然后按刷新", "该行开关变为未启用，文字是“已暂停”，下次执行“已暂停”；刷新后保持不变", async () => {
      await page.getByRole("link", { name: /返回任务列表/ }).click();
      await page.waitForURL((current) => current.pathname === "/automations");
      await until((value) => value.includes(renamedName));
      const toggle = row(renamedName).getByRole("switch");
      const before = await toggle.getAttribute("aria-checked");
      await toggle.click();
      await row(renamedName).getByRole("switch", { name: "启用定时执行" }).waitFor({ state: "visible" });
      const after = await toggle.getAttribute("aria-checked");
      const rowText = (await row(renamedName).innerText()).replace(/\s+/g, " ");
      await page.reload({ waitUntil: "load" });
      await row(renamedName).getByRole("switch", { name: "启用定时执行" }).waitFor({ state: "visible" });
      const reloaded = await row(renamedName).getByRole("switch").getAttribute("aria-checked");
      return { pass: before === "true" && after === "false" && reloaded === "false" && rowText.includes("已暂停"), observed: `开关 点击前=${before}，点击后=${after}，刷新后=${reloaded}；暂停后该行文字：${rowText}` };
    });

    await ctx.step(page, "操作失败时的出错提示", "在任务列表点“故障样本（操作会失败）”这一行的开关（暂停定时执行）", "页面顶部出现红色提示条，写着连接器返回的原因“任务正在执行，请稍后再试”，带“重试”和关闭；任务状态不变，仍是已启用", async () => {
      const toggle = row("故障样本（操作会失败）").getByRole("switch");
      await toggle.click();
      const text = await see("任务正在执行，请稍后再试");
      const retry = await page.getByRole("button", { name: "重试", exact: true }).count();
      const close = page.getByLabel("关闭错误提示");
      const closeButton = await close.count();
      const kept = (await toggle.getAttribute("aria-checked")) === "true";
      return { pass: retry === 1 && closeButton === 1 && kept, observed: `提示条出现=${text.includes("任务正在执行，请稍后再试")}；“重试”按钮 ${retry} 个，关闭按钮 ${closeButton} 个；任务开关仍为启用=${kept}；列表其余部分照常显示=${text.includes("每日市场重要信息")}` };
    });

    await ctx.step(page, "删除任务", "在“验证任务-已改名”这一行点“更多操作”，选“删除任务”并确认弹窗；再到筛选里勾选“显示已归档和已删除”，打开该行的更多操作", "确认后任务从默认列表消失；勾选后它以“已删除”状态出现，这一行不再有运行按钮，更多操作里只剩“在对话中继续”和“复制为新建任务”", async () => {
      await rowMenu(renamedName).click();
      await page.getByRole("button", { name: "删除任务" }).click();
      const gone = await noSee(renamedName, "每日市场重要信息");
      await openFilter();
      await page.getByLabel("显示已归档和已删除").click();
      await until((text) => text.includes(renamedName));
      // 筛选浮层盖住了第一行的操作按钮，先收起它再打开这一行的更多操作。
      await page.getByRole("button", { name: /^筛选/ }).click();
      const rowText = (await row(renamedName).innerText()).replace(/\s+/g, " ");
      const runButtons = await row(renamedName).getByRole("button", { name: /测试运行|运行中/ }).count();
      await rowMenu(renamedName).click();
      const menu = (await row(renamedName).locator("div.w-36").innerText()).replace(/\s+/g, " ");
      await rowMenu(renamedName).click();
      const pass = !gone.includes(renamedName) && rowText.includes("已删除") && runButtons === 0 && menu.includes("复制为新建任务") && menu.includes("在对话中继续") && !menu.includes("编辑任务") && !menu.includes("删除任务");
      return { pass, observed: `删除后默认列表里已无该任务=${!gone.includes(renamedName)}；勾选后重新出现，该行文字：${rowText}；运行按钮 ${runButtons} 个；更多操作菜单：${menu}` };
    });

    await ctx.step(page, "批量暂停与批量启用", "打开筛选点“清除筛选”，点“批量管理”，勾“全选当前结果”，在底部操作条点“暂停”；之后再全选点“启用”并确认弹窗", "批量暂停后提示“已完成 5 项，1 项未完成并保留勾选”，并写明故障样本的原因；故障样本保持启用；批量启用后其余任务恢复为已启用，故障样本仍未完成", async () => {
      await openFilter();
      await page.getByRole("button", { name: "清除筛选" }).click();
      await until((text) => text.includes("每日市场重要信息") && !text.includes("旧版复盘任务"));
      await page.getByRole("button", { name: "批量管理" }).click();
      await page.getByLabel("全选当前结果").check();
      await page.getByRole("button", { name: "暂停", exact: true }).click();
      const paused = await see("未完成并保留勾选");
      const message = paused.slice(paused.indexOf("已完成"), paused.indexOf("已完成") + 90);
      const busy = row("故障样本（操作会失败）").getByRole("switch");
      const busyStillOn = (await busy.getAttribute("aria-checked")) === "true";
      const pausedCount = await page.locator("div.relative.grid").getByRole("switch", { name: "启用定时执行", checked: false }).count();
      await page.getByLabel("全选当前结果").check();
      await page.getByRole("button", { name: "启用", exact: true }).click();
      // 启用会弹确认框（已自动确认）。等 5 个任务都变回已启用再读提示。
      const activated = await until((value) => value.split("已启用").length - 1 === 6 && !value.includes("已暂停 已暂停"));
      const after = activated.slice(activated.indexOf("已完成"), activated.indexOf("已完成") + 60);
      const onNow = await page.locator("div.relative.grid").getByRole("switch", { name: "暂停定时执行", checked: true }).count();
      return { pass: message.includes("已完成 5 项，1 项未完成并保留勾选") && message.includes("任务正在执行，请稍后再试") && busyStillOn && pausedCount === 5 && onNow === 6, observed: `批量暂停提示：${message}；暂停后已暂停的任务 ${pausedCount} 个，故障样本仍为启用=${busyStillOn}；批量启用提示：${after}；之后已启用的任务 ${onNow} 个` };
    });

    await ctx.step(page, "打开不存在的任务", "地址栏打开 /automations/task-does-not-exist", "页面显示“找不到这个自动化内容”和“返回”按钮，不卡在加载状态", async () => {
      await ctx.open(page, "/automations/task-does-not-exist");
      const text = await see("找不到这个自动化内容");
      const loading = await page.locator(".animate-pulse").count();
      await page.getByRole("button", { name: "返回", exact: true }).click();
      await page.waitForURL((current) => current.pathname === "/automations");
      const back = await until((value) => value.includes("每日市场重要信息"));
      return { pass: text.includes("找不到这个自动化内容") && loading === 0 && !back.includes("任务不存在"), observed: `地址 ${url().pathname}；页面文字：${text.slice(text.indexOf("规则巡检") + 4, text.indexOf("规则巡检") + 80)}；加载占位块 ${loading} 个；点“返回”后回到 ${path()}，错误提示条是否还在=${back.includes("任务不存在")}` };
    });

    await ctx.dispose(context);
  },
};
export default scenario;
