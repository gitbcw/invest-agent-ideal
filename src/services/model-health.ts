import { sqlite } from "../db/index.js";
import { logger } from "../lib/logger.js";

/**
 * W1 自动模型路由（docs/open-work-items.md）。P1 范围：
 * - 文本链按 GPT 探针门禁后进入国产模型；图片链优先国产全模态模型。
 * - 健康状态来自真实调用反馈（trace 写入时的成败 + 首字延迟）。
 * - 降级防抖：连续 2 个坏证据才降级；P1 回升 = 30 分钟冷却后乐观重试
 *   （重试失败只需 1 个新坏证据即再次降级）。P2 引入小时探针后替换回升语义。
 * - GPT 自动路由有独立探针门禁：该模型自己的最新探针必须在有效期内且 <= 10 秒。
 * - 全链不健康时只在通过家族门禁的候选中按优先级硬选第 1 位。
 * - GPT 系列裁撤（owner 2026-08-26，同日二次修订）：sol 因上游持续首字超时禁用；
 *   terra + luna 可用，terra 优先级高于 luna。
 * - 文本链国产兜底换挡（owner 2026-08-27）：glm-5.3-flash 当日上线且上游
 *   网关已支持，顶替 vision-exp 的文本兜底位；vision-exp 降一位保留。
 * - 同日更正（owner）：glm-5.3-flash 是多模态模型。文本+图片双 ping 通过
 *   （网关实测图片认色正确），图片链同样顶替 vision-exp 为首选。
 * - 高峰计价成本裁决（owner 2026-09-02）：deepseek 峰时价（输入3/输出9）偏贵，
 *   qwen3.7-flash 单一价 0.6/2.4 提到 vision-exp 之前；doubao-seed-2-1-turbo
 *   官方价 3/15/0.6 全时段不低于 deepseek（输出贵 67%、缓存读贵 6 倍），
 *   维持在 deepseek 之后，仅作末位兜底。
 * - 豆包临时禁用（owner 2026-10-05）：生产工具型交互中作为末位兜底仍会重复完整
 *   工具轮并产生高额费用；保留历史计价与目录信息，但不参与新调用。
 * - DeepSeek 4.1 换挡（owner 2026-09-10）：上游 V4.1-Flash 以新 ID
 *   deepseek-flash 上线（全模态），顶替 vision-exp 的链内位置与计价档
 *   （峰2/8、闲1/4，工作日峰谷，较旧档整体更便宜）。
 * - 同日二次裁决（owner）：统一合并——上游 DeepSeek 只剩 deepseek-flash
 *   一个模型，本系统不再保留旧 ID 桥接位，链内仅 deepseek-flash；中转
 *   网关通道就位前它探针失败即降级跳过（glm/doubao 承接），就位后
 *   探针转绿自动恢复，无需发版。pro 同日从选择器下线（上游
 *   2026-09-14 12:00 退役该 ID）。
 * - qwen3.7-flash 下线（owner 2026-09-11）：文本/图片双链移除、选择器
 *   出册（9-9/9-10 行业复盘参数字符串化事故档，lenient 矫正只是止血）。
 * - qwen3.8-flash 回归（owner 2026-09-11 深夜）：上游开放替代档，网关
 *   探针 HTTP 200，顶回原 qwen 链位（glm 与 deepseek 之间）。3.7 维持
 *   出册不再使用。
 * - 同日深夜二次调整（owner）：deepseek 前置于 qwen3.8——首夜实测
 *   qwen3.8 在重载定时任务上空响应（MASTRA_EMPTY_RESPONSE，探针正常），
 *   deepseek 接管完成实际工作；峰时价差（deepseek 峰 2/8 vs qwen 0.8/2.7）
 *   让位于可靠性。qwen3.8 降为 deepseek 之后的次选。
 * - glm 容忍度放宽（owner 2026-09-18）：glm 国产通道稳定性可靠，偶发空响应/
 *   慢首字（如 9-18 一次空响应+一次 32.6s 首字连续触发降级）不应轻易退出链位
 *   ——坏证据阈值放宽到 3，其余模型维持 2。
 * - GPT-5.6 Terra/Luna 临时禁用（owner 2026-10-04）：文本/图片双链移除、
 *   选择器出册，并在运行时拒绝客户端显式选择。计价表保留条目供历史 trace 计价。
 * - 国产链首选换挡（owner 2026-10-17）：上游 DeepSeek V4.1-Flash-1017 快照
 *   上线（模型名 deepseek-flash 不变、价格不变），deepseek-flash 前置
 *   glm-5.3-flash 成为文本/图片双链国产首选；glm 降为次选承接降级。glm
 *   容忍度（阈值 3）与思考深度路由（glm 专属 -high 别名机制）不随链位调整。
 * - GLM 临时停用（owner 2026-12-03）：网关 GLM 系（glm-5.3-flash/-high）余额
 *   不足（上游 code 1113）并引发路由 429，文本/图片双链移除、选择器出册，运行
 *   时显式选择回落自动链；计价与容忍度条目保留，充值恢复后回链即可。思考深度
 *   路由与裁判固定用 glm-5.3-flash，但触发条件是回合落点为 glm——glm 出链后
 *   二者休眠，回链时自动恢复。
 * - qwen3.8 停用 + gpt-6-luna 入链（owner 2026-12-03）：qwen3.8-flash 出链、
 *   选择器出册（计价条目保留）；gpt-6-luna 顶替其次选链位，双链入位并注册
 *   选择器，走既有 GPT 探针门禁（最近 2h 内 ≤10s 快探针才可自动路由，探针
 *   每小时自动覆盖链内模型）。官方牌价 $0.10/$0.50（gpt-5.6-luna 的一半）。
 */

