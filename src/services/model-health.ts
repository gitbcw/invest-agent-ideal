import { sqlite } from "../db/index.js";
import { logger } from "../lib/logger.js";

/**
 * 自动模型路由。链位变更记录见 docs/open-work-items.md 的「链位变更记录」。
 * - 健康状态来自真实调用反馈（trace 写入时的成败 + 首字延迟）。
 * - 降级防抖：连续 2 个坏证据才降级；glm 系放宽到 3 个。回升 = 30 分钟冷却后乐观重试
 *   （重试失败只需 1 个新坏证据即再次降级）。
 * - GPT 自动路由有独立探针门禁：该模型自己的最新探针必须在有效期内且 <= 10 秒。
 * - 全链不健康时只在通过家族门禁的候选中按优先级硬选第 1 位。
 * - 思考深度路由与裁判固定用 glm-5.3-flash，该模型停用期间路由不调用裁判。
 */

 interface AutoChainEntry {
  model: string;
}

/** 当前生产端不可用的模型；历史 trace/计价仍保留。 */
export const DISABLED_MODELS = new Set([
  "gpt-5.6-terra",
  "gpt-5.6-luna",
  "gpt-6-luna",
  "doubao-seed-2-1-turbo-260628",
  // 含思考深度别名 -high
  "glm-5.3-flash",
  "glm-5.3-flash-high",
  "qwen3.8-flash",
]);

export function isModelDisabled(model: string | undefined): boolean {
  return typeof model === "string" && DISABLED_MODELS.has(model.trim().toLowerCase());
}

// 2026-12-14 owner 裁决：GPT 系列在生产网关不可用（gpt-6-luna 对当前分组
// model_not_found），双链出链。链上只剩国产模型；后续入链的 GPT 仍走探针门禁。
export const AUTO_MODEL_CHAIN: AutoChainEntry[] = [
  { model: "deepseek-flash" },
];

/** 图片轮优先国产全模态模型。 */
export const IMAGE_AUTO_MODEL_CHAIN: AutoChainEntry[] = [
  { model: "deepseek-flash" },
];

/** UI 展示用的一句话定位说明。 */
export const MODEL_DESCRIPTIONS: Record<string, string> = {
  "deepseek-flash": "DeepSeek V4.1 Flash 全模态档，支持图片理解与工具调用，国产首选",
  "doubao-seed-2-1-turbo-260628": "全模态档，支持图片理解与工具调用",
};

const WINDOW_MS = 30 * 60 * 1000;
const SLOW_FIRST_TOKEN_MS = 30_000;
const GPT_PROBE_MAX_LATENCY_MS = 10_000;
// 探针每小时运行；两小时有效期允许一次短暂调度延后，但不会长期沿用旧快证据。
const GPT_PROBE_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const MAX_ERROR_RATE = 0.2;
const DEGRADE_EVIDENCES = 2;
/** 按模型前缀差异化的降级坏证据阈值：glm 放宽到 3。 */
const DEGRADE_EVIDENCES_BY_PREFIX: Array<[prefix: string, evidences: number]> = [["glm-", 3]];
const RECOVERY_COOLDOWN_MS = 30 * 60 * 1000;
const PROBATION_GOOD_EVIDENCES = 2;
const MAX_EVENTS_PER_MODEL = 50;
const SETTINGS_KEY = "model_health_state";

interface FeedbackEvent {
  at: number;
  ok: boolean;
  firstTokenMs?: number;
  source?: "turn" | "probe";
}

interface ModelState {
  events: FeedbackEvent[];
  consecutiveBad: number;
  degradedAt?: number;
  /** 冷却期满后的缓刑期：连续 2 次好探针（或好真实调用）才恢复健康。 */
  probation?: number;
}

const states = new Map<string, ModelState>();
let loaded = false;
let nowFn: () => number = Date.now;

/** 测试钩子：重置内存态并注入时钟。 */
export function __resetModelHealthForTest(now?: () => number): void {
  states.clear();
  // 测试隔离：置 loaded=true 阻止从（可能残留的）旧库快照回灌状态。
  loaded = true;
  nowFn = now ?? Date.now;
}

function loadSnapshot(): void {
  if (loaded) return;
  loaded = true;
  try {
    const row = sqlite.prepare("SELECT value FROM settings WHERE key = ?").get(SETTINGS_KEY) as { value: string } | undefined;
    if (!row?.value) return;
    const parsed = JSON.parse(row.value) as Record<string, { events?: FeedbackEvent[]; consecutiveBad?: number; degradedAt?: number; probation?: number }>;
    for (const [model, saved] of Object.entries(parsed)) {
      if (!Array.isArray(saved.events)) continue;
      states.set(model, {
        events: saved.events.filter((event) => event && typeof event.at === "number").slice(-MAX_EVENTS_PER_MODEL),
        consecutiveBad: Number.isFinite(saved.consecutiveBad) ? Number(saved.consecutiveBad) : 0,
        ...(typeof saved.degradedAt === "number" ? { degradedAt: saved.degradedAt } : {}),
        ...(typeof saved.probation === "number" ? { probation: saved.probation } : {}),
      });
    }
  } catch (error) {
    logger.warn(`model-health snapshot load failed: ${(error as Error).message}`);
  }
}

