/**
 * 匿名个人看板实验页（/pwa/[profile]）。预期来自 PersonalDashboard 与 PwaRegistration 的实际行为：
 * - 不用登录；页面自己写明是实验界面、样例数据、非实时行情；
 * - 六个模块：六个策略、策略流水、当前标的 · 因子拆分、今日战绩、运行日志、信号记录；
 * - 点策略卡（或流水里的策略圆点）会过滤「信号记录」；某个策略没有样例信号时给出说明；
 * - 「安装应用」在没有安装提示时弹出安装说明；「定制」里可以隐藏模块、切换信息密度，
 *   偏好只保存在当前浏览器，刷新后仍在，「恢复默认布局」一键还原。
 * 页面数据是写死的 profile（src/lib/personal-dashboard/mg.ts），不请求连接器。
 */
import type { Scenario } from "../harness.mts";

const scenario: Scenario = {
  area: "personal-dashboard",
  title: "匿名个人看板实验页",
  routes: ["/pwa/[profile]"],
  async run(ctx) {
    const context = await ctx.newContext();
    const page = await ctx.page(context);
    const report = (checks: Record<string, boolean>, extra = "") => ({
      pass: Object.values(checks).every(Boolean),
      observed: `${Object.entries(checks).map(([name, ok]) => `${name}=${ok ? "是" : "否"}`).join("，")}${extra ? `；${extra}` : ""}`,
    });
    const open = async () => {
      await page.goto(`${ctx.base}/pwa/mg`, { waitUntil: "load" });
      await page.getByRole("heading", { level: 1, name: "老法师 · 策略工作台" }).waitFor();
    };
    const signalNames = async () => (await page.locator("#signals h3").allInnerTexts()).join("、");
    const settings = () => page.getByRole("dialog", { name: "我的主页样式" });
    const openSettings = async () => {
      await page.getByRole("button", { name: "打开主页设置" }).click();
      await settings().waitFor();
    };
    const closeSettings = async () => {
      await settings().getByRole("button", { name: "关闭主页设置" }).click();
      await settings().waitFor({ state: "detached" });
    };
    const layout = async () => ({
      density: await page.locator("[data-density]").getAttribute("data-density"),
      logs: await page.locator("#logs").count(),
    });
    /** 舒适阅读是否选中只有面板里看得到：打开看一眼再关掉。 */
    const comfortableSelected = async () => {
      await openSettings();
      const pressed = await settings().getByRole("button", { name: "舒适阅读" }).getAttribute("aria-pressed");
      await closeSettings();
      return pressed === "true";
    };

    await ctx.step(page, "匿名打开", "没有登录，直接在地址栏打开 /pwa/mg", "看到「老法师 · 策略工作台」和六个模块；页面标明「实验界面」「样例数据 · 非实时行情」，并声明数字只用于验证布局和交互", async () => {
      await open();
      const body = await ctx.text(page);
      const sections = ["六个策略", "策略流水", "当前标的 · 因子拆分", "今日战绩", "运行日志", "信号记录"];
      const missing = [];
      for (const name of sections) if ((await page.getByRole("heading", { level: 2, name }).count()) !== 1) missing.push(name);
      return report({
        没被送去登录: new URL(page.url()).pathname === "/pwa/mg",
        六个模块: missing.length === 0,
        实验界面: body.includes("实验界面"),
        样例数据非实时: body.includes("样例数据 · 非实时行情"),
        声明: body.includes("所有状态与数字仅用于验证布局和交互，不对应真实账户或实时信号"),
        六张策略卡: (await page.locator("#strategies button[aria-label^='查看']").count()) === 6,
        页脚: body.includes("仅供界面实验，不构成投资建议") && body.includes("公开实验页 · 无账户数据 · 无真实扫描"),
      }, missing.length ? `缺模块：${missing.join("、")}` : "六个模块齐全");
    });

    await ctx.step(page, "按策略过滤信号", "默认选中的是「N字反转」；点策略卡「倍量过左峰」，点流水里的「均线粘合」圆点，再点策略卡「箱体突破」", "信号记录跟着变：先是 N字反转的 2 条（华电新能、皖能电力），点了倍量过左峰只剩圆通速递 1 条，点了均线粘合只剩恩华药业；被选中的策略卡高亮；箱体突破没有样例信号，给出说明而不是空白", async () => {
      const initial = await signalNames();
      await page.getByRole("button", { name: "查看倍量过左峰样例信号" }).click();
      await page.waitForFunction(() => document.querySelector("#signals h3")?.textContent === "圆通速递");
      const volume = await signalNames();
      const volumePressed = await page.getByRole("button", { name: "查看倍量过左峰样例信号" }).getAttribute("aria-pressed");
      const aside = (await page.locator("#signals").innerText()).replace(/\s+/g, " ");
      await page.getByRole("button", { name: "流水选择均线粘合" }).click();
      await page.waitForFunction(() => document.querySelector("#signals h3")?.textContent === "恩华药业");
      const convergence = await signalNames();
      await page.getByRole("button", { name: "查看箱体突破样例信号" }).click();
      await page.getByText("参考图中没有可辨认的「箱体突破」信号明细", { exact: false }).waitFor();
      const emptyPanel = (await page.locator("#signals").innerText()).replace(/\s+/g, " ");
      return report({
        默认是N字反转: initial === "华电新能、皖能电力",
        倍量过左峰只剩圆通速递: volume === "圆通速递",
        策略卡显示选中: volumePressed === "true",
        写明条数: aside.includes("1 条样例 · 全量 129"),
        流水圆点也能选: convergence === "恩华药业",
        没有样例时给出说明: emptyPanel.includes("参考图中没有可辨认的「箱体突破」信号明细") && emptyPanel.includes("0 条样例"),
        没有信号卡片: (await page.locator("#signals h3").count()) === 0,
        其余模块不受影响: (await page.locator("#strategies").count()) === 1 && (await page.locator("#pipeline").count()) === 1,
      }, `信号记录依次是：${initial} → ${volume} → ${convergence} → 箱体突破（空，给说明）`);
    });

    await ctx.step(page, "安装说明", "点右上角「安装应用」", "弹出「安装专属工作台」说明：浏览器出现安装提示时可直接确认，没有提示时 Chrome / Edge 走浏览器菜单、iPhone Safari 走「分享 → 添加到主屏幕」", async () => {
      await page.getByRole("button", { name: /安装应用|安装$/ }).first().click();
      const dialog = page.getByRole("dialog", { name: "安装专属工作台" });
      await dialog.waitFor();
      const content = (await dialog.innerText()).replace(/\s+/g, " ");
      const workerState = await page.locator("[data-service-worker]").getAttribute("data-service-worker");
      return report({ 弹出安装说明: true, 说明是模态的: (await dialog.getAttribute("aria-modal")) === "true", 讲了浏览器菜单怎么装: content.includes("Chrome / Edge") && content.includes("安装应用"), 讲了苹果手机怎么装: content.includes("添加到主屏幕"), 讲了离线能力: content.includes("离线能力") }, `离线能力按钮状态 ${workerState}；离线那句：${/离线能力[^。]*。/.exec(content)?.[0] ?? "未出现"}`);
    });

    await ctx.step(page, "关掉安装说明；清单和图标", "点弹层上的「关闭安装说明」；再按地址取 /pwa/mg/manifest.webmanifest 和两个图标", "弹层消失；清单指向 /pwa/mg、独立窗口显示、两个图标都能取到", async () => {
      const dialog = page.getByRole("dialog", { name: "安装专属工作台" });
      await dialog.getByRole("button", { name: "关闭安装说明" }).click();
      await dialog.waitFor({ state: "detached" });
      const manifestResponse = await page.request.get(`${ctx.base}/pwa/mg/manifest.webmanifest`);
      const manifest = (await manifestResponse.json()) as { start_url?: string; display?: string; icons?: Array<{ src?: string }> };
      const icons: string[] = [];
      let allIcons = true;
      for (const icon of manifest.icons ?? []) {
        const response = await page.request.get(`${ctx.base}${icon.src ?? ""}`);
        if (response.status() !== 200 || !(response.headers()["content-type"] ?? "").includes("image/png")) allIcons = false;
        icons.push(`${(icon.src ?? "").split("/").pop()} → ${response.status()}`);
      }
      return report({
        弹层消失: (await dialog.count()) === 0,
        清单能取到: manifestResponse.status() === 200,
        启动地址: manifest.start_url === "/pwa/mg",
        独立窗口: manifest.display === "standalone",
        两个图标: (manifest.icons ?? []).length === 2 && allIcons,
      }, `图标 ${icons.join("、")}`);
    });

    await ctx.step(page, "打开定制面板", "点「打开主页设置」", "面板写明偏好只保存在当前浏览器；六个模块都勾着；信息密度是紧凑监控；底部有「恢复默认布局」", async () => {
      await openSettings();
      const boxes = await settings().getByRole("checkbox").evaluateAll((nodes) => nodes.map((node) => ({ name: node.closest("label")?.textContent ?? "", checked: (node as HTMLInputElement).checked })));
      return report({ 写明只存本机: (await settings().innerText()).includes("偏好只保存在当前浏览器 · mg"), 六个模块: boxes.length === 6 && ["六个策略", "策略流水", "当前标的", "今日战绩", "运行日志", "信号记录"].every((name) => boxes.some((box) => box.name === name)), 默认都显示: boxes.every((box) => box.checked), 密度是紧凑: (await settings().getByRole("button", { name: "紧凑监控" }).getAttribute("aria-pressed")) === "true", 有恢复默认: (await settings().getByRole("button", { name: "恢复默认布局" }).count()) === 1 }, `模块：${boxes.map((box) => `${box.name}${box.checked ? "✓" : "✗"}`).join(" ")}`);
    });

    await ctx.step(page, "定制：隐藏模块和切换密度", "在打开的定制面板里取消勾选「运行日志」，点「舒适阅读」，点「关闭主页设置」", "运行日志模块从页面消失、其余模块都在；面板里「舒适阅读」是选中态；关闭后页面密度变为舒适阅读", async () => {
      // 面板承接上一步，已经打开。
      await settings().getByRole("checkbox", { name: "运行日志" }).uncheck();
      await settings().getByRole("button", { name: "舒适阅读" }).click();
      await page.waitForFunction(() => document.querySelector("[data-density]")?.getAttribute("data-density") === "comfortable");
      const pressed = await settings().getByRole("button", { name: "舒适阅读" }).getAttribute("aria-pressed");
      const compact = await settings().getByRole("button", { name: "紧凑监控" }).getAttribute("aria-pressed");
      await closeSettings();
      const state = await layout();
      const sections = await page.locator("main section").count();
      return report({ 运行日志消失: state.logs === 0, 其余模块都在: sections === 6, 舒适阅读选中: pressed === "true", 紧凑监控未选中: compact === "false", 密度是舒适阅读: state.density === "comfortable", 弹层已关: (await settings().count()) === 0 }, `面板里舒适阅读 ${pressed}、紧凑监控 ${compact}；页面密度 ${state.density}，模块 ${sections} 个（原 7 个）`);
    });

    await ctx.step(page, "定制刷新后还在", "按刷新", "运行日志仍是隐藏的，密度仍是舒适阅读", async () => {
      await page.reload({ waitUntil: "load" });
      await page.getByRole("heading", { level: 1, name: "老法师 · 策略工作台" }).waitFor();
      const state = await layout();
      const comfortable = await comfortableSelected();
      return report({ 运行日志仍隐藏: state.logs === 0, 密度仍是舒适阅读: state.density === "comfortable", 面板里仍是舒适阅读: comfortable }, `密度 ${state.density}，运行日志模块 ${state.logs} 个`);
    });

    await ctx.step(page, "恢复默认布局，按 Esc 收起", "打开「打开主页设置」，点「恢复默认布局」，不点关闭，直接按键盘 Esc", "面板里六个模块重新勾上、密度回到紧凑监控；Esc 能收起面板，页面上运行日志回来、密度是紧凑监控", async () => {
      await openSettings();
      await settings().getByRole("button", { name: "恢复默认布局" }).click();
      const restoredInside = (await settings().getByRole("checkbox", { name: "运行日志" }).isChecked()) && (await settings().getByRole("button", { name: "紧凑监控" }).getAttribute("aria-pressed")) === "true";
      await page.keyboard.press("Escape");
      await settings().waitFor({ state: "detached" });
      const state = await layout();
      return report({ 面板里已还原: restoredInside, Esc收起面板: (await settings().count()) === 0, 页面恢复滚动: await page.evaluate(() => document.body.style.overflow !== "hidden"), 运行日志回来: state.logs === 1, 密度回到紧凑: state.density === "compact" }, `密度 ${state.density}，运行日志模块 ${state.logs} 个`);
    });

    await ctx.step(page, "手机、平板和桌面宽度", "把窗口依次改成 390、768、1440 宽，最后停在手机宽度", "三种宽度都不出现横向滚动条；手机和平板宽度下底部有总览/策略/信号/定制导航，桌面宽度下没有；手机宽度下顶部的安装按钮只写「安装」", async () => {
      const widths = [390, 768, 1440];
      const results: string[] = [];
      const mobileNav = page.getByRole("navigation", { name: "移动导航" });
      let noOverflow = true;
      let desktopHasBottomNav = true;
      for (const width of widths) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        const size = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }));
        if (size.scroll > size.inner) noOverflow = false;
        if (width === 1440) desktopHasBottomNav = await mobileNav.isVisible();
        results.push(`${width}: 内容宽 ${size.scroll}`);
      }
      await page.setViewportSize({ width: 390, height: 844 });
      const mobile = {
        visible: await mobileNav.isVisible(),
        items: (await mobileNav.innerText()).replace(/\s+/g, ""),
        install: (await page.locator("[data-service-worker]").innerText()).trim() === "安装",
      };
      // 停在手机宽度，截图留下手机布局的样子。
      return report({ 没有横向滚动: noOverflow, 手机底部导航: mobile.visible, 导航四项: ["总览", "策略", "信号", "定制"].every((name) => mobile.items.includes(name)), 手机上安装按钮只写安装: mobile.install, 桌面宽度没有底部导航: !desktopHasBottomNav }, results.join("；") + `；手机导航文字「${mobile.items}」`);
    });

    await ctx.step(page, "另一个浏览器是默认布局", "新开一个全新的浏览器环境（没有任何本机偏好）打开 /pwa/mg", "六个模块都在、密度是紧凑监控：偏好不会跟着账号或页面走", async () => {
      const fresh = await ctx.newContext();
      const freshPage = await ctx.page(fresh);
      await freshPage.goto(`${ctx.base}/pwa/mg`, { waitUntil: "load" });
      await freshPage.getByRole("heading", { level: 2, name: "运行日志" }).waitFor();
      const state = { density: await freshPage.locator("[data-density]").getAttribute("data-density"), logs: await freshPage.locator("#logs").count() };
      await ctx.dispose(fresh);
      return report({ 运行日志在: state.logs === 1, 密度是紧凑: state.density === "compact" }, `密度 ${state.density}，运行日志模块 ${state.logs} 个`);
    });

    await ctx.step(page, "不存在的专属页", "把窗口恢复成桌面宽度，打开 /pwa/nobody", "显示 404，不是一个空白的工作台", async () => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const response = await page.goto(`${ctx.base}/pwa/nobody`, { waitUntil: "load" });
      const body = await ctx.text(page);
      const status = response?.status() ?? 0;
      await open();
      return report({ 返回404: status === 404, 没有渲染工作台: !body.includes("老法师 · 策略工作台") }, `状态 ${status}；页面文字：${body.slice(0, 60)}`);
    });

    await ctx.step(page, "断网后重开", "打开 /pwa/mg，等离线能力就绪后把浏览器设为断网，再刷新", "断网时仍能打开这份工作台", async () => {
      await open();
      const button = page.locator("[data-service-worker]");
      // 最多等 20 秒：registering → ready / unavailable。
      for (let i = 0; i < 20 && (await button.getAttribute("data-service-worker")) === "registering"; i++) await new Promise((resolve) => setTimeout(resolve, 1000));
      const workerState = await button.getAttribute("data-service-worker");
      if (workerState !== "ready") {
        return { pass: false, observed: `验不了：这个环境里 Service Worker 没有就绪（按钮状态 ${workerState}），离线能力无从验证。` };
      }
      await context.setOffline(true);
      try {
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.getByRole("heading", { level: 1, name: "老法师 · 策略工作台" }).waitFor({ timeout: 15_000 });
      } finally {
        await context.setOffline(false);
      }
      return report({ 断网后仍显示工作台: true }, `离线能力按钮状态 ${workerState}`);
    });

    await ctx.dispose(context);
  },
};
export default scenario;
