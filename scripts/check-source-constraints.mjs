#!/usr/bin/env node
/**
 * 源码常量一致性检查。类型系统推不出的跨文件约束在这里做成确定性门禁，
 * 任一失败 exit 1 并打印文件行号。
 *
 *   L1  自动选模链 (AUTO_MODEL_CHAIN / IMAGE_AUTO_MODEL_CHAIN) 的 model 不得在
 *       DISABLED_MODELS 里：链上的模型若被禁用，自动路由会落到不可用的模型。
 *   L2  链上的每个 model 必须同时有展示描述 (MODEL_DESCRIPTIONS) 和计价条目
 *       (MODEL_PRICING)；MODEL_ALIASES 的每个 value 必须是 MODEL_PRICING 里存在的
 *       model，否则别名流量无法计价。
 *   S1  callServiceTool 的每个 `case "x.y":` 必须对应 ALL_SERVICE_TOOL_SPECS 里的工具 id：
 *       dispatch 分派到未注册的工具是死代码。
 *   S2  ALL_SERVICE_TOOL_SPECS 里的每个工具 id 必须在 dispatchServiceTool 里有 `case "x.y":`
 *       分派分支：只注册不分派的工具对外可见，调用必报 Unknown service tool。
 *
 * 运行：node --import tsx scripts/check-source-constraints.mjs
 */

