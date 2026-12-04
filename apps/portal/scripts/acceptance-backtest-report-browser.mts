import { mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type Page } from "playwright-core";

/**
 * Backtest report right-rail view (T-832) browser acceptance.
 *
 * Drives a local mock-mode Portal in headless Chrome: a `mock:artifact=backtest`
 * turn produces the report card, the rail auto-opens (T-828 path), and the
 * viewer must render the interactive chart report instead of the raw table —
 * status + metric cards first, ECharts canvases, then the data notes at the
 * bottom; there is no workbook table view — across the three documented
 * responsive viewports.
 *
 * Prerequisites, each in its own terminal from apps/portal:
 *   npm run seed && npm run dev      # Portal :3100 + relay :3199
 *   npm run dev:mock                 # mock connector, online scenario
 * then:
 *   npx tsx scripts/acceptance-backtest-report-browser.mts
 * Optional: SHOTS_DIR=<dir> writes one screenshot per viewport.
 */
const BASE = process.env.BASE ?? "http://127.0.0.1:3100";
const USER = process.env.PORTAL_ACCEPTANCE_USER ?? "primary";
const PASS = process.env.PORTAL_ACCEPTANCE_PASS ?? "User@2026";
const SHOTS = process.env.SHOTS_DIR ?? path.join(os.tmpdir(), "portal-backtest-report-shots");
mkdirSync(SHOTS, { recursive: true });

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
];

const COMPOSER = "textarea:visible";
const CARD_TITLE = "回测报告 2026-11-28-mock0001";

const results: { name: string; pass: boolean; detail: string }[] = [];
function record(name: string, pass: boolean, detail: string) {
  results.push({ name, pass });
  console.log(`${pass ? "PASS" : "FAIL"} ${name} — ${detail}`);
}

async function login(page: Page) {
  await page.goto(`${BASE}/login`, { waitUntil: "networkidle", timeout: 90_000 });
  await page.fill('input[type="text"]', USER);
  await page.fill('input[type="password"]', PASS);
  await page.click('button[type="submit"]');
  await page.waitForURL((url) => url.pathname === "/" || url.pathname === "/chat", { timeout: 30_000, waitUntil: "commit" });
  await page.locator(COMPOSER).first().waitFor({ state: "visible", timeout: 60_000 });
}

