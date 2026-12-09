/**
 * 界面验证入口。场景在 scenarios/ 下，一个文件一个区域；每个场景声明它覆盖的页面路由。
 *
 *   npx tsx scripts/verify/index.mts                    跑全部场景（共用一份隔离环境）
 *   npx tsx scripts/verify/index.mts login chat         只跑指定场景
 *   npx tsx scripts/verify/index.mts --check-coverage   每个页面路由都必须被某个场景覆盖，或登记为只能人工验证
 *
 * 报告写到仓库 .tmp/verify-portal/latest/<区域>/report.html，汇总在同级 index.html。
 */
import "node:process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { startEnv, writeSection, type Scenario } from "./harness.mts";

const here = import.meta.dirname;
const outRoot = path.resolve(here, "../../../../.tmp/verify-portal/latest");

/** 指定了区域就只加载这些场景；没指定就加载全部。单个文件加载失败记为该区域中断，不拖垮别的区域。 */
async function loadScenarios(areas?: string[]): Promise<{ scenarios: Scenario[]; broken: { area: string; error: string }[] }> {
  const dir = path.join(here, "scenarios");
  const files = readdirSync(dir).filter((file) => file.endsWith(".mts")).sort()
    .filter((file) => !areas || areas.includes(file.replace(/\.mts$/, "")));
  const scenarios: Scenario[] = [];
  const broken: { area: string; error: string }[] = [];
  for (const name of files) {
    const area = name.replace(/\.mts$/, "");
    try {
      scenarios.push((await import(`./scenarios/${name}`)).default as Scenario);
    } catch (error) {
      broken.push({ area, error: String((error as Error).message).split("\n")[0] });
    }
  }
  return { scenarios, broken };
}

/** src/app 下的页面路由：app/chat/page.tsx → /chat，app/pwa/[profile]/page.tsx → /pwa/[profile]。 */
function pageRoutes(): string[] {
  const appDir = path.resolve(here, "../../src/app");
  const routes: string[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith("(") || entry.name === "api") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, `${prefix}/${entry.name}`);
      else if (entry.name === "page.tsx") routes.push(prefix || "/");
    }
  };
  walk(appDir, "");
  return routes.sort();
}

function checkCoverage(scenarios: Scenario[]): string[] {
  const problems: string[] = [];
  const claimed = new Map<string, string[]>();
  for (const scenario of scenarios) {
    for (const route of scenario.routes) claimed.set(route, [...(claimed.get(route) ?? []), scenario.area]);
  }
  const manual = new Map(scenarios.flatMap((scenario) => Object.entries(scenario.manual ?? {}).map(([route, reason]) => [route, `${scenario.area}：${reason}`] as const)));
  for (const route of pageRoutes()) {
    if (manual.has(route) && claimed.has(route)) problems.push(`${route} 既被 ${claimed.get(route)?.join("、")} 覆盖，又登记为只能人工验证`);
    else if (!manual.has(route) && !claimed.has(route)) problems.push(`${route} 没有任何场景覆盖，也没有登记为只能人工验证`);
  }
  for (const [route, areas] of claimed) {
    if (!pageRoutes().includes(route)) problems.push(`${areas.join("、")} 声明的路由 ${route} 不存在（src/app 下没有对应页面）`);
  }
  for (const route of manual.keys()) {
    if (!pageRoutes().includes(route)) problems.push(`登记为只能人工验证的路由 ${route} 不存在`);
  }
  return problems;
}