import { readdirSync, readFileSync, rmSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = fileURLToPath(new URL(".", import.meta.url));
const root = join(scriptDir, "..");
const read = (relative) => readFileSync(join(root, relative), "utf8");

const violations = [];
const report = (file, line, message) => violations.push(`${file}:${line}  ${message}`);

function lineOf(source, needle) {
  const index = source.indexOf(needle);
  return index === -1 ? 1 : source.slice(0, index).split("\n").length;
}

// ─── L1 / L2：模型常量 ──────────────────────────────────────────────
//
// model-health 依赖 db/index，模块加载即按 DB_PATH 打开 SQLite。这里把 DB_PATH 指到
// 临时目录，避免检查脚本在仓库 data/ 下建库或碰到运行库。
const tempDir = mkdtempSync(join(tmpdir(), "invest-agent-source-constraints-"));
process.env.DB_PATH = join(tempDir, "check.db");
process.env.RUNTIME_DATA_ROOT = join(tempDir, "runtime");

let health;
let pricing;
try {
  [health, pricing] = await Promise.all([
    import("../src/services/model-health.ts"),
    import("../src/services/model-pricing.ts"),
  ]);
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}

const HEALTH_FILE = "src/services/model-health.ts";
const PRICING_FILE = "src/services/model-pricing.ts";
const healthSource = read(HEALTH_FILE);
const pricingSource = read(PRICING_FILE);

const chains = [
  ["AUTO_MODEL_CHAIN", health.AUTO_MODEL_CHAIN],
  ["IMAGE_AUTO_MODEL_CHAIN", health.IMAGE_AUTO_MODEL_CHAIN],
];
const priced = new Set((pricing.MODEL_PRICING ?? []).map((entry) => entry.model));

for (const [name, chain] of chains) {
  if (!Array.isArray(chain)) {
    report(HEALTH_FILE, lineOf(healthSource, `export const ${name}`), `${name} 不是数组或未导出`);
    continue;
  }
  for (const entry of chain) {
    const line = lineOf(healthSource, `export const ${name}`);
    if (health.DISABLED_MODELS?.has?.(entry.model)) {
      report(HEALTH_FILE, line, `L1: ${name} 的 model "${entry.model}" 同时在 DISABLED_MODELS 里`);
    }
    if (!(entry.model in (health.MODEL_DESCRIPTIONS ?? {}))) {
      report(HEALTH_FILE, line, `L2: ${name} 的 model "${entry.model}" 缺少 MODEL_DESCRIPTIONS 条目`);
    }
    if (!priced.has(entry.model)) {
      report(PRICING_FILE, lineOf(pricingSource, "export const MODEL_PRICING"), `L2: model "${entry.model}" (${name}) 缺少 MODEL_PRICING 条目`);
    }
  }
}

// MODEL_ALIASES 未导出，按源码字面量解析 `"old": "target"` 对。
const aliasBlockMatch = pricingSource.match(/const MODEL_ALIASES[^=]*=\s*\{([\s\S]*?)\n\};/);
if (!aliasBlockMatch) {
  report(PRICING_FILE, 1, "L2: 找不到 MODEL_ALIASES 定义，检查脚本需要同步更新");
} else {
  const blockStart = pricingSource.indexOf(aliasBlockMatch[1]);
  const aliasPair = /"([^"]+)"\s*:\s*"([^"]+)"/g;
  let match;
  while ((match = aliasPair.exec(aliasBlockMatch[1])) !== null) {
    if (priced.has(match[2])) continue;
    const line = pricingSource.slice(0, blockStart + match.index).split("\n").length;
    report(PRICING_FILE, line, `L2: MODEL_ALIASES["${match[1]}"] → "${match[2]}" 不在 MODEL_PRICING 里`);
  }
}

// ─── S1：service tool 分派 ─────────────────────────────────────────
const CORE_FILE = "src/mcp/service-tools-core.ts";
const coreSource = read(CORE_FILE);
const { ALL_SERVICE_TOOL_SPECS } = await import("../src/mastra/tools/tool-specs.ts");
const specIds = new Set(ALL_SERVICE_TOOL_SPECS.map((spec) => spec.id));

// 工具分派分两层：dispatchServiceTool 按工具名前缀转到族文件，族文件里的 dispatch<族名>
// 再按完整工具名分派。两层的 case 字面量都要在 ALL_SERVICE_TOOL_SPECS 里。
const FAMILY_DIR = "src/mcp/service-tools";
const dispatchStart = coreSource.search(/^(?:async )?function dispatchServiceTool\b/m);
if (dispatchStart === -1) {
  report(CORE_FILE, 1, "S1: 找不到 dispatchServiceTool，检查脚本需要同步更新");
} else {
  const nextFunction = coreSource.slice(dispatchStart + 1).search(/^(?:export )?(?:async )?function \w+/m);
  const body = coreSource.slice(dispatchStart, nextFunction === -1 ? undefined : dispatchStart + 1 + nextFunction);
  const baseLine = coreSource.slice(0, dispatchStart).split("\n").length - 1;
  const caseLabel = /^[ \t]*case\s+"([^"]+)":/gm;
  const dispatched = new Set();
  const familyPrefixes = new Set();
  let match;
  while ((match = caseLabel.exec(body)) !== null) {
    if (!match[1].includes(".")) { familyPrefixes.add(match[1]); continue; }
    dispatched.add(match[1]);
    if (specIds.has(match[1])) continue;
    const line = baseLine + body.slice(0, match.index).split("\n").length;
    report(CORE_FILE, line, `S1: dispatch 分派的工具 "${match[1]}" 不在 ALL_SERVICE_TOOL_SPECS 里`);
  }
  // 族文件：只取 4 空格缩进的顶层 case（族分派函数的 switch），函数内其他 switch 的字面量不属于工具分派。
  for (const name of readdirSync(FAMILY_DIR).filter((file) => file.endsWith(".ts")).sort()) {
    const file = `${FAMILY_DIR}/${name}`;
    const source = read(file);
    const fnStart = source.search(/^(?:export )?async function dispatch[A-Z]\w*\(/m);
    // 没有分派函数的是横切模块（context、confirmation、common 等），不在检查范围。
    if (fnStart === -1) continue;
    const familyCase = /^ {4}case\s+"([^"]+)":/gm;
    while ((match = familyCase.exec(source)) !== null) {
      dispatched.add(match[1]);
      if (specIds.has(match[1])) continue;
      report(file, source.slice(0, match.index).split("\n").length, `S1: dispatch 分派的工具 "${match[1]}" 不在 ALL_SERVICE_TOOL_SPECS 里`);
    }
  }
  // 入口按前缀转发：每个已注册工具的前缀都必须能在入口找到对应的族。
  for (const id of specIds) {
    const prefix = id.split(".")[0];
    if (familyPrefixes.has(prefix)) continue;
    report(CORE_FILE, baseLine + 1, `S1: 入口没有转发前缀 "${prefix}"（工具 ${id} 会报 Unknown service tool）`);
  }

  // ─── S2：spec 反向必须可分派 ──────────────────────────────────────
  const SPECS_FILE = "src/mastra/tools/tool-specs.ts";
  const specsSource = read(SPECS_FILE);
  for (const id of specIds) {
    if (dispatched.has(id)) continue;
    const line = lineOf(specsSource, `id: "${id}"`);
    report(SPECS_FILE, line, `S2: 工具 "${id}" 已注册但没有 dispatchServiceTool 分支，调用会报 Unknown service tool`);
  }
}

if (violations.length > 0) {
  console.error(`源码约束检查失败 (${violations.length} 项):`);
  for (const violation of violations) console.error(`  ${violation}`);
  process.exit(1);
}
console.log(`源码约束检查通过: L1/L2 model ${chains.reduce((sum, [, chain]) => sum + (Array.isArray(chain) ? chain.length : 0), 0)} 个, S1 dispatch case 已核对, S2 spec ${specIds.size} 个均有分派`);
process.exit(0);
