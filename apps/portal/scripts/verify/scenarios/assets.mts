/**
 * 我的文件。预期来自 AssetLibraryShell 的实际行为：来源筛选带计数，空目录给出“还没有文件”的引导；新建/重命名/删除文件夹走站内对话框；
 * 上传前先拦截超大文件；拖动文件进文件夹、用“移动”对话框挪回根目录；非空文件夹拒绝删除并说明原因；
 * 点文件打开统一预览面板。删除文件依赖的 asset.delete 模拟连接器没有实现，那一步只能如实记为验不了。
 */
import type { Scenario } from "../harness.mts";

const scenario: Scenario = {
  area: "assets",
  title: "我的文件",
  routes: ["/assets"],
  async run(ctx) {
    const context = await ctx.newContext();
    const page = await ctx.page(context);
    page.on("dialog", (dialog) => void dialog.accept());
    const folderName = `行业跟踪-${Date.now().toString(36)}`;
    const renamed = `${folderName}-已改名`;
    const pathNav = () => page.getByRole("navigation", { name: "文件夹路径" });
    const errorBar = () => page.getByRole("button", { name: "关闭错误" }).locator("..");
    const noticeBar = () => page.getByRole("button", { name: "关闭提示" }).locator("../..");
    const filter = (label: string) => page.getByLabel("文件来源筛选").getByRole("button", { name: new RegExp(`^${label}`) });
    const folderRow = (name: string) => page.locator("[data-folder-id]").filter({ hasText: name });
    const waitList = () => ctx.waitLoaded(page, "正在加载文件...");

    await ctx.login(page);
    await ctx.open(page, "/assets");
    await page.getByRole("heading", { name: "我的文件" }).waitFor();

    await ctx.step(page, "打开我的文件", "登录后打开 /assets", "列表里有“投资观察笔记”和报告“每日复盘”；来源计数“我的上传 0 / 自动化产物 0 / 报告 1”；底部显示存储空间", async () => {
      await waitList();
      const body = await ctx.text(page);
      const pass = ["投资观察笔记", "每日复盘", "我的上传 0", "自动化产物 0", "报告 1", "存储空间"].every((part) => body.includes(part));
      return { pass, observed: `页面文字：${body.slice(body.indexOf("来源"), body.indexOf("来源") + 150)}；存储空间：${body.slice(body.lastIndexOf("存储空间"))}` };
    });

    await ctx.step(page, "没有内容的来源", "点来源筛选“我的上传”", "列表为空，显示““我的文件”中还没有文件”，并给出“上传文件”“新建文件夹”两个按钮", async () => {
      await filter("我的上传").click();
      await page.getByText("中还没有文件").waitFor();
      const body = await ctx.text(page);
      const empty = body.includes("“我的文件”中还没有文件") && !body.includes("投资观察笔记");
      const buttons = await page.getByRole("button", { name: "上传文件", exact: true }).count();
      await filter("全部").click();
      await page.getByRole("button", { name: "打开文件 投资观察笔记" }).waitFor();
      const pass = empty && buttons === 2;
      return { pass, observed: `空状态提示““我的文件”中还没有文件”：${empty}；文件行已隐藏：${!body.includes("投资观察笔记")}；“上传文件”按钮 ${buttons} 个（页头 1 个 + 空状态 1 个）` };
    });

    await ctx.step(page, "新建文件夹", "点“新建文件夹”，输入名称，点“创建”", "对话框关闭；绿色提示“文件夹“…”已创建”；列表第一行是这个文件夹", async () => {
      await page.getByRole("button", { name: "新建文件夹", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "新建文件夹", exact: true });
      await dialog.getByRole("textbox", { name: "文件夹名称" }).fill(folderName);
      await dialog.getByRole("button", { name: "创建", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
      await page.getByRole("button", { name: `进入文件夹 ${folderName}` }).waitFor();
      const notice = (await noticeBar().innerText()).trim();
      const firstRow = await page.locator("[data-folder-id], [data-asset-id]").first().innerText();
      const pass = notice.includes(`文件夹“${folderName}”已创建`) && firstRow.includes(folderName);
      return { pass, observed: `提示：${notice}；列表第一行：${firstRow.split("\n")[0]}` };
    });

    await ctx.step(page, "重命名文件夹", "点文件夹右侧的“更多操作”，选“重命名”，改成新名字后点“保存”", "对话框关闭；提示“文件夹已重命名为“…””；列表里显示新名字", async () => {
      await folderRow(folderName).getByRole("button", { name: `文件夹更多操作：${folderName}` }).click();
      await page.getByRole("button", { name: "重命名", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "重命名文件夹", exact: true });
      await dialog.getByRole("textbox", { name: "文件夹名称" }).fill(renamed);
      await dialog.getByRole("button", { name: "保存", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
      await page.getByRole("button", { name: `进入文件夹 ${renamed}` }).waitFor();
      const notice = (await noticeBar().innerText()).trim();
      const pass = notice.includes(`文件夹已重命名为“${renamed}”`) && (await page.getByRole("button", { name: `进入文件夹 ${folderName}`, exact: true }).count()) === 0;
      return { pass, observed: `${notice}；列表里显示：${renamed}` };
    });

    await ctx.step(page, "上传文件", "点“上传文件”，选一个本地 Markdown 文件并填上名称，点“上传文件”", "对话框关闭；列表出现“验收笔记”，来源计数“我的上传 1”", async () => {
      await page.getByRole("button", { name: "上传文件", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByPlaceholder("例如：行业跟踪表").fill("验收笔记");
      await dialog.locator('input[type="file"]').setInputFiles({ name: "acceptance-note.md", mimeType: "text/markdown", buffer: Buffer.from("# 验收笔记\n\n界面验证上传的文件。\n") });
      await dialog.getByRole("button", { name: "上传文件", exact: true }).click();
      // 要么对话框关掉（成功），要么出现红色提示条（失败）。
      await Promise.race([
        dialog.waitFor({ state: "detached", timeout: 15_000 }),
        page.getByRole("button", { name: "关闭错误" }).waitFor({ timeout: 15_000 }),
      ]).catch(() => undefined);
      const failed = (await page.getByRole("button", { name: "关闭错误" }).count()) > 0;
      const message = failed ? (await errorBar().innerText()).trim() : "";
      // 上传成功后页面会重新拉一次列表：等这一行出现再数，不以“对话框关了”为准。
      if (!failed) await page.locator("[data-asset-id]").filter({ hasText: "验收笔记" }).first().waitFor({ timeout: 15_000 }).catch(() => undefined);
      const uploaded = (await page.locator("[data-asset-id]").filter({ hasText: "验收笔记" }).count()) > 0;
      if (failed) {
        await dialog.getByRole("button", { name: "关闭上传" }).click().catch(() => undefined);
        await page.getByRole("button", { name: "关闭错误" }).click().catch(() => undefined);
      }
      return {
        pass: uploaded,
        observed: failed
          ? `产品缺陷：上传任何文件都失败，页面红色提示条只写：${message}；对话框停在原地；文件没有进列表`
          : `列表里出现“验收笔记”：${uploaded}`,
      };
    });

    await ctx.step(page, "上传的文件刷新后还在", "按刷新", "“验收笔记”仍在列表里，来源计数“我的上传”仍是 1", async () => {
      await page.reload({ waitUntil: "load" });
      await page.locator("[data-asset-id]").filter({ hasText: "验收笔记" }).first().waitFor({ timeout: 15_000 }).catch(() => undefined);
      const listed = (await page.locator("[data-asset-id]").filter({ hasText: "验收笔记" }).count()) > 0;
      const counter = /我的上传\s*1/.test(await ctx.text(page));
      return { pass: listed && counter, observed: `“验收笔记”在列表里=${listed}；“我的上传”计数为 1=${counter}` };
    });

    await ctx.step(page, "上传超限被拦截", "再点“上传文件”，选一个超过 10MB 的文件，点“上传文件”", "提交前就被拦下，页面提示“单个文件不能超过 10MB”，列表不变", async () => {
      await page.getByRole("button", { name: "上传文件", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await dialog.locator('input[type="file"]').setInputFiles({ name: "too-large.md", mimeType: "text/markdown", buffer: Buffer.alloc(10 * 1024 * 1024 + 1, 65) });
      await dialog.getByRole("button", { name: "上传文件", exact: true }).click();
      await page.getByText("单个文件不能超过 10MB").first().waitFor();
      const message = (await errorBar().innerText()).trim();
      // 被拦下后对话框还开着，按用户习惯关掉它。
      await dialog.getByRole("button", { name: "关闭上传" }).click().catch(() => undefined);
      const pass = message.includes("单个文件不能超过 10MB") && (await page.locator("[data-asset-id]").filter({ hasText: "too-large" }).count()) === 0;
      return { pass, observed: `提示：${message}；列表里没有 too-large：${(await page.locator("[data-asset-id]").filter({ hasText: "too-large" }).count()) === 0}` };
    });

    await ctx.step(page, "拖动文件进文件夹", "把“投资观察笔记”这一行拖到文件夹上", "提示“已将“投资观察笔记”移动到“…””；根目录里不再有这个文件", async () => {
      await page.locator('[data-asset-id="mock_asset_note"]').dragTo(folderRow(renamed));
      await page.getByText(`已将“投资观察笔记”移动到“${renamed}”`, { exact: true }).waitFor();
      const left = await page.locator('[data-asset-id="mock_asset_note"]').count();
      return { pass: left === 0, observed: `已将“投资观察笔记”移动到“${renamed}”；根目录里该文件行 ${left} 个` };
    });

    await ctx.step(page, "非空文件夹不能删除", "点文件夹的“更多操作”，选“删除”，在确认框里点“删除文件夹”", "不删除；页面提示“文件夹“…”不是空的，请先移出其中的文件或子文件夹。”，文件夹仍在", async () => {
      await folderRow(renamed).getByRole("button", { name: `文件夹更多操作：${renamed}` }).click();
      await page.getByRole("button", { name: "删除", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "删除文件夹", exact: true });
      await dialog.getByRole("button", { name: "删除文件夹", exact: true }).click();
      await page.getByText(`文件夹“${renamed}”不是空的，请先移出其中的文件或子文件夹。`, { exact: true }).waitFor();
      const pass: boolean = (await folderRow(renamed).count()) === 1;
      const dialogStays = (await dialog.count()) === 1;
      await dialog.getByRole("button", { name: "取消", exact: true }).click();
      await page.getByRole("button", { name: "关闭错误" }).click().catch(() => undefined);
      return { pass, observed: `出错后确认框仍开着：${dialogStays}；错误提示：文件夹“${renamed}”不是空的，请先移出其中的文件或子文件夹。；文件夹仍在：${pass}` };
    });

    await ctx.step(page, "进入文件夹并移回根目录", "点文件夹名进入，再点“投资观察笔记”的“更多操作”，选“移动”，选“根目录”，点“移动到此处”", "进入后路径变成“我的文件 › 文件夹名”，里面显示“投资观察笔记”；移动后提示“已将“投资观察笔记”移动到“我的文件””，文件夹里空了，显示““文件夹名”中还没有文件”", async () => {
      await page.getByRole("button", { name: `进入文件夹 ${renamed}` }).click();
      await page.getByRole("button", { name: "打开文件 投资观察笔记" }).waitFor();
      const crumbs = (await pathNav().innerText()).replace(/\s+/g, " ");
      const canNest = await page.getByRole("button", { name: "新建文件夹", exact: true }).isEnabled();
      await page.getByRole("button", { name: "更多操作：投资观察笔记" }).click();
      await page.getByRole("button", { name: "移动", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "移动文件", exact: true });
      await dialog.getByLabel("根目录", { exact: true }).check();
      await dialog.getByRole("button", { name: "移动到此处", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
      await page.getByText(`“${renamed}”中还没有文件`, { exact: true }).waitFor();
      const notice = (await noticeBar().innerText()).trim();
      const pass = crumbs.includes(renamed) && canNest && notice.includes("已将“投资观察笔记”移动到“我的文件”");
      return { pass, observed: `进入后路径：${crumbs}（第二层仍可新建文件夹：${canNest}）；移动后：${notice.slice(0, 30)}…；文件夹内显示“${renamed}”中还没有文件` };
    });

    await ctx.step(page, "预览文件", "回到根目录，点“投资观察笔记”", "弹出统一预览面板，显示文件正文（Mock investment note）；点关闭后回到列表", async () => {
      await pathNav().getByRole("button", { name: "我的文件", exact: true }).click();
      await page.getByRole("button", { name: "打开文件 投资观察笔记" }).click();
      const panel = page.locator('[data-file-panel-mode="asset-preview"]');
      await panel.waitFor();
      await panel.getByText("Mock investment note").first().waitFor();
      const opened = (await panel.innerText()).includes("Mock investment note");
      await page.getByRole("button", { name: "关闭制品预览" }).click();
      await panel.waitFor({ state: "detached" });
      const pass = opened && (await panel.count()) === 0;
      return { pass, observed: `面板正文含“Mock investment note”：${opened}；关闭后面板已消失：${(await panel.count()) === 0}` };
    });

    await ctx.step(page, "刷新后文件夹和文件位置仍在", "按刷新", "文件夹还在；回到根目录后“投资观察笔记”仍在根目录", async () => {
      await page.reload({ waitUntil: "load" });
      await page.getByRole("button", { name: `进入文件夹 ${renamed}` }).waitFor({ timeout: 15_000 });
      const atRoot = (await page.getByRole("button", { name: "打开文件 投资观察笔记" }).count()) === 1;
      const pass: boolean = atRoot && (await folderRow(renamed).count()) === 1;
      return { pass, observed: `刷新后文件夹行 ${(await folderRow(renamed).count())} 个；根目录里“投资观察笔记”：${atRoot}` };
    });

    await ctx.step(page, "删除空文件夹", "删掉这个已经空了的文件夹", "提示“文件夹“…”已删除”；列表里不再有这个文件夹", async () => {
      await folderRow(renamed).getByRole("button", { name: `文件夹更多操作：${renamed}` }).click();
      await page.getByRole("button", { name: "删除", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "删除文件夹", exact: true });
      await dialog.getByRole("button", { name: "删除文件夹", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
      await page.getByText(`文件夹“${renamed}”已删除`, { exact: true }).waitFor();
      return { pass: (await folderRow(renamed).count()) === 0, observed: `提示“文件夹“${renamed}”已删除”；列表里该文件夹行 ${(await folderRow(renamed).count())} 个` };
    });

    await ctx.dispose(context);
  },
};
export default scenario;
