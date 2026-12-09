import assert from "node:assert/strict";
import test from "node:test";
import { validateConfirmationContract } from "../src/lib/confirmation-contract.js";

/** 每个可确认操作的字段契约（与 src/lib/confirmation-contract.ts 的表逐项对应）。
 * 契约是“草案必须生而可执行”的入口约束：哪个字段必填、哪个可选、别名是什么，都由这份表固定。
 * 把契约表里的任何一项改掉（必填改成可选、可选改成必填、去掉非空要求），这里会变红。 */
type Contract = {
  required: string[];
  optional: string[];
  /** 去空白后必须非空的字符串字段、至少一项的数组字段。 */
  nonEmpty?: string[];
  /** 允许显式传 null 的字段。 */
  nullable?: string[];
  /** 有固定格式的字符串字段。 */
  pattern?: string[];
  /** 执行处理器接受的同义键：别名 -> 规范字段。 */
  aliases?: Record<string, string>;
  sample: Record<string, unknown>;
};

const CONTRACTS: Record<string, Contract> = {
  "portfolio.apply_changes": {
    required: [],
    optional: ["upsertHoldings", "removeHoldingCodes", "watchlistActions", "cashRatioPercent", "expectedLastConfirmedAt", "summary"],
    nullable: ["expectedLastConfirmedAt"],
    aliases: { expectedRevision: "expectedLastConfirmedAt" },
    sample: { upsertHoldings: [{ code: "600519", name: "贵州茅台", weight: 10 }], removeHoldingCodes: ["000001"], watchlistActions: [{ code: "000002", action: "keep" }], cashRatioPercent: 30, expectedLastConfirmedAt: "2026-08-26T02:01:14.287Z", summary: "草案摘要" },
  },
  "watchlist.add": {
    required: ["code"],
    optional: ["name", "reason"],
    nonEmpty: ["code"],
    pattern: ["code"],
    aliases: { stockCode: "code", stockName: "name" },
    sample: { code: "600519", name: "贵州茅台", reason: "看好" },
  },
  "watchlist.add_many": {
    required: ["items"],
    optional: [],
    nonEmpty: ["items"],
    sample: { items: [{ code: "600519", name: "贵州茅台", reason: "看好" }] },
  },
  "plans.set": {
    required: ["stockCode"],
    optional: ["stockName", "support", "resistance", "targetPrice", "stopLoss", "notes", "watchConditions", "linkedAlertRuleIds", "planType", "strategyKey"],
    nonEmpty: ["stockCode"],
    pattern: ["stockCode"],
    aliases: { code: "stockCode", name: "stockName" },
    sample: { stockCode: "600519", stockName: "贵州茅台", support: 1500, resistance: 1700, targetPrice: 1800, stopLoss: 1450, notes: "回踩支撑", watchConditions: ["缩量"], linkedAlertRuleIds: [3], planType: "watch", strategyKey: "pullback" },
  },
  "watch_rules.create": {
    required: ["stockCode", "ruleType"],
    optional: ["stockName", "targetScope", "params", "cooldown", "notification", "enabled"],
    nonEmpty: ["stockCode", "ruleType"],
    pattern: ["stockCode"],
    sample: { stockCode: "600519", stockName: "贵州茅台", ruleType: "price_above", targetScope: "manual", params: { price: 1700 }, cooldown: { hours: 4 }, notification: { channel: "weixin" }, enabled: true },
  },
  "watch_rules.update": {
    required: ["id"],
    optional: ["stockName", "targetScope", "params", "cooldown", "notification", "enabled"],
    sample: { id: 7, stockName: "贵州茅台", targetScope: "manual", params: { price: 1750 }, cooldown: { hours: 4 }, notification: { channel: "weixin" }, enabled: false },
  },
  "watch_rules.delete": { required: ["ids"], optional: [], nonEmpty: ["ids"], sample: { ids: [1, 2, 3] } },
  "assets.delete": { required: ["assetId"], optional: [], nonEmpty: ["assetId"], sample: { assetId: "asset_abc123" } },
  "automation.delete": { required: ["taskId"], optional: ["expectedRevision"], nonEmpty: ["taskId"], sample: { taskId: "task_daily_review", expectedRevision: 4 } },
  "conversation.delete": { required: ["conversationIds"], optional: [], nonEmpty: ["conversationIds"], sample: { conversationIds: ["web_a", "web_b"] } },
  "skill.set_enabled": { required: ["skillId", "enabled"], optional: ["agentId"], nonEmpty: ["skillId"], sample: { skillId: "skill_a", enabled: false, agentId: "invest-agent-alice" } },
  "skill.uninstall": { required: ["skillId"], optional: ["agentId"], nonEmpty: ["skillId"], sample: { skillId: "skill_a", agentId: "invest-agent-alice" } },
  "backtest.protocol.freeze": {
    required: ["strategyId", "protocol"],
    optional: ["versionId"],
    nonEmpty: ["strategyId"],
    sample: { strategyId: "strategy_a", versionId: "ver_1", protocol: { rules: { position: 0.1 } } },
  },
  "backtest.run.start": {
    required: ["protocolId"],
    optional: ["startDate", "endDate", "tradingDays", "benchmark", "dataPolicy", "account", "judgments", "replayOfRunId"],
    nonEmpty: ["protocolId"],
    nullable: ["benchmark"],
    sample: { protocolId: "proto_a", startDate: "2025-01-01", endDate: "2025-06-30", tradingDays: 60, benchmark: "000300", dataPolicy: { mode: "allow_degraded" }, account: { cash: 100000 }, judgments: [], replayOfRunId: "run_old" },
  },
  "review.method.freeze": { required: ["contractJson"], optional: ["methodId"], nonEmpty: ["contractJson"], sample: { methodId: "method_a", contractJson: "{\"version\":1}" } },
  "operation.record": {
    required: ["environment", "occurredAt", "symbol", "action", "quantity"],
    optional: ["symbolName", "price", "notes"],
    nonEmpty: ["environment", "occurredAt", "symbol", "action"],
    nullable: ["price"],
    pattern: ["symbol"],
    sample: { environment: "live", occurredAt: "2024-03-25T14:30:00+08:00", symbol: "600519", symbolName: "贵州茅台", action: "buy", quantity: 100, price: 1500.5, notes: "分批建仓" },
  },
};

