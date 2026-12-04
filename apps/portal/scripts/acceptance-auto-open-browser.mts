import { mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type Page, type Request } from "playwright-core";

/**
 * Artifact Auto-Open (T-828) browser acceptance.
 *
 * Drives a local mock-mode Portal in headless Chrome, starts turns the way a
 * user does, and asserts whether the right rail opens by itself. Three turns:
 * xlsx (must open and render as a table), bin (must stay closed), html (must
 * open; regression guard). Exits non-zero on any failed check.
 *
 * Prerequisites, each in its own terminal from apps/portal:
 *   npm run seed && npm run dev      # Portal :3100 + relay :3199
 *   npm run dev:mock                 # mock connector, online scenario
 * then:
 *   npx tsx scripts/acceptance-auto-open-browser.mts
 *
 * The xlsx turn is the one that matters most: the runtime marks xlsx
 * `unsupported`, so a rule keyed on previewMode alone silently skips it.
 */
const BASE = process.env.BASE ?? "http://127.0.0.1:3100";
const USER = process.env.PORTAL_ACCEPTANCE_USER ?? "primary";
const PASS = process.env.PORTAL_ACCEPTANCE_PASS ?? "User@2026";
const SHOTS = process.env.SHOTS_DIR ?? path.join(os.tmpdir(), "portal-auto-open-shots");
mkdirSync(SHOTS, { recursive: true });

/** Rendered only while the rail is expanded. */
const RAIL = '[role="separator"][aria-label="调整文档工作区宽度"]';
const COMPOSER = "textarea:visible";

const results: { name: string; pass: boolean }[] = [];
function record(name: string, pass: boolean, detail: string) {
  results.push({ name, pass });
  console.log(`${pass ? "PASS" : "FAIL"} ${name} — ${detail}`);
}

async function login(page: Page) {
  // Dev compiles /login on first hit; network idle means React owns the form
  // (the submit button is enabled by controlled state).
  await page.goto(`${BASE}/login`, { waitUntil: "networkidle", timeout: 90_000 });
  await page.fill('input[type="text"]', USER);
  await page.fill('input[type="password"]', PASS);
  await page.click('button[type="submit"]');
  // The redirect is client-side routing, so there is no load event to wait for.
  await page.waitForURL((url) => url.pathname === "/" || url.pathname === "/chat", { timeout: 30_000, waitUntil: "commit" });
  await page.locator(COMPOSER).first().waitFor({ state: "visible", timeout: 60_000 });
}

/** Start a new conversation, send one turn, wait for the reply, report the rail. */
async function turn(page: Page, label: string, prompt: string, cardTitle: string) {
  // Expanded sidebar shows a text button, collapsed sidebar an icon button.
  await page.getByRole("button", { name: /创建新聊天|新建对话/ }).first().click();
  await page.waitForTimeout(500);
  if ((await page.locator(RAIL).count()) > 0) throw new Error(`${label}: the rail was already open before sending`);
  const events: string[] = [];
  const onRequest = (request: Request) => {
    if (request.method() === "POST" && /\/api\/artifacts\/[^/]+\/event/.test(request.url())) events.push(request.postData() ?? "");
  };
  page.on("request", onRequest);
  await page.locator(COMPOSER).first().fill(prompt);
  await page.click('button[aria-label="发送"]');
  await page.getByText(cardTitle, { exact: true }).first().waitFor({ state: "visible", timeout: 30_000 });
  await page.waitForTimeout(2500);
  page.off("request", onRequest);
  await page.screenshot({ path: path.join(SHOTS, `${label}.png`) });
  const railOpen = (await page.locator(RAIL).count()) > 0;
  const tableText = railOpen ? ((await page.locator("table").first().innerText().catch(() => "")) ?? "") : "";
  const iframeCount = railOpen ? await page.locator("iframe[title]").count() : 0;
  const autoOpened = events.some((body) => body.includes("source=auto"));
  return { railOpen, tableText, iframeCount, autoOpened, events };
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await login(page);

  const xlsx = await turn(page, "xlsx", "生成一份 Excel mock:artifact=xlsx", "Mock Excel 表格");
  record("xlsx: rail opens by itself", xlsx.railOpen, `rail=${xlsx.railOpen}`);
  record("xlsx: workbook rendered as a table", xlsx.tableText.includes("半导体") && xlsx.tableText.includes("板块"), `table="${xlsx.tableText.replace(/\s+/g, " ").slice(0, 80)}"`);
  record("xlsx: open event is marked source=auto", xlsx.autoOpened, `events=${xlsx.events.length}`);

  const bin = await turn(page, "bin", "生成一个文件 mock:artifact=bin", "Mock 二进制文件");
  record("bin: rail stays closed", !bin.railOpen, `rail=${bin.railOpen}`);
  record("bin: no auto open event", !bin.autoOpened, `autoOpened=${bin.autoOpened}`);

  const html = await turn(page, "html", "生成一份报告 mock:artifact=html", "Mock HTML 报告");
  record("html: rail opens by itself (regression guard)", html.railOpen && html.iframeCount > 0, `rail=${html.railOpen} iframe=${html.iframeCount}`);

  record("no page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | ") || "none");
} finally {
  await browser.close();
}

const failed = results.filter((item) => !item.pass);
console.log(`\n${results.length - failed.length}/${results.length} passed${failed.length ? `, failed: ${failed.map((item) => item.name).join("; ")}` : ""}`);
console.log(`screenshots: ${SHOTS}`);
process.exit(failed.length ? 1 : 0);
