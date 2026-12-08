import assert from "node:assert/strict";
import test from "node:test";

import { CompositeIndicatorEngine, CompositeIndicatorError, parseCompositeYaml, type CompositeIndicatorConfig } from "../src/services/composite-indicator-engine.js";
import { compileExpression, evaluateExpression, RuleExpressionError } from "../src/services/rule-expression.js";

/**
 * L3a 复合指标引擎的告知门禁：experimental 指标未签告知协议时拒绝求值，
 * 而不是返回带备注的结果让调用方自觉忽略。
 */

const engine = new CompositeIndicatorEngine();

function config(overrides: Partial<CompositeIndicatorConfig> = {}): CompositeIndicatorConfig {
  return {
    key: "combo",
    name: "组合指标",
    reliability: "stable",
    type: "rule_tree",
    inputs: [{ key: "a", source: "signal.a" }, { key: "b", source: "signal.b" }],
    combine: "and",
    thresholds: {},
    user_acknowledged: false,
    ...overrides,
  };
}

const signed = { user_acknowledged: true, acknowledged_at: "2026-12-01", acknowledged_via: "dashboard" };

test("stable indicators need no acknowledgement and evaluate normally", () => {
  assert.deepEqual(engine.evaluate(config(), { inputs: { a: true, b: true } }), { triggered: true, score: 1, notes: [] });
  assert.equal(engine.evaluate(config(), { inputs: { a: true, b: false } }).triggered, false);
});

test("an unsigned experimental indicator is refused at the evaluation entry", () => {
  assert.throws(
    () => engine.evaluate(config({ reliability: "experimental" }), { inputs: { a: true, b: true } }),
    (error: unknown) => error instanceof CompositeIndicatorError
      && /acknowledgement gate rejected/.test(error.message)
      && /user_acknowledged=false/.test(error.message)
      && error.configKey === "combo",
  );
});

test("the gate runs before input checks, so nothing about an unacknowledged indicator is evaluated", () => {
  assert.throws(
    () => engine.evaluate(config({ reliability: "experimental" }), { inputs: {} }),
    (error: unknown) => error instanceof CompositeIndicatorError && /acknowledgement gate rejected/.test(error.message) && !/missing input/.test(error.message),
  );
});

test("an incomplete acknowledgement record is refused like a missing one", () => {
  const cases: Array<Partial<CompositeIndicatorConfig>> = [
    { reliability: "experimental", user_acknowledged: true },
    { reliability: "experimental", user_acknowledged: true, acknowledged_at: "2026-12-01" },
    { reliability: "experimental", user_acknowledged: true, acknowledged_via: "dashboard" },
    { reliability: "experimental", ...signed, acknowledged_at: "昨天" },
    { reliability: "experimental", ...signed, acknowledged_via: "sms" },
  ];
  for (const partial of cases) {
    assert.throws(
      () => engine.evaluate(config(partial), { inputs: { a: true, b: true } }),
      (error: unknown) => error instanceof CompositeIndicatorError && /acknowledgement gate rejected/.test(error.message),
      JSON.stringify(partial),
    );
  }
});

test("a fully signed experimental indicator evaluates and carries no gate note", () => {
  const result = engine.evaluate(config({ reliability: "experimental", ...signed }), { inputs: { a: true, b: true } });
  assert.deepEqual(result, { triggered: true, score: 1, notes: [] });
});

test("YAML definitions carry the acknowledgement channel through to the gate", () => {
  const yaml = [
    "- key: exp_combo",
    "  name: 实验组合",
    "  reliability: experimental",
    "  user_acknowledged: true",
    "  acknowledged_at: 2026-12-01",
    "  acknowledged_via: dashboard",
    "  combine: and",
    "  inputs:",
    "    - key: a",
    "      source: signal.a",
    "    - key: b",
    "      source: signal.b",
    "",
  ].join("\n");
  const [parsed] = parseCompositeYaml(yaml);
  assert.equal(parsed?.acknowledged_via, "dashboard");
  assert.equal(engine.evaluate(parsed!, { inputs: { a: true, b: true } }).triggered, true);

  const [unsigned] = parseCompositeYaml(yaml.replace("  user_acknowledged: true\n", "  user_acknowledged: false\n"));
  assert.throws(
    () => engine.evaluate(unsigned!, { inputs: { a: true, b: true } }),
    (error: unknown) => error instanceof CompositeIndicatorError && /acknowledgement gate rejected/.test(error.message),
  );
});

test("rule expressions reject anything beyond numbers, whitelisted identifiers and operators", () => {
  for (const source of [
    "fn(1)",            // 函数调用语法
    "eval(1)",
    "\"text\"",          // 字符串字面量
    "'text'",
    "`text`",
    "a.b",              // 成员访问
    "a; b",
    "a = 1",
    "a[0]",
    "a,b",
  ]) {
    assert.throws(
      () => compileExpression(source),
      (error: unknown) => error instanceof RuleExpressionError,
      source,
    );
  }
  // 裸标识符能通过语法，但求值时被白名单拦下（见下一个用例）。
  const scope = { a: 2, b: 3 };
  assert.equal(evaluateExpression(compileExpression("a + b * 2 >= 8 && !(a > b)"), new Set(["a", "b"]), scope), true);
  assert.equal(evaluateExpression(compileExpression("true || false"), new Set(), {}), true);
  assert.equal(evaluateExpression(compileExpression("false && true"), new Set(), {}), false);
});

test("rule expressions refuse identifiers outside the whitelist and missing inputs", () => {
  const ast = compileExpression("a + b");
  const denied = (error: unknown) => error instanceof RuleExpressionError && /identifier not in whitelist: 'b'/.test(error.message);
  assert.throws(() => evaluateExpression(ast, new Set(["a"]), { a: 1, b: 1 }), denied);
  assert.equal(evaluateExpression(ast, new Set(["a", "b"]), { a: 1, b: 1 }), 2);
  for (const name of ["process", "constructor", "globalThis"]) {
    assert.throws(
      () => evaluateExpression(compileExpression(name), new Set(), {}),
      (error: unknown) => error instanceof RuleExpressionError && /identifier not in whitelist/.test(error.message),
      name,
    );
  }
  assert.throws(
    () => evaluateExpression(ast, new Set(["a", "b"]), { a: 1 }),
    (error: unknown) => error instanceof RuleExpressionError && /missing input value for 'b'/.test(error.message),
  );
  assert.throws(
    () => evaluateExpression(ast, new Set(["a", "b"]), { a: 1, b: 1 }, { timeoutMs: 0, startedAt: Date.now() - 1_000 }),
    (error: unknown) => error instanceof RuleExpressionError && /timed out/.test(error.message),
  );
});
