/**
 * 登录。预期来自页面的实际行为：空输入时按钮不可点；失败统一提示“账号或密码错误”（不暴露账号是否存在）；
 * 登录后靠会话 Cookie 维持，未登录访问受保护页面会被送回登录页。
 */
import type { Scenario } from "../harness.mts";

const scenario: Scenario = {
  area: "login",
  title: "登录",
  routes: ["/login"],
  async run(ctx) {
    const context = await ctx.newContext();
    const page = await ctx.page(context);
    const submit = () => page.locator('button[type="submit"]').first();
    const attempt = async (username: string, password: string) => {
      await page.goto(`${ctx.base}/login`, { waitUntil: "load" });
      await page.locator("input").nth(0).fill(username);
      await page.locator('input[type="password"]').first().fill(password);
      await submit().click();
      await new Promise((resolve) => setTimeout(resolve, 1500));
    };
    const path = () => new URL(page.url()).pathname;

    await page.goto(`${ctx.base}/login`, { waitUntil: "load" });
    await ctx.step(page, "打开登录页", "浏览器打开 /login", "看到账号、密码输入框和登录按钮", async () => ({
      pass: (await page.locator('input[type="password"]').count()) === 1 && (await submit().count()) === 1,
      observed: `密码框 ${await page.locator('input[type="password"]').count()} 个，登录按钮 ${await submit().count()} 个；页面文字：${(await ctx.text(page)).slice(0, 70)}`,
    }));

    await ctx.step(page, "输入不完整", "都不填、只填账号、只填密码，分别看登录按钮", "三种情况下登录按钮都是灰的、点不动", async () => {
      const empty = await submit().isDisabled();
      await page.locator("input").nth(0).fill(ctx.user.username);
      const onlyUser = await submit().isDisabled();
      await page.locator("input").nth(0).fill("");
      await page.locator('input[type="password"]').first().fill("x");
      const onlyPassword = await submit().isDisabled();
      await page.locator('input[type="password"]').first().fill("");
      return { pass: empty && onlyUser && onlyPassword, observed: `不可点：都没填=${empty}，只填账号=${onlyUser}，只填密码=${onlyPassword}` };
    });

    await ctx.step(page, "密码错误", "账号填测试账号，密码填错的，点登录", "提示“账号或密码错误”，仍停在登录页", async () => {
      await attempt(ctx.user.username, "WrongPass@2026");
      const text = await ctx.text(page);
      return { pass: path() === "/login" && text.includes("账号或密码错误"), observed: `地址 ${path()}；提示：${text.includes("账号或密码错误") ? "“账号或密码错误”" : "未出现"}` };
    });

    await ctx.step(page, "账号不存在", "账号填一个不存在的名字，密码随便填，点登录", "提示与上一步完全相同，看不出账号是否存在", async () => {
      await attempt("no-such-user-zz", "Whatever@2026");
      const text = await ctx.text(page);
      return { pass: path() === "/login" && text.includes("账号或密码错误"), observed: `提示：${text.includes("账号或密码错误") ? "“账号或密码错误”（与上一步一致）" : "未出现"}；地址 ${path()}` };
    });

    await ctx.step(page, "账号密码正确", "账号填测试账号，密码填正确的，点登录", "离开登录页进入系统，页面显示当前登录的账号", async () => {
      await attempt(ctx.user.username, ctx.user.password);
      const cookies = (await context.cookies()).map((cookie) => cookie.name).filter((name) => name.includes("session"));
      const text = await ctx.text(page);
      return { pass: path() !== "/login" && cookies.length > 0 && text.includes(ctx.user.username), observed: `落到 ${path()}；会话 Cookie ${cookies.length} 个；页面开头：${text.slice(0, 50)}` };
    });

    await ctx.step(page, "登录后刷新", "按刷新", "仍是登录状态，没有被送回登录页", async () => {
      await page.reload({ waitUntil: "load" });
      await new Promise((resolve) => setTimeout(resolve, 2000));
      return { pass: path() !== "/login", observed: `刷新后地址 ${path()}` };
    });

    const anon = await ctx.newContext();
    const anonPage = await ctx.page(anon);
    await ctx.step(anonPage, "未登录时打开受保护页面", "新开一个没有登录状态的窗口，打开 /chat", "被送回登录页", async () => {
      await anonPage.goto(`${ctx.base}/chat`, { waitUntil: "load" });
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const landed = new URL(anonPage.url()).pathname;
      return { pass: landed === "/login", observed: `地址 ${landed}` };
    });
    await ctx.dispose(anon);
    await ctx.dispose(context);
  },
};
export default scenario;
