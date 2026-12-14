import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

process.env.WORKSPACE_BACKEND = "mastra";

test("auto chain routes by health and capability with degrade hysteresis", async () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "model-health-"));
  process.env.NODE_ENV = "test";
  process.env.DB_PATH = path.join(tempRoot, "test.db");
  process.env.WORKSPACE_ROOT = path.join(tempRoot, "workspaces");

  try {
    let clock = 1_000_000;
    const { __resetModelHealthForTest, recordModelFeedback, resolveAutoModel, getModelHealth } = await import("../src/services/model-health.js");
    __resetModelHealthForTest(() => clock);

    // 新启动或没有 GPT 快探针时，自动路由直接使用国产模型（deepseek-flash 双链
    // 国产首选，owner 2026-10-17 换挡，V4.1-Flash-1017 快照上线）。
    assert.equal(resolveAutoModel({ hasImage: false }).model, "deepseek-flash");
    assert.equal(resolveAutoModel({ hasImage: true }).model, "deepseek-flash");

    // GPT 系列裁撤（2026-08-26 二次修订）+ terra 禁用（owner 2026-09-29 起）：
    // terra 即使探针良好也不再入链；链内 GPT 档现为 gpt-6-luna（owner
    // 2026-12-03 入链），无快探针时被门禁跳过，路由仍是链首 deepseek。
    recordModelFeedback("gpt-5.6-terra", { ok: true, firstTokenMs: 9_000, source: "probe" });
    assert.equal(resolveAutoModel({ hasImage: false }).model, "deepseek-flash");
    assert.equal(resolveAutoModel({ hasImage: true }).model, "deepseek-flash");

    // 国产链首选降级：deepseek-flash 两坏证据降级后，gpt-6-luna 无快探针
    // 被 GPT 门禁跳过（qwen3.8 已停用 owner 2026-12-03、豆包禁用在册），
    // 兜底硬选链首 deepseek。
    clock += 60_000;
    recordModelFeedback("deepseek-flash", { ok: false });
    clock += 60_000;
    recordModelFeedback("deepseek-flash", { ok: false });
    assert.equal(getModelHealth("deepseek-flash").healthy, false);
    assert.equal(resolveAutoModel({ hasImage: false }).model, "deepseek-flash");

    // GPT 系列出链（owner 2026-12-14）：gpt-6-luna 即使有快探针也不入链，
    // deepseek 降级期间兜底硬选链首。
    recordModelFeedback("gpt-6-luna", { ok: true, firstTokenMs: 9_000, source: "probe" });
    assert.equal(resolveAutoModel({ hasImage: false }).model, "deepseek-flash");
    assert.equal(resolveAutoModel({ hasImage: true }).model, "deepseek-flash");

    // P2 缓刑恢复语义：冷却期满后不立即恢复，需连续 2 次好证据（探针或真实调用）。
    __resetModelHealthForTest(() => clock);
    recordModelFeedback("deepseek-flash", { ok: false });
    clock += 60_000;
    recordModelFeedback("deepseek-flash", { ok: true, firstTokenMs: 45_000 });
    assert.equal(getModelHealth("deepseek-flash").reason, "degraded");
    clock += 31 * 60 * 1000;
    // 冷却期满：仍处缓刑。
    assert.equal(getModelHealth("deepseek-flash").reason, "probation");
    // 第 1 次好证据（探针）：仍在缓刑。
    recordModelFeedback("deepseek-flash", { ok: true, firstTokenMs: 1_000, source: "probe" });
    assert.equal(getModelHealth("deepseek-flash").reason, "probation");
    // 第 2 次好证据：恢复健康。
    clock += 60_000;
    recordModelFeedback("deepseek-flash", { ok: true, firstTokenMs: 1_000, source: "probe" });
    assert.equal(getModelHealth("deepseek-flash").healthy, true);
    assert.equal(resolveAutoModel({ hasImage: false }).model, "deepseek-flash");
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
    delete process.env.DB_PATH;
    delete process.env.WORKSPACE_ROOT;
  }
});

