/**
 * Headless-Chrome acceptance driver for the review page (T-823 复盘可视化).
 * Uses playwright-core with the already-installed Google Chrome (channel:
 * "chrome") against a Portal running with the mock connector, so the mock
 * review fixtures drive the real rendered page.
 *
 * Checks the three documented responsive viewports (390x844, 768x1024,
 * 1440x900), live viewport resizes (charts must follow, page must not overflow),
 * the drill-down sheet and the deep-link parameters. Exits non-zero on any
 * failure.
 *
 * Run:
 *   PORTAL_ACCEPTANCE_BASE=http://127.0.0.1:3100 \
 *   npx tsx scripts/acceptance-review-browser.mts
 * Optional: PORTAL_ACCEPTANCE_SHOTS_DIR=<dir> writes one screenshot per viewport.
 */
import "node:process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium, request, type Page } from "playwright-core";

const BASE = process.env.PORTAL_ACCEPTANCE_BASE ?? "http://127.0.0.1:3100";
const USER = process.env.PORTAL_ACCEPTANCE_USER ?? "primary";
const PASS = process.env.PORTAL_ACCEPTANCE_PASS ?? "User@2026";
const SHOTS_DIR = process.env.PORTAL_ACCEPTANCE_SHOTS_DIR ?? "";

const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1440, height: 900 },
];

