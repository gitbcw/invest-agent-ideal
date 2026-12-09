/**
 * 初始化向导。预期来自页面的实际行为：四步、每步可跳过，默认选“先不选，之后再说”，四项推送默认全勾；
 * 步与步之间用“上一步 / 下一步”，已填内容保留；点“完成”才提交。
 * 提交（POST /api/onboarding → 运行时 wizard/complete）、初始化状态（/api/onboarding/status）和微信绑定
 * （/api/wechat/binding）都是 Portal 直连真实运行时的接口，模拟连接器覆盖不到：这几步只能验证“运行时不可达时
 * 页面怎么表现”，完成后的落地效果验不了。
 */
import type { Scenario } from "../harness.mts";
import { sleep } from "../harness.mts";

const scenario: Scenario = {
  area: "onboarding",
  title: "初始化向导",
  routes: ["/onboarding"],
  async run(ctx) {
    const path = (page: import("playwright-core").Page) => new URL(page.url()).pathname;
    const button = (page: import("playwright-core").Page, name: string) => ["下一步", "上一步", "完成", "重试"].includes(name)
      ? page.getByRole("button", { name, exact: true })
      : page.getByRole("button", { name: new RegExp(`^${name}`) });
    /** 向导里的选项卡片没有 aria 状态，选中与否只体现在边框和底色上。 */
    const selected = (locator: import("playwright-core").Locator) => locator.evaluate((element) => element.className.includes("bg-[#f4f9f5]"));

    const context = await ctx.newContext();
    const page = await ctx.page(context);
    try {
      await page.goto(`${ctx.base}/login`, { waitUntil: "load" });
      await page.locator("input").nth(0).fill(ctx.user.username);
      await page.locator('input[type="password"]').first().fill(ctx.user.password);
      await page.locator('button[type="submit"]').first().click();
      await page.waitForURL((url) => !url.pathname.startsWith("/login"));
      await sleep(2500);
      await ctx.step(page, "登录后是否自动进入向导", "在登录页用测试账号登录（不带 next 参数）", "取决于运行时的初始化状态：未初始化应自动进入 /onboarding，已初始化进 /chat。验不了：/api/onboarding/status 直连真实运行时", async () => ({
        pass: false,
        observed: `验不了：/api/onboarding/status 需要真实运行时，隔离实例里该接口不可达，登录落到 ${path(page)}；“是否自动进入向导”这条分支没有被走到`,
      }));

      await ctx.open(page, "/onboarding");
      await ctx.step(page, "打开向导第 1 步", "地址栏打开 /onboarding", "标题“初始化你的投资助手”，看到第 1 步的三个风格卡片和“先不选，之后再说”，默认选中的是“先不选”", async () => {
        const text = await ctx.text(page);
        const cards = ["趋势跟踪", "价值回归", "均衡"].filter((name) => text.includes(name));
        const skipSelected = await selected(button(page, "先不选，之后再说"));
        return { pass: path(page) === "/onboarding" && cards.length === 3 && text.includes("第 1 步 · 你的投资风格") && skipSelected, observed: `地址 ${path(page)}；风格卡片 ${cards.length} 个；默认选中“先不选”=${skipSelected}` };
      });

      await ctx.step(page, "选风格、写自己的打法", "点“趋势跟踪”，再展开“更想自己说？”输入一句话", "“趋势跟踪”变为选中、“先不选”取消选中；输入框里是自己写的那句话", async () => {
        await button(page, "趋势跟踪").click();
        await page.getByText("更想自己说？写下你的打法（可选）").click();
        const input = page.getByPlaceholder(/例如：我只买消费和医药龙头/);
        await input.fill("只做沪深 300 成分股，回撤 15% 分批加仓");
        const trendSelected = await selected(button(page, "趋势跟踪"));
        const skipSelected = await selected(button(page, "先不选，之后再说"));
        const value = await input.inputValue();
        return { pass: trendSelected && !skipSelected && value.includes("沪深 300"), observed: `“趋势跟踪”选中=${trendSelected}；“先不选”选中=${skipSelected}；输入框内容：${value}` };
      });

      await ctx.step(page, "第 2 步填持仓，来回切换不丢内容", "下一步，在持仓框粘贴两行；点“上一步”再点“下一步”", "第 2 步显示持仓框；回到第 1 步时风格和自己写的那句话都还在；再到第 2 步持仓文字还在", async () => {
        await button(page, "下一步").click();
        await page.getByRole("heading", { name: "第 2 步 · 现在持有或关注的（可跳过）" }).waitFor({ timeout: 8000 });
        const holding = page.getByPlaceholder(/贵州茅台 600519/);
        await holding.fill("贵州茅台 600519\n宁德时代 300750");
        await button(page, "上一步").click();
        await page.getByRole("heading", { name: "第 1 步 · 你的投资风格" }).waitFor({ timeout: 8000 });
        const keptStyle = await selected(button(page, "趋势跟踪"));
        const keptText = (await page.getByPlaceholder(/例如：我只买消费和医药龙头/).inputValue()).includes("沪深 300");
        await button(page, "下一步").click();
        await page.getByRole("heading", { name: "第 2 步 · 现在持有或关注的（可跳过）" }).waitFor({ timeout: 8000 });
        const keptHolding = (await holding.inputValue()).includes("300750");
        return { pass: keptStyle && keptText && keptHolding, observed: `回到第 1 步：风格选中=${keptStyle}，自己写的话还在=${keptText}；再到第 2 步：持仓文字还在=${keptHolding}` };
      });

      await ctx.step(page, "第 3 步推送默认全勾，可以取消和改时间", "下一步到第 3 步；取消勾选“盘后复盘推送”，把它的下拉从 19:00 改成 18:30", "四项推送默认都勾选；操作后“盘后复盘推送”变为未勾选，下拉显示 18:30，其余三项仍勾选", async () => {
        await button(page, "下一步").click();
        await page.getByRole("heading", { name: "第 3 步 · 推送与提醒" }).waitFor({ timeout: 8000 });
        const boxes = page.getByRole("checkbox");
        const total = await boxes.count();
        const before = (await boxes.evaluateAll((nodes) => nodes.map((node) => (node as HTMLInputElement).checked))).filter(Boolean).length;
        const daily = page.getByRole("checkbox", { name: /盘后复盘推送/ });
        await daily.uncheck();
        await page.getByRole("combobox", { name: "盘后复盘推送时间" }).selectOption("18:30");
        const after = (await boxes.evaluateAll((nodes) => nodes.map((node) => (node as HTMLInputElement).checked))).filter(Boolean).length;
        const time = await page.getByRole("combobox", { name: "盘后复盘推送时间" }).inputValue();
        return { pass: total === 4 && before === 4 && after === 3 && !(await daily.isChecked()) && time === "18:30", observed: `勾选框 ${total} 个，默认勾选 ${before} 个；取消后勾选 ${after} 个；“盘后复盘推送”已勾选=${await daily.isChecked()}；时间显示 ${time}` };
      });

      await ctx.step(page, "第 4 步微信绑定：运行时不可达时给出原因", "下一步到第 4 步", "微信绑定面板不卡在“加载中”，显示“状态查询失败，可稍后重试”和“重试”按钮（验不了：绑定本身需要真实运行时）", async () => {
        await button(page, "下一步").click();
        await page.getByRole("heading", { name: "第 4 步 · 绑定微信（可选）" }).waitFor({ timeout: 8000 });
        await page.getByText("状态查询失败，可稍后重试").waitFor({ timeout: 20_000 });
        const loaded = await ctx.waitLoaded(page, "加载中…", 10_000);
        await button(page, "重试").click();
        await page.getByText("状态查询失败，可稍后重试").waitFor({ timeout: 20_000 });
        const text = await ctx.text(page);
        return { pass: loaded && text.includes("状态查询失败，可稍后重试") && (await button(page, "完成").isEnabled()), observed: `“加载中…”已消失=${loaded}；看到“状态查询失败，可稍后重试”；点“重试”后仍是失败提示；绑定成功/二维码验不了：/api/wechat/binding 需要真实运行时` };
      });

      await ctx.step(page, "点完成：提交失败时不卡死", "第 4 步点“完成”", "运行时不可达时给出错误提示，按钮恢复可点，用户可以重试；不会一直停在“正在配置…”", async () => {
        await button(page, "完成").click();
        await page.locator("p.text-red-700").first().waitFor({ timeout: 30_000 });
        const message = (await page.locator("p.text-red-700").first().textContent())?.trim() ?? "";
        await sleep(1000);
        const label = (await button(page, "完成").count()) ? "完成" : ((await page.locator("button").filter({ hasText: /正在配置/ }).count()) ? "正在配置…" : "");
        return { pass: path(page) === "/onboarding" && label === "完成", observed: `地址 ${path(page)}；错误提示原文：“${message}”；按钮文字“${label}”` };
      });

      await ctx.step(page, "完成后落地", "点“完成”并提交成功", "进入 /chat，之后不再提示初始化。验不了：POST /api/onboarding 转发到真实运行时的 wizard/complete", async () => ({
        pass: false,
        observed: "验不了：POST /api/onboarding 需要真实运行时，隔离实例里提交必然失败；风格、持仓、推送时间是否按所填保存也验不了",
      }));

      await ctx.step(page, "刷新后从头开始", "回到第 1 步后按刷新", "向导没有存草稿：刷新后回到第 1 步，默认仍是“先不选”，之前填的内容不在了", async () => {
        await button(page, "上一步").click();
        await button(page, "上一步").click();
        await button(page, "上一步").click();
        await page.getByRole("heading", { name: "第 1 步 · 你的投资风格" }).waitFor({ timeout: 8000 });
        await page.reload({ waitUntil: "load" });
        await page.getByRole("heading", { name: "第 1 步 · 你的投资风格" }).waitFor({ timeout: 15_000 });
        const skipSelected = await selected(button(page, "先不选，之后再说"));
        const trendSelected = await selected(button(page, "趋势跟踪"));
        await page.getByText("更想自己说？写下你的打法（可选）").click();
        const custom = await page.getByPlaceholder(/例如：我只买消费和医药龙头/).inputValue();
        return { pass: skipSelected && !trendSelected && custom === "", observed: `刷新后在第 1 步，默认“先不选”=${skipSelected}，“趋势跟踪”选中=${trendSelected}；展开后自己写的打法长度 ${custom.length}` };
      });

      await ctx.step(page, "跳过全部直接走到最后一步", "第 1 步什么都不选，一路点“下一步”", "不需要任何必填项就能到第 4 步", async () => {
        for (const heading of ["第 2 步 · 现在持有或关注的（可跳过）", "第 3 步 · 推送与提醒", "第 4 步 · 绑定微信（可选）"]) {
          await button(page, "下一步").click();
          await page.getByRole("heading", { name: heading }).waitFor({ timeout: 8000 });
        }
        return { pass: await button(page, "完成").isVisible(), observed: "一路点“下一步”到了第 4 步，看到“完成”按钮" };
      });
      await ctx.dispose(context);

      const anon = await ctx.newContext();
      const anonPage = await ctx.page(anon);
      await ctx.step(anonPage, "未登录时打开向导", "新开一个没有登录状态的窗口，地址栏打开 /onboarding", "与修改密码页等一样被送回登录页", async () => {
        await anonPage.goto(`${ctx.base}/onboarding`, { waitUntil: "load" });
        await sleep(2500);
        const text = await ctx.text(anonPage);
        return { pass: path(anonPage) === "/login", observed: `地址 ${anonPage.url().replace(ctx.base, "")}；页面文字：${text.slice(0, 60)}` };
      });
      await ctx.dispose(anon);
    } finally {
      await context.close().catch(() => undefined);
    }
  },
};
export default scenario;