test("resolveAutoModel exclude honors in-turn fallback skips", async () => {
  process.env.WORKSPACE_BACKEND = "mastra";
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "model-health-excl-"));
  process.env.NODE_ENV = "test";
  process.env.DB_PATH = path.join(tempRoot, "test.db");
  process.env.WORKSPACE_ROOT = path.join(tempRoot, "workspaces");
  try {
    const { __resetModelHealthForTest, recordModelFeedback, resolveAutoModel } = await import("../src/services/model-health.js");
    __resetModelHealthForTest();
    recordModelFeedback("gpt-5.6-terra", { ok: true, firstTokenMs: 1_000, source: "probe" });
    recordModelFeedback("gpt-6-luna", { ok: true, firstTokenMs: 1_000, source: "probe" });
    // terra/gpt-5.6-luna/gpt-6-luna 已禁用（owner 2026-10-04、2026-12-14）：exclude
    // 是无操作，路由仍是国产链首 deepseek-flash。
    assert.equal(resolveAutoModel({ hasImage: false }).model, "deepseek-flash");
    assert.equal(resolveAutoModel({ hasImage: false, exclude: ["gpt-5.6-terra"] }).model, "deepseek-flash");
    assert.equal(resolveAutoModel({ hasImage: false, exclude: ["gpt-5.6-luna"] }).model, "deepseek-flash");
    assert.equal(resolveAutoModel({ hasImage: false, exclude: ["gpt-5.6-luna", "gpt-6-luna"] }).model, "deepseek-flash");
    assert.equal(resolveAutoModel({ hasImage: true }).model, "deepseek-flash");
    // 链上只剩 deepseek（GPT 出链 owner 2026-12-14）：排除它后仍兜底硬选链首。
    assert.equal(resolveAutoModel({ hasImage: true, exclude: ["deepseek-flash"] }).model, "deepseek-flash");
    // exclude 里带 glm/qwen 是无操作（已出链）；链尾兜底仍是链首 deepseek。
    assert.equal(resolveAutoModel({ hasImage: true, exclude: ["deepseek-flash", "glm-5.3-flash"] }).model, "deepseek-flash");
    assert.equal(resolveAutoModel({ hasImage: true, exclude: ["deepseek-flash", "gpt-6-luna"] }).model, "deepseek-flash");
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
    delete process.env.DB_PATH;
    delete process.env.WORKSPACE_ROOT;
  }
});

test("GPT auto routing requires that model's latest probe to be <=10s and recent", async () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "model-health-gpt-gate-"));
  process.env.NODE_ENV = "test";
  process.env.DB_PATH = path.join(tempRoot, "test.db");
  process.env.WORKSPACE_ROOT = path.join(tempRoot, "workspaces");
  try {
    let clock = 10_000_000;
    const {
      __resetModelHealthForTest,
      getGptProbeEligibility,
      recordModelFeedback,
      resolveAutoModel,
    } = await import("../src/services/model-health.js");
    __resetModelHealthForTest(() => clock);

    // Real calls, even fast ones, never unlock GPT automatic routing.
    recordModelFeedback("gpt-5.6-luna", { ok: true, firstTokenMs: 500 });
    assert.equal(getGptProbeEligibility("gpt-5.6-luna").reason, "missing");
    assert.equal(resolveAutoModel({ hasImage: false }).model, "deepseek-flash");

    // A terra probe must not unlock luna: only the exact model with the fast probe is unlocked
    // (terra itself stays out of the chain, owner 2026-09-29).
    recordModelFeedback("gpt-5.6-terra", { ok: true, firstTokenMs: 10_000, source: "probe" });
    assert.equal(getGptProbeEligibility("gpt-5.6-terra").eligible, true);
    assert.equal(resolveAutoModel({ hasImage: false }).model, "deepseek-flash");

    // 10 seconds is inclusive; a fast luna probe passes the gate (routing still lands
    // on the domestic chain head, GPT 已出链 owner 2026-10-04).
    recordModelFeedback("gpt-5.6-luna", { ok: true, firstTokenMs: 10_000, source: "probe" });
    assert.equal(getGptProbeEligibility("gpt-5.6-luna").eligible, true);
    assert.equal(resolveAutoModel({ hasImage: false }).model, "deepseek-flash");

    // A newer slow or failed probe immediately closes that model's gate.
    clock += 60_000;
    recordModelFeedback("gpt-5.6-luna", { ok: true, firstTokenMs: 10_001, source: "probe" });
    assert.equal(getGptProbeEligibility("gpt-5.6-luna").reason, "slow");
    assert.equal(resolveAutoModel({ hasImage: false }).model, "deepseek-flash");
    clock += 60_000;
    recordModelFeedback("gpt-5.6-luna", { ok: false, firstTokenMs: 100, source: "probe" });
    assert.equal(getGptProbeEligibility("gpt-5.6-luna").reason, "failed");

    // A fast probe expires after two hours, preventing stale evidence from unlocking GPT forever.
    recordModelFeedback("gpt-5.6-luna", { ok: true, firstTokenMs: 1_000, source: "probe" });
    clock += 2 * 60 * 60 * 1000 + 1;
    assert.equal(getGptProbeEligibility("gpt-5.6-luna").reason, "stale");
    assert.equal(resolveAutoModel({ hasImage: false }).model, "deepseek-flash");
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
    delete process.env.DB_PATH;
    delete process.env.WORKSPACE_ROOT;
  }
});