function persistSnapshot(): void {
  try {
    const snapshot: Record<string, Partial<ModelState>> = {};
    for (const [model, state] of states.entries()) {
      // 只保留窗口内事件，避免快照无限增长。
      const cutoff = nowFn() - Math.max(WINDOW_MS, GPT_PROBE_MAX_AGE_MS);
      const events = state.events.filter((event) => event.at >= cutoff);
      snapshot[model] = { events, consecutiveBad: state.consecutiveBad, ...(state.degradedAt !== undefined ? { degradedAt: state.degradedAt } : {}), ...(state.probation !== undefined ? { probation: state.probation } : {}) };
    }
    sqlite.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(SETTINGS_KEY, JSON.stringify(snapshot));
  } catch (error) {
    logger.warn(`model-health snapshot persist failed: ${(error as Error).message}`);
  }
}

function stateFor(model: string): ModelState {
  loadSnapshot();
  let state = states.get(model);
  if (!state) {
    state = { events: [], consecutiveBad: 0 };
    states.set(model, state);
  }
  return state;
}

function isBadEvidence(ok: boolean, firstTokenMs?: number): boolean {
  if (!ok) return true;
  return firstTokenMs !== undefined && firstTokenMs > SLOW_FIRST_TOKEN_MS;
}

/**
 * 失败归因过滤（2026-11-05 微信 5 分钟事故复盘）：回合失败记模型坏证据前先过
 * 本判定。TASK_CANCELLED（用户取消/执行预算截止）、MASTRA_TURN_BUSY（会话并发
 * 锁）与 MASTRA_STEP_BUDGET_FORCE_FINAL（工具预算强制收尾——多为行情取数侧限
 * 流/空错导致模型反复调用），以及 AGENT_SPACE_*（装配、授权、状态迁移的规则
 * 拒绝，发生在模型调用之外）不是模型上游健康证据，计入会把健康模型误降级。
 * 上游连接失败/空响应/超时/未知错误保持计入——未知失败默认归因模型，宁降级不漏检。
 */
const NON_MODEL_FAILURE_MARKERS = ["task_cancelled", "mastra_turn_busy", "mastra_step_budget_force_final", "agent_space_"] as const;

export function isModelAttributableFailure(errorMessage: string | undefined): boolean {
  if (!errorMessage) return true;
  const lowered = errorMessage.toLowerCase();
  return !NON_MODEL_FAILURE_MARKERS.some((marker) => lowered.includes(marker));
}

function degradeEvidencesFor(model: string): number {
  const lowered = model.toLowerCase();
  const override = DEGRADE_EVIDENCES_BY_PREFIX.find(([prefix]) => lowered.startsWith(prefix));
  return override ? override[1] : DEGRADE_EVIDENCES;
}

/** 每轮 trace 写入后的反馈入口：成败 + 首字延迟。 */
export function recordModelFeedback(model: string | undefined, input: { ok: boolean; firstTokenMs?: number; source?: "turn" | "probe" }): void {
  if (!model) return;
  const state = stateFor(model);
  const now = nowFn();
  state.events.push({
    at: now,
    ok: input.ok,
    ...(input.firstTokenMs !== undefined ? { firstTokenMs: Math.round(input.firstTokenMs) } : {}),
    source: input.source ?? "turn",
  });
  if (state.events.length > MAX_EVENTS_PER_MODEL) state.events.splice(0, state.events.length - MAX_EVENTS_PER_MODEL);
  if (isBadEvidence(input.ok, input.firstTokenMs)) {
    state.consecutiveBad += 1;
    if (state.consecutiveBad >= degradeEvidencesFor(model) && state.degradedAt === undefined) {
      state.degradedAt = now;
      logger.info(`模型降级 model=${model} consecutiveBad=${state.consecutiveBad}（冷却 ${Math.round(RECOVERY_COOLDOWN_MS / 60000)} 分钟后乐观重试）`);
    }
  } else {
    state.consecutiveBad = 0;
    if (state.probation !== undefined) {
      state.probation += 1;
      if (state.probation >= PROBATION_GOOD_EVIDENCES) {
        delete state.probation;
        logger.info(`模型恢复 model=${model}（缓刑期内连续 ${PROBATION_GOOD_EVIDENCES} 次好证据）`);
      }
    }
  }
  persistSnapshot();
}

 interface ModelHealthView {
  model: string;
  healthy: boolean;
  inChain: boolean;
  reason: "no-data" | "degraded" | "probation" | "cooldown-retry" | "window-ok" | "window-bad";
  recentCalls: number;
  errorRate: number;
  p50FirstTokenMs: number | null;
  degradedAgoMs: number | null;
}

