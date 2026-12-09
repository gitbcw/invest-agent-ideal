/**
 * 修改密码。预期来自页面的实际行为：三个框都没填时按钮不可点；两次新密码不一致在页面内提示；
 * 新密码规则是“至少 8 位、含字母、含数字、不与账号相同”（/api/auth/password），当前密码不对也由接口提示；
 * 改密成功后提示并进入 /chat，旧密码随即失效；管理员重置出的临时密码必须先改掉才能进其他页面。
 *
 * 场景会真的改掉测试账号的密码，所以结束时（包括中途出错）一定把它改回原密码，否则共用同一份隔离环境的其他场景会登不上。
 */
import type { Scenario } from "../harness.mts";

const ORIGINAL = "User@2026";
const CHANGED = "Fresh@2026x";

const scenario: Scenario = {
  area: "password",
  title: "修改密码",
  routes: ["/change-password"],
  async run(ctx) {
    const path = (page: import("playwright-core").Page) => new URL(page.url()).pathname;
    const text = (page: import("playwright-core").Page) => ctx.text(page);
    const current = (page: import("playwright-core").Page) => page.locator('input[autocomplete="current-password"]');
    const next = (page: import("playwright-core").Page) => page.locator('input[autocomplete="new-password"]').nth(0);
    const confirm = (page: import("playwright-core").Page) => page.locator('input[autocomplete="new-password"]').nth(1);
    const submit = (page: import("playwright-core").Page) => page.locator('button[type="submit"]');

    /** 走登录页登录（密码由调用方给）。 */
    const login = async (page: import("playwright-core").Page, username: string, password: string) => {
      await page.goto(`${ctx.base}/login`, { waitUntil: "load" });
      await page.locator('input[autocomplete="username"]').fill(username);
      await page.locator('input[autocomplete="current-password"]').fill(password);
      await submit(page).click();
      await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 15_000 }).catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 2500));
    };

    /** 只走 HTTP 接口把测试账号的密码改回原值；给收尾兜底用。 */
    const restore = async (lastKnown: string) => {
      const probe = await ctx.newContext();
      let ok = (await probe.request.post(`${ctx.base}/api/auth/login`, { data: { username: ctx.user.username, password: ORIGINAL } })).ok();
      if (!ok) {
        const loginOk = (await probe.request.post(`${ctx.base}/api/auth/login`, { data: { username: ctx.user.username, password: lastKnown } })).ok();
        if (loginOk) {
          await probe.request.post(`${ctx.base}/api/auth/password`, { data: { currentPassword: lastKnown, newPassword: ORIGINAL, confirmNewPassword: ORIGINAL } });
        }
        ok = (await probe.request.post(`${ctx.base}/api/auth/login`, { data: { username: ctx.user.username, password: ORIGINAL } })).ok();
      }
      await ctx.dispose(probe);
      return ok;
    };

    const context = await ctx.newContext();
    const page = await ctx.page(context);
    await ctx.login(page);
    let primaryPassword = ORIGINAL;
    let temporary = "";
    let adminContext: import("playwright-core").BrowserContext | null = null;
    try {
      await ctx.open(page, "/change-password");
      await ctx.step(page, "打开修改密码页", "登录后打开 /change-password", "看到当前密码、新密码、再次输入新密码三个框；都没填时“修改密码”按钮点不动", async () => {
        // 登录时输入过账号密码，Chrome 可能把当前密码自动填进来；这里如实记录，再清空看“都没填”的状态。
        const autofilled = (await current(page).inputValue()).length > 0;
        await current(page).fill("");
        const disabled = await submit(page).isDisabled();
        const count = await page.locator('input[type="password"]').count();
        return { pass: disabled && count === 3, observed: `密码框 ${count} 个；三个框都空时按钮不可点=${disabled}；浏览器自动填入了当前密码=${autofilled}；标题：${(await text(page)).includes("请输入当前密码并设置新密码") ? "请输入当前密码并设置新密码。" : (await text(page)).slice(0, 60)}` };
      });

      await ctx.step(page, "两次新密码不一致", "当前密码填对，两个新密码框填得不一样，点修改密码", "提示“两次输入的新密码不一致”，仍停在修改密码页", async () => {
        await current(page).fill(ORIGINAL);
        await next(page).fill("Abcdef12");
        await confirm(page).fill("Abcdef13");
        await submit(page).click();
        await page.getByText("两次输入的新密码不一致").waitFor({ timeout: 8000 });
        const t = await text(page);
        return { pass: path(page) === "/change-password" && t.includes("两次输入的新密码不一致"), observed: `地址 ${path(page)}；提示：${t.includes("两次输入的新密码不一致") ? "“两次输入的新密码不一致”" : "未出现"}` };
      });

      await ctx.step(page, "新密码不足 8 位", "两个新密码框都填 A1，点修改密码", "浏览器直接拦下，提示至少 8 位；页面不出现成功提示", async () => {
        await next(page).fill("A1");
        await confirm(page).fill("A1");
        const before = await submit(page).textContent();
        await submit(page).click();
        await new Promise((resolve) => setTimeout(resolve, 1200));
        // 浏览器自带的校验提示只在界面上出现，读输入框的校验状态作为旁证。
        const blocked = await next(page).evaluate((input: HTMLInputElement) => input.validationMessage);
        const t = await text(page);
        return { pass: blocked.length > 0 && path(page) === "/change-password" && !t.includes("密码修改成功"), observed: `浏览器校验提示“${blocked}”；地址 ${path(page)}；未出现成功提示=${!t.includes("密码修改成功")}；按钮文字未变=${(await submit(page).textContent()) === before}` };
      });

      await ctx.step(page, "新密码缺数字", "新密码填 16 个字母，两次一致，点修改密码", "提示“密码至少需要包含数字”", async () => {
        await next(page).fill("abcdefghabcdefgh");
        await confirm(page).fill("abcdefghabcdefgh");
        await submit(page).click();
        await page.getByText("密码至少需要包含数字").waitFor({ timeout: 8000 });
        return { pass: path(page) === "/change-password", observed: `提示“密码至少需要包含数字”；地址 ${path(page)}` };
      });

      await ctx.step(page, "新密码与当前密码相同", "当前、新密码都填现在的密码，点修改密码", "提示“新密码不能与当前密码相同”", async () => {
        await current(page).fill(ORIGINAL);
        await next(page).fill(ORIGINAL);
        await confirm(page).fill(ORIGINAL);
        await submit(page).click();
        await page.getByText("新密码不能与当前密码相同").waitFor({ timeout: 8000 });
        return { pass: path(page) === "/change-password", observed: "提示“新密码不能与当前密码相同”" };
      });

      await ctx.step(page, "当前密码填错", "当前密码填一个错的，新密码两次一致且合规，点修改密码", "提示“当前密码错误”", async () => {
        await current(page).fill("WrongPass@2026");
        await next(page).fill(CHANGED);
        await confirm(page).fill(CHANGED);
        await submit(page).click();
        await page.getByText("当前密码错误").waitFor({ timeout: 8000 });
        return { pass: path(page) === "/change-password", observed: "提示“当前密码错误”" };
      });

      await ctx.step(page, "改密成功", "当前密码填对，新密码两次一致，点修改密码", "提示“密码修改成功”，随后自动进入 /chat", async () => {
        await current(page).fill(ORIGINAL);
        await submit(page).click();
        await page.getByText("密码修改成功").waitFor({ timeout: 10_000 });
        primaryPassword = CHANGED;
        await page.waitForURL((url) => new URL(url).pathname === "/chat", { timeout: 15_000 });
        return { pass: path(page) === "/chat", observed: `看到“密码修改成功,正在进入聊天页...”；之后落到 ${path(page)}` };
      });

      await ctx.step(page, "旧密码失效、新密码可登录", "新开一个没有登录状态的窗口，先用旧密码登录，再用新密码登录", "旧密码提示“账号或密码错误”；新密码能进系统", async () => {
        const probe = await ctx.newContext();
        const probePage = await ctx.page(probe);
        await login(probePage, ctx.user.username, ORIGINAL);
        const oldRejected = new URL(probePage.url()).pathname === "/login" && (await text(probePage)).includes("账号或密码错误");
        await login(probePage, ctx.user.username, CHANGED);
        const accepted = new URL(probePage.url()).pathname !== "/login";
        await ctx.dispose(probe);
        return { pass: oldRejected && accepted, observed: `旧密码：${oldRejected ? "“账号或密码错误”" : "竟然登录成功"}；新密码：${accepted ? "登录成功" : "登录失败"}` };
      });

      // 管理员重置：拿到临时密码，验证“必须先改密”的流程。管理员走登录页登录。
      adminContext = await ctx.newContext();
      const adminPage = await ctx.page(adminContext);
      await login(adminPage, "admin", "Admin@2026");
      await ctx.step(adminPage, "管理员重置测试账号密码", "管理员登录后，调用重置密码接口重置 primary", "返回临时密码，且标记为必须改密", async () => {
        const response = await adminContext!.request.post(`${ctx.base}/api/admin/reset-password`, { data: { username: ctx.user.username } });
        const body = (await response.json()) as { ok?: boolean; data?: { temporaryPassword?: string; mustChangePassword?: boolean; notice?: string } };
        temporary = body.data?.temporaryPassword ?? "";
        if (temporary) primaryPassword = temporary;
        return { pass: response.ok() && !!temporary && body.data?.mustChangePassword === true, observed: `接口 ${response.status()}；拿到临时密码=${!!temporary}；必须改密=${body.data?.mustChangePassword}` };
      });

      const tempContext = await ctx.newContext();
      const tempPage = await ctx.page(tempContext);
      await ctx.step(tempPage, "用临时密码登录", "新窗口用临时密码登录", "登录后直接落到修改密码页，并说明“检测到当前是临时密码”", async () => {
        await login(tempPage, ctx.user.username, temporary || "NoTemp@2026");
        const t = await text(tempPage);
        return { pass: path(tempPage) === "/change-password" && t.includes("检测到当前是临时密码"), observed: `落到 ${path(tempPage)}；页面说明：${t.includes("检测到当前是临时密码") ? "“检测到当前是临时密码,请设置一个新密码后即可开始使用。”" : t.slice(0, 60)}` };
      });

      await ctx.step(tempPage, "临时密码进不了其他页面", "地址栏打开 /screen、/chat", "都被送回修改密码页，看不到业务页面", async () => {
        await tempPage.goto(`${ctx.base}/screen`, { waitUntil: "load" });
        await new Promise((resolve) => setTimeout(resolve, 1500));
        const landedScreen = path(tempPage);
        await tempPage.goto(`${ctx.base}/chat`, { waitUntil: "load" });
        await new Promise((resolve) => setTimeout(resolve, 1500));
        const landedChat = path(tempPage);
        return { pass: landedScreen === "/change-password" && landedChat === "/change-password", observed: `/screen → ${landedScreen}；/chat → ${landedChat}` };
      });

      await ctx.step(tempPage, "用临时密码改回新密码后放行", "在修改密码页：当前填临时密码，新密码填 " + ORIGINAL + "，点修改密码", "提示修改成功并进入 /chat；再打开 /screen 能正常看到选股页", async () => {
        await current(tempPage).fill(temporary || "NoTemp@2026");
        await next(tempPage).fill(ORIGINAL);
        await confirm(tempPage).fill(ORIGINAL);
        await submit(tempPage).click();
        await tempPage.getByText("密码修改成功").waitFor({ timeout: 10_000 });
        await tempPage.waitForURL((url) => new URL(url).pathname === "/chat", { timeout: 15_000 });
        primaryPassword = ORIGINAL;
        await ctx.open(tempPage, "/screen");
        const heading = (await tempPage.getByRole("heading", { level: 1 }).first().textContent())?.trim() ?? "";
        return { pass: path(tempPage) === "/screen" && heading === "选股", observed: `改密后落到 /chat；打开 /screen 后地址 ${path(tempPage)}，页面标题“${heading}”` };
      });
      await ctx.dispose(tempContext);

      await ctx.step(page, "测试账号能用原密码登录", "新开一个没有登录状态的窗口，用最初的原密码登录", "正常进入系统（这一串改密之后，账号没有被留在临时密码或别的密码上）", async () => {
        const probe = await ctx.newContext();
        const probePage = await ctx.page(probe);
        await login(probePage, ctx.user.username, ORIGINAL);
        const landed = path(probePage);
        const rejected = (await text(probePage)).includes("账号或密码错误");
        await ctx.dispose(probe);
        primaryPassword = ORIGINAL;
        return { pass: landed !== "/login" && !rejected, observed: `原密码登录后落到 ${landed}${rejected ? "，提示“账号或密码错误”" : ""}` };
      });
    } finally {
      // 兜底：无论中途出什么事，测试账号的密码都必须回到原值。
      const restored = await restore(primaryPassword);
      if (!restored) console.log("WARN password：测试账号密码没能改回原值，请手动检查");
      if (adminContext) await ctx.dispose(adminContext);
      await ctx.dispose(context);
    }
  },
};
export default scenario;