test("model catalog: GPT 系列出链并停用，自动链只剩 deepseek-flash (owner 2026-12-14)", async () => {
  const { AUTO_MODEL_CHAIN, IMAGE_AUTO_MODEL_CHAIN, MODEL_DESCRIPTIONS } = await import("../src/services/model-health.js");
  // terra 先禁用（owner 2026-09-29）：临时出册，恢复时双链 + 选择器 + Portal 默认值同步放回。
  assert.equal(MODEL_DESCRIPTIONS["gpt-5.6-terra"], undefined);
  assert.equal(MODEL_DESCRIPTIONS["gpt-5.6-luna"], undefined);
  assert.equal(MODEL_DESCRIPTIONS["gpt-5.6-sol"], undefined);
  assert.equal(MODEL_DESCRIPTIONS["gpt-5.5"], undefined);
  // GLM 临时停用（owner 2026-12-03）：出册 + 双链移除 + 运行时禁用。
  assert.equal(MODEL_DESCRIPTIONS["glm-5.3-flash"], undefined);
  const { DISABLED_MODELS, isModelDisabled } = await import("../src/services/model-health.js");
  assert.equal(isModelDisabled("glm-5.3-flash"), true);
  assert.equal(isModelDisabled("glm-5.3-flash-high"), true);
  // DeepSeek 4.1 统一合并（2026-09-10 二次裁决）：全系统只保留 deepseek-flash，
  // 旧 ID 全部出册。
  assert.equal(MODEL_DESCRIPTIONS["deepseek-flash"] !== undefined, true);
  assert.equal(MODEL_DESCRIPTIONS["deepseek-v4-flash-vision-exp"], undefined);
  // qwen3.8-flash 停用（owner 2026-12-03）：出册 + 双链移除 + 运行时禁用。
  assert.equal(MODEL_DESCRIPTIONS["qwen3.7-flash"], undefined);
  assert.equal(MODEL_DESCRIPTIONS["qwen3.8-flash"], undefined);
  assert.equal(isModelDisabled("qwen3.8-flash"), true);
  // GPT 系列出链（owner 2026-12-14）：gpt-6-luna 出册 + 双链移除 + 运行时禁用。
  assert.equal(MODEL_DESCRIPTIONS["gpt-6-luna"], undefined);
  assert.equal(isModelDisabled("gpt-6-luna"), true);
  assert.equal(MODEL_DESCRIPTIONS["doubao-seed-2-1-turbo-260628"] !== undefined, true);
  assert.equal(isModelDisabled("doubao-seed-2-1-turbo-260628"), true);
  for (const chain of [AUTO_MODEL_CHAIN, IMAGE_AUTO_MODEL_CHAIN]) {
    assert.equal(chain.some((entry) => isModelDisabled(entry.model)), false);
    // 自动链内不得有任何 GPT 模型。
    assert.equal(chain.some((entry) => entry.model.toLowerCase().startsWith("gpt-")), false);
  }
  // 双链同序，只有国产首选。
  assert.deepEqual(
    AUTO_MODEL_CHAIN.map((entry) => entry.model),
    ["deepseek-flash"],
  );
  assert.deepEqual(
    IMAGE_AUTO_MODEL_CHAIN.map((entry) => entry.model),
    ["deepseek-flash"],
  );
  assert.equal(DISABLED_MODELS.has("glm-5.3-flash"), true);
  assert.equal(DISABLED_MODELS.has("qwen3.8-flash"), true);
  assert.equal(DISABLED_MODELS.has("gpt-6-luna"), true);
});

test("model gateway default must not be a disabled or GPT model", async () => {
  const { createModelGateway } = await import("../src/mastra/model-gateway.js");
  const { isModelDisabled, AUTO_MODEL_CHAIN } = await import("../src/services/model-health.js");
  const { defaultModel } = createModelGateway({ env: {} });
  assert.equal(isModelDisabled(defaultModel), false);
  assert.equal(defaultModel.toLowerCase().startsWith("gpt-"), false);
  assert.equal(defaultModel, AUTO_MODEL_CHAIN[0]?.model);
});