const requested = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const broken: { area: string; error: string }[] = [];
if (process.argv.includes("--check-coverage")) {
  const { scenarios } = await loadScenarios();
  const areas = new Set(scenarios.map((scenario) => scenario.area));
  const duplicates = scenarios.map((scenario) => scenario.area).filter((area, index, all) => all.indexOf(area) !== index);
  const problems = checkCoverage(scenarios);
  if (duplicates.length) problems.push(`区域名重复：${duplicates.join("、")}`);
  if (problems.length) {
    console.error(`界面验证覆盖检查失败 (${problems.length} 项):\n${problems.map((p) => `  ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`界面验证覆盖检查通过: ${pageRoutes().length} 个页面路由，${areas.size} 个场景`);
  process.exit(0);
}

const all = await loadScenarios(requested.length ? requested : undefined);
const selected = requested.length ? all.scenarios : all.scenarios;
const unknown = requested.filter((area) => !all.scenarios.some((scenario) => scenario.area === area) && !all.broken.some((b) => b.area === area));
if (unknown.length) {
  console.error(`没有这些场景：${unknown.join("、")}。可用：${all.scenarios.map((s) => s.area).join(" ")}`);
  process.exit(2);
}
if (selected.length === 0 && all.broken.length === 0) {
  console.error("没有可运行的场景");
  process.exit(2);
}

mkdirSync(outRoot, { recursive: true });
const summary: { area: string; title: string; passed: number; total: number }[] = [];
broken.push(...all.broken);
// 每个场景一份全新的隔离环境：上一场景留下的数据、改掉的密码不会带进下一场景。
for (const scenario of selected) {
  const outDir = path.join(outRoot, scenario.area);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  console.log(`\n=== ${scenario.area}：${scenario.title}`);
  let env: Awaited<ReturnType<typeof startEnv>> | undefined;
  try {
    env = await startEnv(outDir);
    await scenario.run(env.ctx);
    const problems = env.ctx.takeProblems();
    const result = writeSection(outDir, { scenario, steps: env.ctx.takeSteps(), failedRequests: problems.failedRequests, scriptErrors: problems.scriptErrors });
    summary.push({ area: scenario.area, title: scenario.title, ...result });
  } catch (error) {
    summary.push({ area: scenario.area, title: scenario.title, passed: 0, total: 0 });
    console.error(`场景 ${scenario.area} 中断：${String((error as Error).message).split("\n")[0]}`);
  } finally {
    await env?.stop();
  }
}
for (const { area, error } of broken) {
  if (!requested.length || requested.includes(area)) {
    summary.push({ area, title: "（场景文件加载失败）", passed: 0, total: 0 });
    console.error(`场景 ${area} 加载失败：${error}`);
  }
}
writeFileSync(path.join(outRoot, "index.html"), indexHtml(summary, outRoot));
console.log(`\n=== ${summary.filter((s) => s.passed === s.total).length}/${summary.length} 个区域全部通过；汇总 ${path.join(outRoot, "index.html")}`);
process.exit(summary.some((s) => s.passed < s.total || s.total === 0) ? 1 : 0);

function indexHtml(rows: typeof summary, root: string): string {
  const existing = existsSync(path.join(root, "index.json")) ? JSON.parse(readFileSync(path.join(root, "index.json"), "utf8")) : [];
  const merged = [...existing.filter((row: { area: string }) => !rows.some((r) => r.area === row.area)), ...rows];
  writeFileSync(path.join(root, "index.json"), JSON.stringify(merged, null, 2));
  return `<!doctype html><html lang="zh"><meta charset="utf-8"><title>Portal 界面验证 · 汇总</title>
<style>body{font-family:-apple-system,"PingFang SC",sans-serif;max-width:860px;margin:40px auto;padding:0 20px;line-height:1.6}
table{border-collapse:collapse}td,th{padding:6px 16px 6px 0;border-bottom:1px solid #ddd;text-align:left}
.badge{padding:1px 9px;border-radius:999px;color:#fff;font-size:13px}.ok{background:#1a7f37}.bad{background:#c62828}</style>
<h1>Portal 界面验证 · 汇总</h1>
<p>每个区域一份取证报告：操作、应该看到、实际看到、截图。</p>
<table><tr><th>区域</th><th>结果</th><th>未通过</th></tr>
${merged.sort((a, b) => a.area.localeCompare(b.area)).map((row) => `<tr><td><a href="${row.area}/report.html">${row.title}</a> <code>${row.area}</code></td><td><span class="badge ${row.passed === row.total ? "ok" : "bad"}">${row.passed}/${row.total}</span></td><td>${row.total - row.passed}</td></tr>`).join("")}</table>
</html>`;
}