export interface AutoChainEntry {
  model: string;
  /** 仅作为能力兜底档（true = 仅图片轮可选）。 */
  imageTier?: boolean;
  /** 纯文本模型（true = 图片轮不可选）。当前链内无纯文本模型。 */
  textOnly?: boolean;
}

/** 当前生产端不可用的模型。历史 trace/计价仍保留，但不得进入路由或新调用。 */
export const DISABLED_MODELS = new Set([
  "gpt-5.6-terra",
  "gpt-5.6-luna",
  "doubao-seed-2-1-turbo-260628",
  // GLM 临时停用（owner 2026-12-03）：网关余额不足；含思考深度别名 -high
  "glm-5.3-flash",
  "glm-5.3-flash-high",
  // qwen3.8 停用（owner 2026-12-03）：gpt-6-luna 递补其次选链位
  "qwen3.8-flash",
]);

export function isModelDisabled(model: string | undefined): boolean {
  return typeof model === "string" && DISABLED_MODELS.has(model.trim().toLowerCase());
}

export const AUTO_MODEL_CHAIN: AutoChainEntry[] = [
  { model: "deepseek-flash" },
  { model: "gpt-6-luna" },
  { model: "doubao-seed-2-1-turbo-260628" },
];

/** 图片优先使用国产全模态模型；GPT 仅作为通过探针门禁后的后备。
 * deepseek-flash 双链首选（owner 2026-10-17，V4.1-Flash-1017 快照，全模态）；
 * glm 临时停用后 qwen3.8 递补次选（owner 2026-12-03）；同日 qwen3.8 停用，
 * gpt-6-luna 递补次选（探针门禁失败自动跳过，不阻塞国产链）。 */
export const IMAGE_AUTO_MODEL_CHAIN: AutoChainEntry[] = [
  { model: "deepseek-flash" },
  { model: "gpt-6-luna" },
  { model: "doubao-seed-2-1-turbo-260628" },
];

/** UI 展示用的一句话定位说明（W2）。不在此列的模型不进入选择器。
 * deepseek 4.1 统一合并（owner 2026-09-10 二次裁决）：全系统只保留
 * deepseek-flash 一个 DeepSeek 模型，旧 ID 全部出册。
 * qwen3.7-flash 出册（owner 2026-09-11）；qwen3.8-flash 同日深夜回归
 * 顶替其链位。GPT-5.6 Terra/Luna 临时禁用（owner 2026-10-04，见文件头注）。 */
export const MODEL_DESCRIPTIONS: Record<string, string> = {
  "deepseek-flash": "DeepSeek V4.1 Flash 全模态档，支持图片理解与工具调用，国产首选",
  "gpt-6-luna": "GPT-6 轻量档，自动路由需通过探针门禁",
  "doubao-seed-2-1-turbo-260628": "全模态档，支持图片理解与工具调用",
};

const WINDOW_MS = 30 * 60 * 1000;
const SLOW_FIRST_TOKEN_MS = 30_000;
const GPT_PROBE_MAX_LATENCY_MS = 10_000;
// 探针每小时运行；两小时有效期允许一次短暂调度延后，但不会长期沿用旧快证据。
const GPT_PROBE_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const MAX_ERROR_RATE = 0.2;
const DEGRADE_EVIDENCES = 2;
/** 按模型前缀差异化的降级坏证据阈值（owner 2026-09-18：glm 放宽到 3，见文件头）。 */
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
 * 流/空错导致模型反复调用）不是模型上游健康证据，计入会把健康模型误降级
 * （11-04 晚 glm 被「27 次取数收尾」打冷却 16 小时即此机制）。上游连接失败/
 * 空响应/超时/未知错误保持计入——未知失败默认归因模型，宁降级不漏检。
 */
const NON_MODEL_FAILURE_MARKERS = ["task_cancelled", "mastra_turn_busy", "mastra_step_budget_force_final"] as const;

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

export interface ModelHealthView {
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
  return sorted[Math.floor(sorted.length / 2)];
}

export interface AutoRouteResult {
  model: string;
  skipped: Array<{ model: string; reason: ModelHealthView["reason"] | "gpt-probe-required" }>;
}

export interface GptProbeEligibility {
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

/** 候选链解析：图片优先国产全模态，文本保留 GPT 探针门禁后的质量优先链。 */
export function resolveAutoModel(input: { hasImage: boolean; exclude?: string[] }): AutoRouteResult {
  const chain = autoChainFor(input);
  const excluded = new Set(input.exclude ?? []);
  const capable = chain
    .filter((entry) => (input.hasImage ? entry.textOnly !== true : entry.imageTier !== true))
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
  return {
    model: usable[0]?.model
      ?? capable.find((entry) => !isGptModel(entry.model))?.model
      ?? chain.find((entry) => !isGptModel(entry.model))?.model
      ?? chain[0]?.model
      ?? AUTO_MODEL_CHAIN[0].model,
    skipped,
  };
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