export function getModelHealth(model: string): ModelHealthView {
  const state = stateFor(model);
  const now = nowFn();
  const cutoff = now - WINDOW_MS;
  const events = state.events.filter((event) => event.at >= cutoff);
  const inChain = [...AUTO_MODEL_CHAIN, ...IMAGE_AUTO_MODEL_CHAIN].some((entry) => entry.model === model);
  const base = {
    model,
    inChain,
    recentCalls: events.length,
    degradedAgoMs: state.degradedAt !== undefined ? now - state.degradedAt : null,
  };
  if (state.degradedAt !== undefined) {
    if (now - state.degradedAt >= RECOVERY_COOLDOWN_MS) {
      // 冷却期满进入缓刑：不再计时降级，但需要连续 2 次好证据（探针或真实调用）才恢复。
      state.degradedAt = undefined;
      state.probation = state.probation ?? 0;
      persistSnapshot();
    } else {
      return { ...base, healthy: false, reason: "degraded", errorRate: events.length ? events.filter((event) => !event.ok).length / events.length : 0, p50FirstTokenMs: p50(events) };
    }
  }
  if (state.probation !== undefined) {
    if (state.probation >= PROBATION_GOOD_EVIDENCES) {
      delete state.probation;
      state.consecutiveBad = 0;
      persistSnapshot();
    } else {
      return { ...base, healthy: false, reason: "probation", errorRate: events.length ? events.filter((event) => !event.ok).length / events.length : 0, p50FirstTokenMs: p50(events) };
    }
  }
  if (events.length === 0) return { ...base, healthy: true, reason: "no-data", errorRate: 0, p50FirstTokenMs: null };
  // 健康判定只由降级状态（连续坏证据 + 防抖）决定；窗口统计仅供展示与诊断，
  // 不绕过防抖单独立判——否则单次慢调用就会触发降级抖动。
  const errorRate = events.filter((event) => !event.ok).length / events.length;
  return { ...base, healthy: true, reason: "window-ok", errorRate, p50FirstTokenMs: p50(events) };
}

function p50(events: FeedbackEvent[]): number | null {
  const values = events.map((event) => event.firstTokenMs).filter((value): value is number => typeof value === "number");
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? null;
}

 interface AutoRouteResult {
  model: string;
  skipped: Array<{ model: string; reason: ModelHealthView["reason"] | "gpt-probe-required" }>;
}

 interface GptProbeEligibility {
  eligible: boolean;
  latestProbeAt: number | null;
  latestProbeLatencyMs: number | null;
  reason: "not-gpt" | "missing" | "stale" | "failed" | "slow" | "fast";
}

function isGptModel(model: string): boolean {
  return model.toLowerCase().startsWith("gpt-");
}

function autoChainFor(input: { hasImage: boolean }): AutoChainEntry[] {
  const chain = input.hasImage ? IMAGE_AUTO_MODEL_CHAIN : AUTO_MODEL_CHAIN;
  const preferred = process.env.INVEST_AGENT_AUTO_PREFERRED_MODEL?.trim();
  return preferred && chain.some((entry) => entry.model === preferred)
    ? [...chain.filter((entry) => entry.model === preferred), ...chain.filter((entry) => entry.model !== preferred)]
    : chain;
}

/** GPT models are never auto-routed without a recent <=10s probe for that exact model. */
export function getGptProbeEligibility(model: string): GptProbeEligibility {
  if (!isGptModel(model)) {
    return { eligible: true, latestProbeAt: null, latestProbeLatencyMs: null, reason: "not-gpt" };
  }
  const latest = [...stateFor(model).events].reverse().find((event) => event.source === "probe");
  if (!latest) return { eligible: false, latestProbeAt: null, latestProbeLatencyMs: null, reason: "missing" };
  const latency = typeof latest.firstTokenMs === "number" ? latest.firstTokenMs : null;
  const base = { latestProbeAt: latest.at, latestProbeLatencyMs: latency };
  if (nowFn() - latest.at > GPT_PROBE_MAX_AGE_MS) return { eligible: false, ...base, reason: "stale" };
  if (!latest.ok) return { eligible: false, ...base, reason: "failed" };
  if (latency === null || latency > GPT_PROBE_MAX_LATENCY_MS) return { eligible: false, ...base, reason: "slow" };
  return { eligible: true, ...base, reason: "fast" };
}

