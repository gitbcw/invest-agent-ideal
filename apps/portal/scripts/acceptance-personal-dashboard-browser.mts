/**
 * Anonymous responsive and offline acceptance for the experimental personal PWA.
 * Run against a built Portal on localhost:
 *   PORTAL_ACCEPTANCE_BASE=http://127.0.0.1:3100 npx tsx scripts/acceptance-personal-dashboard-browser.mts
 */
import "node:process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium, request } from "playwright-core";

const BASE = process.env.PORTAL_ACCEPTANCE_BASE ?? "http://127.0.0.1:3100";
const SHOTS_DIR = process.env.PORTAL_ACCEPTANCE_SHOTS_DIR ?? "";
const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1440, height: 900 }
];

const results: Array<{ item: string; pass: boolean; detail: string }> = [];
function record(item: string, pass: boolean, detail: string) {
  results.push({ item, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} personal-pwa.${item}: ${detail}`);
}

async function main() {
  if (SHOTS_DIR) mkdirSync(SHOTS_DIR, { recursive: true });
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({ viewport: VIEWPORTS[0] });
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !/^Failed to load resource/.test(message.text())) pageErrors.push(message.text());
  });

  try {
    const response = await page.goto(`${BASE}/pwa/mg`, { waitUntil: "networkidle" });
    record("anonymous-page", response?.status() === 200 && page.url() === `${BASE}/pwa/mg`, `status=${response?.status()} url=${page.url()}`);
    await page.getByRole("heading", { name: "老法师 · 策略工作台", level: 1 }).waitFor();
    await page.getByText("所有状态与数字仅用于验证布局和交互", { exact: false }).waitFor();
    record("sample-boundary", true, "experiment, sample-data and non-realtime labels rendered");

    for (const section of ["六个策略", "策略流水", "当前标的 · 因子拆分", "今日战绩", "运行日志", "信号记录"]) {
      const present = await page.getByRole("heading", { name: section, level: 2 }).count();
      record(`section-${section}`, present === 1, `heading count=${present}`);
    }

    for (const viewport of VIEWPORTS) {
      await page.setViewportSize(viewport);
      await page.waitForTimeout(250);
      const dimensions = await page.evaluate(() => ({
        innerWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth
      }));
      const tag = `${viewport.width}x${viewport.height}`;
      record(`no-overflow-${tag}`, dimensions.scrollWidth <= dimensions.innerWidth, `scrollWidth=${dimensions.scrollWidth} innerWidth=${dimensions.innerWidth}`);
      if (SHOTS_DIR) await page.screenshot({ path: path.join(SHOTS_DIR, `personal-pwa-${tag}.png`), fullPage: true });
    }

    await page.getByRole("button", { name: "查看倍量过左峰样例信号" }).click();
    const signalText = await page.locator("#signals").innerText();
    record("strategy-filter", signalText.includes("圆通速递") && !signalText.includes("华电新能"), "倍量过左峰 filters sample signal records");

    await page.setViewportSize(VIEWPORTS[0]);
    await page.getByRole("button", { name: "安装", exact: true }).click();
    await page.getByRole("dialog").waitFor();
    await page.getByRole("button", { name: "关闭安装说明" }).click();
    record("install-dialog-close", await page.getByRole("dialog").count() === 0, "install help closes after scrolling the mobile page");

    await page.getByRole("button", { name: "打开主页设置" }).click();
    await page.getByRole("checkbox", { name: "运行日志" }).uncheck();
    await page.getByRole("button", { name: "舒适阅读" }).click();
    record("settings-hide-section", await page.locator("#logs").count() === 0, "logs section removed after toggle");
    await page.getByRole("button", { name: "关闭主页设置" }).click();
    await page.reload({ waitUntil: "networkidle" });
    await page.getByRole("button", { name: "打开主页设置" }).click();
    const comfortablePressed = await page.getByRole("button", { name: "舒适阅读" }).getAttribute("aria-pressed");
    record("settings-persist", await page.locator("#logs").count() === 0 && comfortablePressed === "true", `logs hidden and density=${comfortablePressed} after reload`);
    await page.getByRole("button", { name: "恢复默认布局" }).click();
    await page.getByRole("button", { name: "关闭主页设置" }).click();

    const api = await request.newContext();
    const manifestResponse = await api.get(`${BASE}/pwa/mg/manifest.webmanifest`);
    const manifest = await manifestResponse.json();
    record("manifest", manifestResponse.status() === 200 && manifest.start_url === "/pwa/mg" && manifest.display === "standalone" && manifest.icons?.length === 2, `status=${manifestResponse.status()} start_url=${manifest.start_url} icons=${manifest.icons?.length}`);
    const missing = await api.get(`${BASE}/pwa/nobody`);
    record("unknown-profile-404", missing.status() === 404, `GET /pwa/nobody -> ${missing.status()}`);
    await api.dispose();

    await page.waitForFunction(() => document.querySelector("[data-service-worker]")?.getAttribute("data-service-worker") === "ready", null, { timeout: 20000 });
    await page.reload({ waitUntil: "networkidle" });
    const controlled = await page.evaluate(() => Boolean(navigator.serviceWorker.controller));
    record("service-worker-controls", controlled, `controller=${controlled}`);
    await context.setOffline(true);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "老法师 · 策略工作台", level: 1 }).waitFor({ timeout: 10000 });
    record("offline-reload", true, "cached dashboard reopened with browser offline");
    await context.setOffline(false);
  } finally {
    await context.setOffline(false).catch(() => undefined);
    await browser.close();
  }

  record("no-page-errors", pageErrors.length === 0, pageErrors.length ? pageErrors.slice(0, 3).join(" | ") : "no console or page errors");
  const failed = results.filter((item) => !item.pass);
  console.log(`\npersonal PWA acceptance: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
