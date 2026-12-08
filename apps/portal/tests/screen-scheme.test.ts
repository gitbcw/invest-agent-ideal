import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import {
  buildScreenInstruction, buildScreenPrecheckInstruction, DEFAULT_SCREEN_PARAMS, parseScreenPrecheck, readScreenDefaults, readScreenParams,
  SCREEN_EXAMPLES, SCREEN_PARAMS_MARKER, SCREEN_PRECHECK_SECTIONS, SCREEN_TASK_NAME_PREFIX,
} from "../src/lib/screen-scheme";

test("选股参数往返：策略 id 与补充条件随首行保存，旧指令缺这两项时读成空串", () => {
  const params = { ...DEFAULT_SCREEN_PARAMS, title: "突破回调", strategyId: "m_short", supplement: "排除 ST" };
  const round = readScreenParams(buildScreenInstruction(params));
  assert.equal(round?.strategyId, "m_short");
  assert.equal(round?.supplement, "排除 ST");
  const legacy = readScreenParams(`${SCREEN_PARAMS_MARKER}${JSON.stringify({ v: 1, title: "旧方案", scope: "watchlist", scopeText: "", basis: "主策略", limit: 5, depth: "facts", schedule: "manual", time: "15:30" })}\n正文`);
  assert.equal(legacy?.strategyId, "");
  assert.equal(legacy?.supplement, "");
});

test("默认值读取：沿用合法取值，丢掉方案名与补充条件，补齐不合法项", () => {
  const defaults = readScreenDefaults({ scope: "holding", limit: 999, depth: "verdict", schedule: "daily", time: "15:30", title: "不该出现", supplement: "不该出现" });
  assert.equal(defaults?.scope, "holding");
  assert.equal(defaults?.limit, 0, "invalid limit falls back to unlimited");
  assert.equal(defaults?.depth, "verdict");
  assert.equal("title" in (defaults ?? {}), false);
  assert.equal(readScreenDefaults("junk"), null);
});

test("指令里有补充条件和量筛分工说明", () => {
  const text = buildScreenInstruction({ ...DEFAULT_SCREEN_PARAMS, supplement: "排除 ST 和停牌" });
  assert.match(text, /补充条件.*排除 ST 和停牌/);
  assert.match(text, /quant_screen_stocks/);
});

test("预检回复按小节切开，能否运行只看小节首行", () => {
  const summary = [
    "【整理后的条件】1. 20 日均线上方（量筛）",
    "2. 排除 ST（逐只核对）",
    "【能否运行】有条件可以",
    "【判断依据】量化工具可用，历史充足。",
    "【建议修正】「换手率高于均值」改写为：Mean($turnover…)",
    "【量筛表达式】Mean($close, 20)",
  ].join("\n");
  const result = parseScreenPrecheck(summary);
  assert.equal(result.verdict, "有条件可以");
  assert.equal(result["整理后的条件"], "1. 20 日均线上方（量筛）\n2. 排除 ST（逐只核对）");
  assert.equal(result["建议修正"], "「换手率高于均值」改写为：Mean($turnover…)");
  assert.equal(result["量筛表达式"], "Mean($close, 20)");
  const broken = parseScreenPrecheck("助手没有按格式回复");
  assert.equal(broken.verdict, "unknown");
  for (const name of SCREEN_PRECHECK_SECTIONS) assert.equal(broken[name], "");
  assert.equal(parseScreenPrecheck("【能否运行】\n可以")["能否运行"], "可以");
});

test("预检指令首行带参数标记，正文不要求产出文件", () => {
  const instruction = buildScreenPrecheckInstruction({ ...DEFAULT_SCREEN_PARAMS, title: "预检", supplement: "排除 ST" });
  assert.ok(instruction.startsWith(SCREEN_PARAMS_MARKER));
  assert.ok(!instruction.includes("输出成一张 xlsx"));
  assert.match(instruction, /五个小节/);
});

test("screenColumnIndex：表头对不上时按固定列顺序", async () => {
  const { SCREEN_COLUMNS, screenColumnIndex } = await import("../src/lib/screen-scheme");
  assert.equal(screenColumnIndex(["代码", "名称"], "名称", 1), 1);
  assert.equal(screenColumnIndex(["A", "B"], "名称", 1), 1);
  assert.equal(SCREEN_COLUMNS.length, 8);
});

test("选股示例都能填出合法的方案参数，且指令可读回", () => {
  for (const example of SCREEN_EXAMPLES) {
    const withPrimary = example.build({ strategyId: "stg_a", name: "趋势跟随" });
    assert.ok(withPrimary.title.length <= 40);
    assert.deepEqual(readScreenParams(buildScreenInstruction(withPrimary))?.scope, withPrimary.scope);
    if (withPrimary.strategyId) assert.equal(withPrimary.basis, "策略：趋势跟随");
    const withoutPrimary = example.build(null);
    assert.equal(withoutPrimary.strategyId, "");
    assert.ok(withoutPrimary.basis.length > 0, example.exampleId);
  }
  assert.equal(new Set(SCREEN_EXAMPLES.map((example) => example.exampleId)).size, SCREEN_EXAMPLES.length);
});

test("任务名前缀与参数标记：Portal 与运行时两份定义一致", () => {
  // 运行时模块在导入时打开业务库，这里只读源码取字面量。
  const runtime = readFileSync(new URL("../../../src/services/screen-scheme.ts", import.meta.url), "utf8");
  const literal = (source: string, name: string) => {
    const match = source.match(new RegExp(`export const ${name} = "([^"]+)";`));
    assert.ok(match, `${name} 未定义`);
    return match[1];
  };
  assert.equal(literal(runtime, "SCREEN_TASK_NAME_PREFIX"), SCREEN_TASK_NAME_PREFIX);
  assert.equal(literal(runtime, "SCREEN_PARAMS_MARKER"), SCREEN_PARAMS_MARKER);
});