async function main() {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({ viewport: VIEWPORTS[0] });
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !/^Failed to load resource/.test(message.text())) pageErrors.push(message.text());
  });

  try {
    await login(page);

    // 一轮带 backtest 夹具产物的对话；桌面宽度下右栏应自动打开并渲染图表报告
    await page.getByRole("button", { name: /创建新聊天|新建对话/ }).first().click();
    await page.waitForTimeout(500);
    await page.locator(COMPOSER).first().fill("跑一次回测 mock:artifact=backtest");
    await page.click('button[aria-label="发送"]');
    await page.getByText(CARD_TITLE, { exact: true }).first().waitFor({ state: "visible", timeout: 30_000 });

    // 报告组件挂载：等第一张 ECharts 画布出现
    const railCanvas = page.locator('[role="img"] canvas').first();
    await railCanvas.waitFor({ timeout: 20_000 });
    record("report: charts render in the rail", true, "echarts canvas mounted");

    const summaryText = await page.locator("aside").last().innerText().catch(() => "");
    record("report: status header", summaryText.includes("回测完成") && summaryText.includes("succeeded"), `"${summaryText.replace(/\s+/g, " ").slice(0, 60)}…"`);
    record("report: metric cards", summaryText.includes("累计收益") && summaryText.includes("12.35%") && summaryText.includes("最大回撤") && summaryText.includes("-4.21%"),
      `total_return=12.35% max_drawdown=-4.21% present=${summaryText.includes("12.35%")}/${summaryText.includes("-4.21%")}`);
    record("report: win-rate placeholder keeps its口径", summaryText.includes("交易胜率（扣费后）") && !/交易胜率（扣费后）\s*0%/.test(summaryText), "placeholder not rendered as 0%");

    const chartCount = await page.locator('[role="img"]').count();
    record("report: all four charts", chartCount === 4, `charts=${chartCount} (净值/回撤/每日收益/交易周期)`);

    // 基准虚线出现（夹具带 SH000300）
    record("report: benchmark legend", summaryText.includes("基准 SH000300"), "benchmark legend present");

    // 只有图表报告：没有「数据表格」切换，也没有明细表；口径与说明排在全部图表之后
    const tabCount = await page.locator('aside [role="tablist"]').count();
    const tableCount = await page.locator("aside table").count();
    record("report: chart-only, no table view", tabCount === 0 && tableCount === 0 && !summaryText.includes("数据表格"), `tablists=${tabCount} tables=${tableCount}`);
    const notesIndex = summaryText.indexOf("数据口径与说明");
    const lastChartIndex = summaryText.indexOf("完整交易周期盈亏");
    const headerEnd = summaryText.indexOf("累计收益");
    record("report: notes sit below the charts", notesIndex > lastChartIndex && lastChartIndex > headerEnd,
      `header<charts<notes=${headerEnd < lastChartIndex && lastChartIndex < notesIndex} (累计收益@${headerEnd} 交易周期@${lastChartIndex} 说明@${notesIndex})`);
    record("report: run metadata moved to the notes", summaryText.indexOf("运行号") > notesIndex, `运行号@${summaryText.indexOf("运行号")} 说明@${notesIndex}`);

    // 三个视口：图随容器宽度重排、页面不横向溢出
    for (const viewport of VIEWPORTS) {
      await page.setViewportSize(viewport);
      await page.waitForTimeout(600);
      const tag = `${viewport.width}x${viewport.height}`;
      const shape = await page.evaluate(() => ({
        innerWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        charts: Array.from(document.querySelectorAll('[role="img"]')).map((wrapper) => ({
          wrapper: Math.round(wrapper.getBoundingClientRect().width),
          canvases: Array.from(wrapper.querySelectorAll("canvas")).map((canvas) => Math.round(canvas.getBoundingClientRect().width)),
        })),
      }));
      const chartsFit = shape.charts.length === 4 && shape.charts.every((chart) => chart.canvases.length > 0 && chart.canvases.every((width) => Math.abs(width - chart.wrapper) <= 2));
      record(`responsive: charts follow ${tag}`, chartsFit, shape.charts.map((chart) => `${chart.wrapper}→[${chart.canvases.join(",")}]`).join(" "));
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `backtest-report-${tag}.png`) });
    }

    // 普通表格 xlsx 不受影响：仍是工作簿表格预览，没有 backtest 标记
    await page.setViewportSize(VIEWPORTS[0]);
    await page.getByRole("button", { name: /创建新聊天|新建对话/ }).first().click();
    await page.waitForTimeout(500);
    await page.locator(COMPOSER).first().fill("生成一份 Excel mock:artifact=xlsx");
    await page.click('button[aria-label="发送"]');
    await page.getByText("Mock Excel 表格", { exact: true }).first().waitFor({ state: "visible", timeout: 30_000 });
    await page.waitForTimeout(2500);
    const plainTable = await page.locator("aside").last().innerText().catch(() => "");
    record("plain xlsx: keeps the workbook preview", plainTable.includes("板块") && plainTable.includes("半导体") && !plainTable.includes("图表报告"),
      `table content present=${plainTable.includes("半导体")} report-tabs=${plainTable.includes("图表报告")}`);
  } finally {
    await browser.close();
  }

  record("no page errors", pageErrors.length === 0, pageErrors.length === 0 ? "no console or page errors" : pageErrors.slice(0, 3).join(" | "));
  const failed = results.filter((item) => !item.pass);
  console.log(`\nbacktest report acceptance: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