/** 候选链解析：按链位顺序取第一个健康模型；GPT 需先过探针门禁。 */
export function resolveAutoModel(input: { hasImage: boolean; exclude?: string[] }): AutoRouteResult {
  const chain = autoChainFor(input);
  const excluded = new Set(input.exclude ?? []);
  const capable = chain
    .filter((entry) => !excluded.has(entry.model))
    .filter((entry) => !isModelDisabled(entry.model));
  const skipped: AutoRouteResult["skipped"] = [];
  const usable = capable.filter((entry) => {
    if (getGptProbeEligibility(entry.model).eligible) return true;
    skipped.push({ model: entry.model, reason: "gpt-probe-required" });
    return false;
  });
  for (const entry of usable) {
    const health = getModelHealth(entry.model);
    if (health.healthy) return { model: entry.model, skipped };
    skipped.push({ model: entry.model, reason: health.reason });
  }
  const fallbackModel = usable[0]?.model
    ?? capable.find((entry) => !isGptModel(entry.model))?.model
    ?? chain.find((entry) => !isGptModel(entry.model))?.model
    ?? chain[0]?.model
    ?? AUTO_MODEL_CHAIN[0]?.model;
  // 基础链也被清空时没有任何可路由的模型：明确报错，不返回空模型名。
  if (fallbackModel === undefined) throw new Error("model-health: auto model chain is empty");
  return { model: fallbackModel, skipped };
}

/** W1-P2 小时探针：对候选链模型发最小补全，测响应时延（近似首字）。
 *  结果走同一反馈通道；为降级后没有流量的模型提供恢复依据。 */
export async function runModelProbes(env: NodeJS.ProcessEnv = process.env): Promise<Array<{ model: string; ok: boolean; latencyMs?: number }>> {
  const baseUrl = (env.MASTRA_GATEWAY_BASE_URL ?? env.GATEWAY_BASE_URL ?? env.OPENAI_BASE_URL ?? "").replace(/\/$/, "");
  const apiKey = env.MASTRA_GATEWAY_API_KEY ?? env.GATEWAY_API_KEY ?? env.OPENAI_API_KEY ?? "";
  const results: Array<{ model: string; ok: boolean; latencyMs?: number }> = [];
  if (!baseUrl || !apiKey) {
    logger.warn("模型探针未运行：网关地址或密钥未配置");
    return results;
  }
  const probeChain = [...new Map([...AUTO_MODEL_CHAIN, ...IMAGE_AUTO_MODEL_CHAIN].map((entry) => [entry.model, entry])).values()];
  for (const entry of probeChain) {
    const startedAt = Date.now();
    let ok = false;
    let latencyMs: number | undefined;
    try {
      const controller = new AbortController();
      const probeTimeoutMs = isGptModel(entry.model) ? GPT_PROBE_MAX_LATENCY_MS : 20_000;
      const timer = setTimeout(() => controller.abort(), probeTimeoutMs);
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model: entry.model, messages: [{ role: "user", content: "ping" }], max_tokens: 1, stream: false }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      latencyMs = Date.now() - startedAt;
      ok = response.ok;
      if (!ok) logger.warn(`模型探针失败 model=${entry.model} status=${response.status}`);
    } catch (error) {
      logger.warn(`模型探针异常 model=${entry.model}: ${(error as Error).message}`);
    }
    recordModelFeedback(entry.model, { ok, ...(latencyMs !== undefined ? { firstTokenMs: latencyMs } : {}), source: "probe" });
    results.push({ model: entry.model, ok, ...(latencyMs !== undefined ? { latencyMs } : {}) });
  }
  return results;
}

/** models.state 展示视图（connector 命令 / 平台管理端用）。 */
export function modelRoutingSnapshot() {
  const catalog = [...new Map([...AUTO_MODEL_CHAIN, ...IMAGE_AUTO_MODEL_CHAIN].map((entry) => [entry.model, entry])).values()];
  return {
    chain: catalog.map((entry) => ({
      ...entry,
      health: getModelHealth(entry.model),
      gptProbeEligibility: getGptProbeEligibility(entry.model),
    })),
    descriptions: MODEL_DESCRIPTIONS,
    thresholds: {
      slowFirstTokenMs: SLOW_FIRST_TOKEN_MS,
      gptProbeMaxLatencyMs: GPT_PROBE_MAX_LATENCY_MS,
      gptProbeMaxAgeMs: GPT_PROBE_MAX_AGE_MS,
      windowMs: WINDOW_MS,
      maxErrorRate: MAX_ERROR_RATE,
      degradeEvidences: DEGRADE_EVIDENCES,
      recoveryCooldownMs: RECOVERY_COOLDOWN_MS,
    },
  };
}