const without = (payload: Record<string, unknown>, key: string) => Object.fromEntries(Object.entries(payload).filter(([name]) => name !== key));
const wrongType = (value: unknown): unknown => (Array.isArray(value) ? "text" : typeof value === "object" ? "text" : typeof value === "string" ? 1 : "text");

test("完整样例通过契约校验", () => {
  for (const [operation, contract] of Object.entries(CONTRACTS)) {
    assert.deepEqual(validateConfirmationContract(operation, contract.sample), { ok: true }, operation);
  }
});

test("必填字段缺了就拒绝，并点名缺的是哪个", () => {
  for (const [operation, contract] of Object.entries(CONTRACTS)) {
    for (const field of contract.required) {
      const result = validateConfirmationContract(operation, without(contract.sample, field));
      assert.equal(result.ok, false, `${operation} 缺少必填字段 ${field} 应当被拒绝`);
      assert.match(result.ok ? "" : result.error, new RegExp(`缺少必填字段 ${field}（`), operation);
    }
  }
});

test("可选字段缺了照常通过", () => {
  for (const [operation, contract] of Object.entries(CONTRACTS)) {
    for (const field of contract.optional) {
      assert.deepEqual(validateConfirmationContract(operation, without(contract.sample, field)), { ok: true }, `${operation} 的可选字段 ${field}`);
    }
  }
});

test("字段类型不对就拒绝", () => {
  for (const [operation, contract] of Object.entries(CONTRACTS)) {
    for (const [field, value] of Object.entries(contract.sample)) {
      if (contract.nullable?.includes(field)) continue;
      const result = validateConfirmationContract(operation, { ...contract.sample, [field]: wrongType(value) });
      assert.equal(result.ok, false, `${operation} 的 ${field} 类型不对`);
      assert.match(result.ok ? "" : result.error, new RegExp(`字段 ${field} 必须`), operation);
    }
  }
});

test("声明了非空要求的字段：空白字符串、空数组都不算填了", () => {
  for (const [operation, contract] of Object.entries(CONTRACTS)) {
    for (const field of contract.nonEmpty ?? []) {
      // 数组字段试空数组；字符串字段试空串与纯空白。
      const blanks: unknown[] = Array.isArray(contract.sample[field]) ? [[]] : ["", "   "];
      for (const blank of blanks) {
        const result = validateConfirmationContract(operation, { ...contract.sample, [field]: blank });
        assert.equal(result.ok, false, `${operation} 的 ${field} 不接受 ${JSON.stringify(blank)}`);
        assert.match(result.ok ? "" : result.error, /必须是非空字符串|不能是空数组/, operation);
      }
    }
  }
});

test("有格式要求的字段按格式校验", () => {
  for (const [operation, contract] of Object.entries(CONTRACTS)) {
    for (const field of contract.pattern ?? []) {
      const result = validateConfirmationContract(operation, { ...contract.sample, [field]: "60051" });
      assert.equal(result.ok, false, `${operation} 的 ${field} 应当是 6 位数字代码`);
      assert.match(result.ok ? "" : result.error, /必须是 6 位数字代码/, operation);
    }
  }
});

test("契约外的字段一律拒绝；别名按规范字段对待", () => {
  for (const [operation, contract] of Object.entries(CONTRACTS)) {
    const result = validateConfirmationContract(operation, { ...contract.sample, extraField: 1 });
    assert.equal(result.ok, false, `${operation} 不接受契约外字段`);
    assert.match(result.ok ? "" : result.error, /存在契约外字段：extraField/, operation);
  }
  for (const [operation, contract] of Object.entries(CONTRACTS)) {
    for (const [alias, field] of Object.entries(contract.aliases ?? {})) {
      assert.deepEqual(validateConfirmationContract(operation, { ...without(contract.sample, field), [alias]: contract.sample[field] }), { ok: true }, `${operation} 的别名 ${alias}`);
    }
  }
});

test("没有契约的操作直接放行（由语义级校验负责）", () => {
  assert.deepEqual(validateConfirmationContract("preferences.apply", {}), { ok: true });
  assert.deepEqual(validateConfirmationContract("not.an.operation", { anything: 1 }), { ok: true });
});

test("声明了可为 null 的字段：显式传 null 视同缺省；传了具体的值仍按类型校验；其他字段传 null 照样拒绝", () => {
  for (const [operation, contract] of Object.entries(CONTRACTS)) {
    for (const field of contract.nullable ?? []) {
      assert.deepEqual(validateConfirmationContract(operation, { ...contract.sample, [field]: null }), { ok: true }, `${operation} 的 ${field} 可以为 null`);
      const result = validateConfirmationContract(operation, { ...contract.sample, [field]: wrongType(contract.sample[field]) });
      assert.equal(result.ok, false, `${operation} 的 ${field} 不为 null 时仍要是声明的类型`);
    }
  }
  const rejected = validateConfirmationContract("watchlist.add", { code: null });
  assert.match(rejected.ok ? "" : rejected.error, /字段 code 必须是字符串（当前是 null）/);
});
