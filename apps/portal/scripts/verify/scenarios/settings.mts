/**
 * 设置。预期来自页面的实际行为：通知设置有三项（新建任务默认发结果、失败提醒、恢复提醒）和免打扰时段，
 * 改动即保存，刷新后保持；QQ 与微信绑定要走真实运行时，隔离实例里两块面板都显示“状态查询失败，可稍后重试”
 * 并给出重试按钮，不卡在加载中。
 *
 * 没有覆盖：真正扫码绑定 QQ / 微信、绑定后的状态展示（需要真实运行时与外部平台）。
 */
import type { Scenario } from "../harness.mts";

const scenario: Scenario = {
  area: "settings",
  title: "设置",
  routes: ["/settings"],
  async run(ctx) {
    const context = await ctx.newContext();
    const page = await ctx.page(context);
    const boxes = page.getByRole("checkbox");
    const start = page.getByLabel("免打扰开始时间");
    const end = page.getByLabel("免打扰结束时间");
    /** 改一项设置并等保存请求返回，返回保存是否成功。开关是受控输入，点下去要等保存返回才翻转，
   *  所以用 click 而不是 check / uncheck（它们会因为状态没有立刻变化而报错）。 */
    const saved = async (change: () => Promise<void>) => {
      const response = page.waitForResponse((res) => new URL(res.url()).pathname === "/api/preferences" && res.request().method() !== "GET");
      await change();
      return (await response).ok();
    };
    const state = async () => ({
      created: await boxes.nth(0).isChecked(),
      failed: await boxes.nth(1).isChecked(),
      recovered: await boxes.nth(2).isChecked(),
      quiet: `${await start.inputValue()}–${await end.inputValue()}`,
    });

    await ctx.login(page);
    await ctx.step(page, "打开设置页", "登录后打开 /settings", "看到通知设置、推送通道怎么选、QQ 绑定、微信绑定几个部分", async () => {
      await page.goto(`${ctx.base}/settings`, { waitUntil: "load" });
      await page.getByText("通知设置").first().waitFor();
      const text = await ctx.text(page);
      const parts = ["通知设置", "推送通道怎么选", "QQ 绑定", "微信绑定"].filter((part) => text.includes(part));
      return { pass: parts.length === 4, observed: `看到的板块：${parts.join("、") || "无"}` };
    });

    await ctx.step(page, "通知设置的出厂值", "看三个开关和免打扰时段", "新建任务默认发送结果通知：开；失败提醒：开；恢复提醒：关；免打扰 22:30–07:30", async () => {
      await ctx.waitLoaded(page, /加载中|正在读取/);
      const current = await state();
      const pass = current.created && current.failed && !current.recovered && current.quiet === "22:30–07:30";
      return { pass, observed: `默认发结果=${current.created}，失败提醒=${current.failed}，恢复提醒=${current.recovered}，免打扰 ${current.quiet}` };
    });

    await ctx.step(page, "打开“任务恢复后提醒我”", "点“任务恢复后提醒我”的开关", "开关变为选中，保存成功", async () => {
      const ok = await saved(() => boxes.nth(2).click());
      const current = await state();
      return { pass: ok && current.recovered, observed: `保存请求${ok ? "成功" : "失败"}；开关${current.recovered ? "已选中" : "未选中"}` };
    });

    await ctx.step(page, "刷新后改动还在", "按刷新", "“任务恢复后提醒我”仍是选中", async () => {
      await page.reload({ waitUntil: "load" });
      await page.getByText("通知设置").first().waitFor();
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const current = await state();
      return { pass: current.recovered, observed: `刷新后恢复提醒=${current.recovered}` };
    });

    await ctx.step(page, "关掉“任务失败时提醒我”", "点“任务失败时提醒我”的开关", "开关变为未选中，保存成功", async () => {
      const ok = await saved(() => boxes.nth(1).click());
      const current = await state();
      return { pass: ok && !current.failed, observed: `保存请求${ok ? "成功" : "失败"}；失败提醒=${current.failed}` };
    });

    await ctx.step(page, "改免打扰时段", "开始时间选 12:00，结束时间选 13:00", "两个下拉框显示所选时间，保存成功", async () => {
      const okStart = await saved(() => start.selectOption("12:00"));
      const okEnd = await saved(() => end.selectOption("13:00"));
      const current = await state();
      return { pass: okStart && okEnd && current.quiet === "12:00–13:00", observed: `两次保存${okStart && okEnd ? "成功" : "有失败"}；免打扰 ${current.quiet}` };
    });

    await ctx.step(page, "刷新后免打扰时段还在", "按刷新", "免打扰仍是 12:00–13:00", async () => {
      await page.reload({ waitUntil: "load" });
      await page.getByText("通知设置").first().waitFor();
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const current = await state();
      return { pass: current.quiet === "12:00–13:00", observed: `刷新后免打扰 ${current.quiet}` };
    });

    await ctx.step(page, "推送通道的说明", "看“推送通道怎么选”一段", "写明绑定了 QQ 就发 QQ、没绑定发微信，并说明微信 24 小时的限制", async () => {
      const text = await ctx.text(page);
      const pass = ["绑定了 QQ 就发 QQ，没绑定就发微信", "24 小时"].every((part) => text.includes(part));
      return { pass, observed: pass ? "两条说明都在" : `缺少：${["绑定了 QQ 就发 QQ，没绑定就发微信", "24 小时"].filter((p) => !text.includes(p)).join("、")}` };
    });

    await ctx.step(page, "QQ 绑定查不到状态时", "没有接真实运行时，看 QQ 绑定面板", "显示“状态查询失败，可稍后重试”和重试按钮，不一直转圈", async () => {
      const failed = await page.getByText("状态查询失败，可稍后重试").count();
      const retry = await page.getByRole("button", { name: "重试" }).count();
      const loading = await page.getByText(/加载中|正在查询/).count();
      return { pass: failed >= 2 && retry >= 2 && loading === 0, observed: `失败提示 ${failed} 处，重试按钮 ${retry} 个，加载中提示 ${loading} 处` };
    });

    await ctx.step(page, "点重试", "点 QQ 绑定面板的“重试”", "仍然给失败提示和重试按钮，页面不报脚本错误", async () => {
      await page.getByRole("button", { name: "重试" }).first().click();
      await new Promise((resolve) => setTimeout(resolve, 2500));
      const retry = await page.getByRole("button", { name: "重试" }).count();
      return { pass: retry >= 2, observed: `重试后重试按钮仍有 ${retry} 个，提示保持可重试` };
    });

    const anon = await ctx.newContext();
    const anonPage = await ctx.page(anon);
    await ctx.step(anonPage, "未登录时打开设置页", "新开一个没有登录状态的窗口，打开 /settings", "被送回登录页", async () => {
      await anonPage.goto(`${ctx.base}/settings`, { waitUntil: "load" });
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const landed = new URL(anonPage.url()).pathname;
      return { pass: landed === "/login", observed: `地址 ${landed}` };
    });
    await ctx.dispose(anon);
    await ctx.dispose(context);
  },
};
export default scenario;
