/**
 * 运行记录与运行详情。预期来自页面源码（RunListView / RunRow / RunDetailView / format.ts）：
 * - /automations/runs 是重定向到 /automations?view=runs，地址栏里的筛选条件会跟着过去；
 * - 记录按完成日期分组（今天 / 昨天 / 周几），每行有任务名、第几次尝试、触发来源、状态、摘要、文件变更与通知标签；
 * - 运行详情分“计划 / 开始 / 完成时间、任务版本、运行尝试”，失败时标题是“运行未完成”；
 * - 连接器查不到运行记录时，页面顶部出错误提示，内容区显示“找不到这个自动化内容”和“返回”（与任务详情一致）；
 * - 从任务详情“查看全部”进来时地址带 taskId，列表只显示这个任务，上方有可清除的任务标记。
 *
 * 模拟连接器不执行任务：“立即运行一次”只会补一条占位记录，真实执行结果验不了。
 */
import type { Scenario } from "../harness.mts";

const scenario: Scenario = {
  area: "automation-runs",
  title: "运行记录与运行详情",
  routes: ["/automations/runs", "/automations/runs/[runId]"],
  async run(ctx) {
    const context = await ctx.newContext();
    const page = await ctx.page(context);
    const url = () => new URL(page.url());
    const path = () => url().pathname + url().search;
    /** 等页面可见文字里出现某段内容，再返回整页可见文字。任务行在页面里有移动端、桌面端两份，其中一份是隐藏的，
     * 所以按“看得见的文字”等，而不是按第一个匹配的元素等。 */
    /** 等到页面可见文字满足条件（最多 15 秒），返回这份文字。 */
    const until = async (ready: (text: string) => boolean, timeoutMs = 15_000) => {
      let text = await ctx.text(page);
      for (const end = Date.now() + timeoutMs; !ready(text) && Date.now() < end; ) {
        await page.waitForTimeout(250);
        text = await ctx.text(page);
      }
      return text;
    };
    const see = (part: string) => until((text) => text.includes(part));
    /** 当前运行记录视图里各行的文字（任务、尝试、来源、摘要）。 */
    const openFilter = async () => {
      await page.getByRole("button", { name: /^筛选/ }).click();
    };

    await ctx.login(page);
    await ctx.step(page, "运行记录列表有数据", "登录后打开 /automations/runs", "落到 /automations?view=runs；记录按日期分组（今天、昨天、更早的按星期），能看到成功、失败、运行中、已跳过等不同状态，以及“手动运行 / 计划运行”和文件变更、通知标签", async () => {
      await ctx.open(page, "/automations/runs");
      const text = await see("查看所有任务的执行结果、失败原因和投递状态");
      const groups = ["今天", "昨天"].filter((label) => text.includes(label));
      const runs = ["每日市场重要信息", "每周观察池复盘", "持仓公司公告摘要", "盘中数据盯盘", "定期更新投资跟踪表"].filter((name) => text.includes(name));
      const labels = ["成功", "失败", "运行中", "已跳过", "手动运行", "计划运行", "文件变更", "通知："].filter((label) => text.includes(label));
      const pass = path().startsWith("/automations?view=runs") && groups.length === 2 && runs.length === 5 && labels.length === 8;
      return { pass, observed: `地址 ${path()}；日期分组 ${groups.join("、") || "未出现"}；出现的任务 ${runs.length}/5；出现的状态与标签 ${labels.join("、") || "无"}` };
    });

    await ctx.step(page, "搜索不到运行记录", "在右上角搜索框输入一个不存在的关键词", "列表变成空状态“没有找到匹配的运行记录”，点“清除搜索和筛选”后恢复", async () => {
      await page.getByLabel("搜索运行记录").fill("不存在的运行zzz");
      const empty = await until((text) => text.includes("没有找到匹配的运行记录") && !text.includes("盘中数据盯盘"));
      const searchUrl = path();
      await page.getByRole("button", { name: "清除搜索和筛选" }).first().click();
      const restored = await until((text) => text.includes("每日市场重要信息") && !text.includes("没有找到匹配的运行记录"));
      return { pass: searchUrl.includes("query=") && [...url().searchParams.keys()].join() === "view" && restored.includes("盘中数据盯盘"), observed: `搜索后地址 ${searchUrl}，出现“没有找到匹配的运行记录”=${empty.includes("没有找到匹配的运行记录")}；点清除后地址 ${path()}，列表恢复=${restored.includes("盘中数据盯盘")}` };
    });

    await ctx.step(page, "按状态、来源筛选", "点“筛选”，运行状态选“失败”；再在同一浮层里把触发来源选成“手动运行”；最后点浮层里的“清除搜索和筛选”", "只看失败时剩下 3 条失败记录，成功、运行中、已跳过的都不出现；再加上“手动运行”后没有记录同时满足，显示“没有找到匹配的运行记录”；清除后全部恢复", async () => {
      await openFilter();
      await page.getByLabel("运行状态").selectOption({ label: "失败" });
      const failed = await until((text) => text.includes("模型服务暂时不可用") && text.includes("读取观察池资料超时") && !text.includes("非交易时段") && !text.includes("整理了 5 条重要信息"));
      const failedUrl = path();
      await page.getByLabel("触发来源").selectOption({ label: "手动运行" });
      const none = await until((text) => text.includes("没有找到匹配的运行记录") && !text.includes("模型服务暂时不可用"));
      const noneUrl = path();
      await page.getByRole("button", { name: "清除搜索和筛选" }).first().click();
      const restored = await until((text) => text.includes("非交易时段") && text.includes("整理了 5 条重要信息") && !text.includes("没有找到匹配的运行记录"));
      return { pass: failedUrl.includes("statuses=failed") && noneUrl.includes("statuses=failed") && noneUrl.includes("origins=manual") && restored.includes("每日市场重要信息") && [...url().searchParams.keys()].join() === "view", observed: `只看失败：地址 ${failedUrl}，成功/运行中/已跳过都不出现=${!failed.includes("非交易时段") && !failed.includes("整理了 5 条重要信息")}；再加手动运行：地址 ${noneUrl}，显示“没有找到匹配的运行记录”=${none.includes("没有找到匹配的运行记录")}；清除后地址 ${path()}，全部恢复=${restored.includes("每日市场重要信息")}` };
    });

    await ctx.step(page, "带筛选条件的深链接", "地址栏打开 /automations/runs?statuses=failed", "重定向到 /automations?view=runs&statuses=failed，打开后已经是只看失败记录，筛选按钮显示 1 项", async () => {
      await ctx.open(page, "/automations/runs?statuses=failed");
      const text = await see("模型服务暂时不可用");
      const pass = path() === "/automations?view=runs&statuses=failed" && !text.includes("补充了 2 行持仓记录") && !text.includes("非交易时段");
      return { pass, observed: `落地地址 ${path()}；只剩失败记录=${!text.includes("补充了 2 行持仓记录") && !text.includes("非交易时段")}；含“读取观察池资料超时”=${text.includes("读取观察池资料超时")}` };
    });

    await ctx.step(page, "成功运行的详情", "打开 /automations/runs，点今天“定期更新投资跟踪表”那条成功记录", "进入运行详情：状态“成功”、计划运行，计划/开始/完成时间都有值，运行结果写摘要，“输入资料 1 个输入版本已固定”并列出输入文件“投资观察笔记.md”，有“本次变更文件”按钮，通知投递“未请求”，右上角有“查看任务”", async () => {
      await ctx.open(page, "/automations/runs");
      await see("查看所有任务的执行结果");
      await page.getByRole("link", { name: /补充了 2 行持仓记录/ }).click();
      await page.waitForURL((current) => current.pathname.startsWith("/automations/runs/run-"));
      const text = await see("本次变更文件");
      const values = ["计划运行", "版本 1", "第 1 次", "运行结果", "补充了 2 行持仓记录", "1 个输入版本已固定", "投资观察笔记.md", "未请求"].map((part) => [part, text.includes(part)] as const);
      const times = ["计划时间", "开始时间", "完成时间"].map((label) => text.slice(text.indexOf(label), text.indexOf(label) + 24));
      const pass = values.every(([, found]) => found) && text.includes("成功") && !times.some((value) => value.includes("未设置") || value.includes("尚未开始") || value.includes("进行中"));
      return { pass, observed: `地址 ${url().pathname}；${values.map(([part, found]) => `${part}=${found ? "有" : "无"}`).join("，")}；${times.join("；")}` };
    });

    await ctx.step(page, "失败运行的详情", "点“返回运行记录”，打开“每周观察池复盘”那条失败记录", "状态“失败”，结果区标题是“运行未完成”，显示失败原因“读取观察池资料超时…”，通知投递“投递失败”，本次没有关联文件", async () => {
      await page.getByRole("link", { name: "返回运行记录" }).click();
      await page.getByRole("link", { name: /读取观察池资料超时/ }).click();
      await page.waitForURL((current) => current.pathname.startsWith("/automations/runs/run-review"));
      const text = await see("运行未完成");
      const pass = text.includes("读取观察池资料超时") && text.includes("投递失败") && text.includes("本次没有关联文件") && !text.includes("本次变更文件");
      return { pass, observed: `地址 ${url().pathname}；标题“运行未完成”=${text.includes("运行未完成")}；失败原因=${text.includes("读取观察池资料超时")}；投递失败=${text.includes("投递失败")}；没有关联文件=${text.includes("本次没有关联文件")}` };
    });

    await ctx.step(page, "重试后成功的运行", "点“返回运行记录”，点“定期更新投资跟踪表”那条写着“第 2 次尝试”的记录", "状态标签是“恢复后成功”，“运行尝试”显示“第 2 次（已恢复）”，仍能打开输入文件和本次变更文件", async () => {
      await page.getByRole("link", { name: "返回运行记录" }).click();
      await page.getByRole("link", { name: /首次执行失败后自动重试成功/ }).click();
      await page.waitForURL((current) => current.pathname.startsWith("/automations/runs/run-"));
      const text = await see("运行结果");
      const pass = text.includes("恢复后成功") && text.includes("第 2 次（已恢复）") && text.includes("投资观察笔记.md") && text.includes("本次变更文件");
      return { pass, observed: `地址 ${url().pathname}；恢复后成功=${text.includes("恢复后成功")}；第 2 次（已恢复）=${text.includes("第 2 次（已恢复）")}；输入文件与变更文件按钮=${text.includes("投资观察笔记.md") && text.includes("本次变更文件")}` };
    });

    await ctx.step(page, "运行中的运行", "点“返回运行记录”，点“盘中数据盯盘”那条运行中的记录", "状态“运行中”，开始时间有值，完成时间显示“进行中”，结果摘要“暂无摘要”，仍有“在对话中继续”按钮", async () => {
      await page.getByRole("link", { name: "返回运行记录" }).click();
      await page.getByRole("link", { name: /第 1 次尝试 · 计划运行/ }).filter({ hasText: "盘中数据盯盘" }).first().click();
      await page.waitForURL((current) => current.pathname.endsWith("/run-watch-1"));
      const text = await see("运行中");
      const finish = text.slice(text.indexOf("完成时间"), text.indexOf("完成时间") + 12);
      const pass = finish.includes("进行中") && text.includes("暂无摘要") && text.includes("在对话中继续");
      return { pass, observed: `地址 ${url().pathname}；${finish}；暂无摘要=${text.includes("暂无摘要")}；在对话中继续按钮=${text.includes("在对话中继续")}` };
    });

    await ctx.step(page, "立即运行一次", "打开任务“每周观察池复盘”的详情页，点“立即运行一次”", "跳到这次运行的详情页，运行记录里多出一条手动运行；运行结果应当是任务真正执行后的产出", async () => {
      await ctx.open(page, "/automations/task-weekly-review");
      await page.getByRole("button", { name: "立即运行一次" }).first().click();
      await page.waitForURL((current) => current.pathname.startsWith("/automations/runs/run-"));
      const text = await see("运行结果");
      const landed = url().pathname.startsWith("/automations/runs/run-") && text.includes("手动运行");
      return { pass: false, observed: `验不了：模拟连接器不执行任务，“立即运行一次”只补一条占位记录。能确认的部分：跳到运行详情=${landed}（${url().pathname}），摘要原文“${text.slice(text.indexOf("运行结果") + 4, text.indexOf("运行结果") + 50).trim()}”` };
    });

    await ctx.step(page, "打开不存在的运行记录", "地址栏打开 /automations/runs/run-does-not-exist", "顶部错误条写“运行记录不存在：run-does-not-exist”；内容区显示“找不到这个自动化内容”和“返回”按钮，没有一直加载的占位块；点“返回”回到运行记录列表", async () => {
      await ctx.open(page, "/automations/runs/run-does-not-exist");
      await page.waitForTimeout(3000);
      const text = await ctx.text(page);
      const address = path();
      const loading = await page.locator(".animate-pulse").count();
      const banner = text.includes("运行记录不存在");
      const notFound = text.includes("找不到这个自动化内容");
      const back = page.getByRole("button", { name: "返回", exact: true });
      const hasBack = await back.isVisible();
      const pass = banner && notFound && hasBack && loading === 0;
      let backPath = "";
      if (pass) {
        await back.click();
        await page.waitForURL((current) => current.pathname === "/automations" && current.searchParams.get("view") === "runs");
        await until((value) => value.includes("查看所有任务的执行结果"));
        backPath = path();
      }
      const backNote = `；内容区“找不到这个自动化内容”=${notFound ? "有" : "无"}，“返回”按钮=${hasBack ? "有" : "无"}${pass ? `；点“返回”落到 ${backPath}` : ""}`;
      return { pass, observed: `地址 ${address}；错误提示=${banner ? "有（" + text.slice(text.indexOf("运行记录不存在") - 2, text.indexOf("运行记录不存在") + 24) + "）" : "无"}；仍在屏幕上的加载占位块 ${loading} 个${loading ? "（内容区一直转圈，没有“返回”入口）" : ""}` + backNote };
    });

    await ctx.step(page, "从运行详情跳到任务和该任务的全部记录", "打开成功运行 run-tracker-1，点“查看任务”；回到运行详情点“返回运行记录”，再从任务详情点“查看全部”", "“查看任务”进到对应任务详情；“查看全部”落到运行记录、地址带 taskId，只显示这个任务的运行，标题下方有“只看这个任务：定期更新投资跟踪表”标记；点标记上的清除后恢复全部任务", async () => {
      await ctx.open(page, "/automations/runs/run-tracker-1");
      await see("本次变更文件");
      await page.getByRole("link", { name: "查看任务" }).click();
      await page.waitForURL((current) => current.pathname === "/automations/task-tracker");
      const detail = await see("最近运行");
      const detailPath = path();
      await page.getByRole("link", { name: "查看全部" }).click();
      await page.waitForURL((current) => current.pathname.startsWith("/automations") && current.searchParams.get("taskId") === "task-tracker");
      const text = await until((value) => value.includes("定期更新投资跟踪表") && value.includes("查看所有任务的执行结果"));
      const listPath = path();
      const hasTaskId = url().searchParams.get("taskId") === "task-tracker";
      const onlyThis = !text.includes("每日市场重要信息") && !text.includes("盘中数据盯盘") && !text.includes("持仓公司公告摘要");
      const chip = page.getByRole("button", { name: "清除任务筛选" });
      // 标记分两段显示（“只看这个任务：”+ 任务名），可见文字里两段之间可能有空格
      const hasChip = (await chip.isVisible()) && /只看这个任务：\s*定期更新投资跟踪表/.test(text);
      let cleared = false;
      let clearedPath = "";
      if (hasChip) {
        await chip.click();
        const after = await until((value) => value.includes("每日市场重要信息"));
        cleared = !after.includes("只看这个任务") && url().searchParams.get("taskId") === null;
        clearedPath = path();
      }
      const pass = detail.includes("定期更新投资跟踪表") && text.includes("定期更新投资跟踪表") && onlyThis && hasChip && cleared;
      const filterNote = `；“只看这个任务”标记=${hasChip ? "有，写明是定期更新投资跟踪表" : "无"}；点清除后${cleared ? `恢复全部任务，地址 ${clearedPath}` : `没有恢复全部任务（地址 ${listPath}）`}`;
      return { pass, observed: `“查看任务”落到 ${detailPath}，任务名显示=${detail.includes("定期更新投资跟踪表")}；“查看全部”落到 ${listPath}，地址里带 taskId=${hasTaskId}；列表${onlyThis ? "只剩这个任务的运行" : `仍然显示所有任务的运行（出现“每日市场重要信息”=${text.includes("每日市场重要信息")}、“盘中数据盯盘”=${text.includes("盘中数据盯盘")}、“持仓公司公告摘要”=${text.includes("持仓公司公告摘要")}），筛选按钮上也没有任何已选条件`} ` + filterNote };
    });

    await ctx.step(page, "点击输入文件打开预览", "打开运行详情 run-tracker-1，点输入文件“投资观察笔记.md”", "右侧打开文件预览面板，显示这个文件的内容，可以关闭回到运行详情", async () => {
      await ctx.open(page, "/automations/runs/run-tracker-1");
      await see("投资观察笔记.md");
      await page.getByRole("button", { name: /投资观察笔记\.md/ }).click();
      const opened = await until((text) => text.includes("Mock investment note"));
      return { pass: opened.includes("Mock investment note"), observed: `点击后${opened.includes("Mock investment note") ? "出现了文件内容（Mock investment note）" : "没有看到文件内容"}；页面末尾文字：${opened.slice(-200)}` };
    });

    await ctx.step(page, "在对话中继续", "打开运行详情 run-tracker-1，点“在对话中继续”", "跳到对应对话（/chat?conversationId=…），能看到这次运行的结果并继续对话", async () => {
      await ctx.open(page, "/automations/runs/run-tracker-1");
      await page.getByRole("button", { name: "在对话中继续" }).click();
      await page.waitForURL((current) => current.pathname === "/chat", { timeout: 15_000 });
      await page.waitForTimeout(3000);
      const text = await ctx.text(page);
      const landed = url().searchParams.get("conversationId") !== null;
      return { pass: false, observed: `验不了：需要真实运行时把这次运行接到一个对话里，模拟连接器只回一个对话编号。能确认的部分：跳到 ${path()}=${landed}；页面开头：${text.slice(0, 160)}` };
    });

    await ctx.dispose(context);
  },
};
export default scenario;