interface Result { item: string; pass: boolean; detail: string }
const results: Result[] = [];
function record(item: string, pass: boolean, detail: string) {
  results.push({ item, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} review.${item}: ${detail}`);
}

async function login(page: Page) {
  await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
  await page.fill('input[type="text"]', USER);
  await page.fill('input[type="password"]', PASS);
  await Promise.all([
    page.waitForURL((url) => url.pathname === "/" || url.pathname === "/chat", { timeout: 15000 }),
    page.click('button[type="submit"]'),
  ]);
}

interface Shape {
  innerWidth: number;
  scrollWidth: number;
  /** 每张图：包裹层宽度与它内部各画布图层的宽度（ECharts 的图层数不固定）。 */
  charts: Array<{ wrapper: number; canvases: number[] }>;
}

async function measure(page: Page): Promise<Shape> {
  return page.evaluate(() => ({
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    charts: Array.from(document.querySelectorAll('[role="img"]')).map((wrapper) => ({
      wrapper: Math.round(wrapper.getBoundingClientRect().width),
      canvases: Array.from(wrapper.querySelectorAll("canvas")).map((canvas) => Math.round(canvas.getBoundingClientRect().width)),
    })),
  }));
}

/** 每张图至少有一个画布，且所有画布图层宽度与包裹层一致（视口变化后即验证了重排）。 */
function canvasesFollowWrappers(shape: Shape): boolean {
  if (shape.charts.length !== 3) return false;
  return shape.charts.every((chart) => chart.canvases.length > 0 && chart.canvases.every((width) => Math.abs(width - chart.wrapper) <= 2));
}

function describe(shape: Shape): string {
  return shape.charts.map((chart) => `${chart.wrapper}→[${chart.canvases.join(",")}]`).join(" ");
}

async function waitCharts(page: Page) {
  await page.getByRole("heading", { name: "当日排行", level: 2 }).waitFor({ timeout: 20000 });
  await page.locator('[role="img"] canvas').first().waitFor({ timeout: 20000 });
}

async function main() {
  if (SHOTS_DIR) mkdirSync(SHOTS_DIR, { recursive: true });
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({ viewport: VIEWPORTS[0] });
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  // 资源加载失败（如 mock connector 未实现的接口返回 502）不算页面错误；只记未捕获异常和脚本抛出的错误。
  page.on("console", (message) => {
    if (message.type() === "error" && !/^Failed to load resource/.test(message.text())) pageErrors.push(message.text());
  });
  try {
    await login(page);
    await page.goto(`${BASE}/review`, { waitUntil: "domcontentloaded" });
    await waitCharts(page);

    for (const label of ["当日排行", "行业趋势", "行业×日期热度"]) {
      const present = await page.getByRole("heading", { name: label, level: 2 }).count();
      record(`section-${label}`, present === 1, `section "${label}" rendered`);
    }

    for (const viewport of VIEWPORTS) {
      await page.setViewportSize(viewport);
      await page.waitForTimeout(600);
      const shape = await measure(page);
      const tag = `${viewport.width}x${viewport.height}`;
      record(`no-overflow-${tag}`, shape.scrollWidth <= shape.innerWidth, `scrollWidth ${shape.scrollWidth} <= innerWidth ${shape.innerWidth}`);
      record(`charts-follow-${tag}`, canvasesFollowWrappers(shape), `wrapper→canvas widths ${describe(shape)}`);
      if (SHOTS_DIR) await page.screenshot({ path: path.join(SHOTS_DIR, `review-${tag}.png`), fullPage: true });
    }

    // 深链：范围、指标、日期、行业都从地址栏恢复。
    await page.setViewportSize(VIEWPORTS[0]);
    await page.goto(`${BASE}/review?range=5d&metric=${encodeURIComponent("当日涨跌幅(%)")}&date=2026-11-25&industry=${encodeURIComponent("银行,煤炭")}`, { waitUntil: "domcontentloaded" });
    await waitCharts(page);
    await page.waitForTimeout(800);
    const pressed = await page.getByRole("button", { name: "近5日" }).getAttribute("aria-pressed");
    const metric = await page.getByRole("combobox", { name: "指标" }).inputValue();
    const dateLabel = await page.locator("main span", { hasText: /^\d{2}-\d{2} 周.$/ }).first().innerText();
    const chips = await page.locator('main button[aria-label^="移除"]').count();
    record("deeplink", pressed === "true" && metric === "当日涨跌幅(%)" && dateLabel.startsWith("11-25") && chips === 2,
      `range pressed=${pressed} metric=${metric} date=${dateLabel.trim()} industry chips=${chips}`);

    // 下钻：点排行图里的一根条（画布内容不可查询，沿纵向扫几个位置直到命中），明细面板出现并带文本判断；Esc 关闭。
    const rankBox = await page.locator('[role="img"]').first().boundingBox();
    if (!rankBox) throw new Error("rank chart has no layout box");
    const dialog = page.getByRole("dialog");
    for (const fraction of [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8]) {
      await page.mouse.click(rankBox.x + rankBox.width * 0.62, rankBox.y + rankBox.height * fraction);
      if (await dialog.waitFor({ timeout: 700 }).then(() => true).catch(() => false)) break;
    }
    await dialog.waitFor({ timeout: 4000 });
    await dialog.getByText("来源：", { exact: false }).waitFor({ timeout: 8000 });
    const dialogText = await dialog.innerText();
    record("drilldown-opens", /趋势判断/.test(dialogText) && /来源：/.test(dialogText), "detail sheet shows judgement text and source line");
    if (SHOTS_DIR) await page.screenshot({ path: path.join(SHOTS_DIR, "review-drilldown-390x844.png") });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
    record("drilldown-closes", (await page.getByRole("dialog").count()) === 0, "Escape closes the detail sheet");

    // 未登录访问复盘数据接口一律 401，不靠前端守卫。
    // 全新的请求上下文不带任何 cookie。
    const anonymousContext = await request.newContext();
    const anonymous = await anonymousContext.get(`${BASE}/api/review-tables`);
    await anonymousContext.dispose();
    record("api-requires-session", anonymous.status() === 401, `GET /api/review-tables without session → ${anonymous.status()}`);
    // 浏览器自报的 scope 字段被忽略：结果与不带字段时完全一致，仍只属于当前会话用户。
    const rowsFor = (query: string) => page.evaluate(async (q) => {
      const response = await fetch(`/api/review-tables/mock-review-industry${q}`, { credentials: "same-origin" });
      const body = await response.json();
      return { status: response.status, rows: body?.data?.rows?.length ?? -1 };
    }, query);
    const plain = await rowsFor("");
    const spoofed = await rowsFor("?userId=other&instanceId=other&projectId=other");
    record("api-ignores-browser-scope", plain.status === 200 && spoofed.status === 200 && plain.rows === spoofed.rows && plain.rows > 0,
      `scope fields from the browser are ignored: rows ${plain.rows} vs ${spoofed.rows}`);
  } finally {
    await browser.close();
  }

  record("no-page-errors", pageErrors.length === 0, pageErrors.length === 0 ? "no console or page errors" : pageErrors.slice(0, 3).join(" | "));
  const failed = results.filter((item) => !item.pass);
  console.log(`\nreview acceptance: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
