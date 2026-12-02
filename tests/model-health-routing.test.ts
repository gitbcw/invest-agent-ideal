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

    // GPT 系列裁撤（2026-08-26 二次修订）+ terra 先禁用（owner 2026-09-29）：
    // luna 是链内唯一 GPT 档，需要 <=10s 探针；terra 即使探针良好也不再入链。
    recordModelFeedback("gpt-5.6-terra", { ok: true, firstTokenMs: 9_000, source: "probe" });
    recordModelFeedback("gpt-5.6-luna", { ok: true, firstTokenMs: 9_000, source: "probe" });
    assert.equal(resolveAutoModel({ hasImage: false }).model, "deepseek-flash");
    assert.equal(resolveAutoModel({ hasImage: true }).model, "deepseek-flash");

    // 单次慢证据不降级（防抖：需要连续 2 个）。
    recordModelFeedback("gpt-5.6-luna", { ok: true, firstTokenMs: 45_000 });
    assert.equal(getModelHealth("gpt-5.6-luna").healthy, true);
    assert.equal(resolveAutoModel({ hasImage: false }).model, "deepseek-flash");

    // luna 两个慢证据降级后，路由直接进国产链（terra 已出链，2026-09-29）。
    clock += 60_000;
    recordModelFeedback("gpt-5.6-luna", { ok: true, firstTokenMs: 45_000 });
    assert.equal(getModelHealth("gpt-5.6-luna").healthy, false);
    assert.equal(resolveAutoModel({ hasImage: false }).model, "deepseek-flash");
    assert.equal(resolveAutoModel({ hasImage: true }).model, "deepseek-flash");

    // 国产链逐级降级：deepseek-flash → qwen3.8-flash（GLM 临时停用 owner
    // 2026-12-03 网关余额不足出链；豆包已临时禁用）。glm 的容忍度条目保留，
    // 但链内已无其档位，坏证据不再影响路由。
    clock += 60_000;
    recordModelFeedback("deepseek-flash", { ok: false });
    clock += 60_000;
    recordModelFeedback("deepseek-flash", { ok: false });
    assert.equal(getModelHealth("deepseek-flash").healthy, false);
    assert.equal(resolveAutoModel({ hasImage: false }).model, "qwen3.8-flash");
    assert.equal(resolveAutoModel({ hasImage: true }).model, "qwen3.8-flash");
    clock += 60_000;
    recordModelFeedback("qwen3.8-flash", { ok: false });
    clock += 60_000;
    recordModelFeedback("qwen3.8-flash", { ok: false });
    assert.equal(resolveAutoModel({ hasImage: false }).model, "deepseek-flash");

    // 全链降级时按优先级硬选链首（deepseek，GPT 已出链）。
    clock += 60_000;
    assert.equal(resolveAutoModel({ hasImage: false }).model, "deepseek-flash");

    // P2 缓刑恢复语义：冷却期满后不立即恢复，需连续 2 次好证据（探针或真实调用）。
    __resetModelHealthForTest(() => clock);
    recordModelFeedback("gpt-5.6-luna", { ok: true, firstTokenMs: 1_000, source: "probe" });
    clock += 60_000;
    recordModelFeedback("gpt-5.6-luna", { ok: true, firstTokenMs: 45_000 });
    clock += 60_000;
    recordModelFeedback("gpt-5.6-luna", { ok: true, firstTokenMs: 45_000 });
    assert.equal(resolveAutoModel({ hasImage: false }).model, "deepseek-flash");
    clock += 31 * 60 * 1000;
    // 冷却期满：仍处缓刑，不回到链首。
    assert.equal(resolveAutoModel({ hasImage: false }).model, "deepseek-flash");
    // 第 1 次好证据（探针）：仍在缓刑。
    recordModelFeedback("gpt-5.6-luna", { ok: true, firstTokenMs: 1_000, source: "probe" });
    assert.equal(resolveAutoModel({ hasImage: false }).model, "deepseek-flash");
    // 第 2 次好证据：恢复健康，回到链首。
    clock += 60_000;
    recordModelFeedback("gpt-5.6-luna", { ok: true, firstTokenMs: 1_000, source: "probe" });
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
    recordModelFeedback("gpt-5.6-luna", { ok: true, firstTokenMs: 1_000, source: "probe" });
    // terra/luna 已出链（owner 2026-10-04）：exclude 是无操作，路由仍是国产链首 deepseek-flash。
    assert.equal(resolveAutoModel({ hasImage: false }).model, "deepseek-flash");
    assert.equal(resolveAutoModel({ hasImage: false, exclude: ["gpt-5.6-terra"] }).model, "deepseek-flash");
    assert.equal(resolveAutoModel({ hasImage: false, exclude: ["gpt-5.6-luna"] }).model, "deepseek-flash");
    assert.equal(resolveAutoModel({ hasImage: false, exclude: ["gpt-5.6-luna", "deepseek-flash"] }).model, "qwen3.8-flash");
    assert.equal(resolveAutoModel({ hasImage: true }).model, "deepseek-flash");
    assert.equal(resolveAutoModel({ hasImage: true, exclude: ["deepseek-flash"] }).model, "qwen3.8-flash");
    // exclude 里带 glm 是无操作（已出链）；链尾兜底仍是链首 deepseek。
    assert.equal(resolveAutoModel({ hasImage: true, exclude: ["deepseek-flash", "glm-5.3-flash"] }).model, "qwen3.8-flash");
    assert.equal(resolveAutoModel({ hasImage: true, exclude: ["deepseek-flash", "qwen3.8-flash"] }).model, "deepseek-flash");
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

test("model catalog keeps luna as the only GPT tier; terra/sol/5.5 stay disabled (owner 2026-09-29)", async () => {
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
  // qwen3.7-flash 下线（owner 2026-09-11）：出册不再使用；同日深夜上游开放
  // qwen3.8-flash（探针 HTTP 200）顶回原链位。
  assert.equal(MODEL_DESCRIPTIONS["qwen3.7-flash"], undefined);
  assert.equal(MODEL_DESCRIPTIONS["qwen3.8-flash"] !== undefined, true);
  assert.equal(MODEL_DESCRIPTIONS["doubao-seed-2-1-turbo-260628"] !== undefined, true);
  // GLM 临时停用（owner 2026-12-03）后双链同序：deepseek → qwen3.8（豆包禁用在册）。
  assert.deepEqual(
    AUTO_MODEL_CHAIN.map((entry) => entry.model),
    ["deepseek-flash", "qwen3.8-flash", "doubao-seed-2-1-turbo-260628"],
  );
  assert.deepEqual(
    IMAGE_AUTO_MODEL_CHAIN.map((entry) => entry.model),
    ["deepseek-flash", "qwen3.8-flash", "doubao-seed-2-1-turbo-260628"],
  );
  assert.equal(DISABLED_MODELS.has("glm-5.3-flash"), true);
});
