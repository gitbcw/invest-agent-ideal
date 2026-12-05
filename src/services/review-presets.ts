/**
 * 复盘方法的预置模板：给还没有复盘方法、也不知道怎么把做法讲清楚的用户一个起点。
 * 模板只是预置的契约（docs/preset-system-design.md）：系统不替用户决定投资口径，用户挑一个、
 * 可以随时改或不用。采用后与对话里起草的方法完全同构——冻结版本、绑定任务、按契约落库。
 */
import { sqlite } from "../db/index.js";
import type { ReviewMethodContract } from "./review-contract.js";
import { freezeReviewMethod, enableReviewMethodSchedule, type ReviewScope } from "./review-methods.js";
import { runAutomationTaskNow } from "./automation-runner.js";
import { MG_INDUSTRY_REVIEW_CONTRACT } from "./review-import.js";

export interface ReviewPreset {
  presetId: string;
  name: string;
  /** 适合谁。 */
  audience: string;
  contract: ReviewMethodContract;
}

const DAILY_HOLDINGS_CONTRACT: ReviewMethodContract = {
  schemaVersion: 1,
  name: "日复盘（持仓与自选）",
  scope: "每个交易日收盘后，逐一复盘当前持仓与自选股；只写有数据依据的判断，取不到的数据留空。",
  schedule: { frequency: "trading_days", time: "19:00" },
  items: [
    {
      itemId: "holdings", question: "每个持仓与自选股一行，填当日表现、当前判断与次日计划", shape: "table",
      table: {
        entityKey: ["name"], dateKey: "date", parent: null,
        columns: [
          { key: "name", label: "标的", type: "text", unit: null },
          { key: "kind", label: "持仓 / 自选", type: "text", unit: null },
          { key: "date", label: "日期", type: "text", unit: null },
          { key: "change", label: "当日涨跌幅", type: "number", unit: "%" },
          { key: "turnover_rate", label: "换手率", type: "number", unit: "%" },
          { key: "judgment", label: "当前判断", type: "text", unit: null },
          { key: "plan", label: "次日计划", type: "text", unit: null },
        ],
      },
      entries: null, conclusion: false, display: { component: "table" },
    },
    {
      itemId: "plans", question: "为持仓与自选股写下可检验的预案：什么情况算触发、什么情况算失效，之后的交易日复盘里回判", shape: "entries",
      table: null,
      entries: {
        fields: ["名称", "预案"],
        statuses: ["待触发", "已触发", "已失效"],
        hit: "已触发", miss: "已失效",
        verify: { when: "之后的每个交易日复盘", by: "对照当日行情，判断预案条件是否已经触发；条件已不可能满足的记已失效" },
        attachTo: "holdings",
      },
      conclusion: false, display: { component: "status_list" },
    },
    {
      itemId: "summary", question: "当日复盘结论，一段话；结尾写明当前行动状态（准备行动 / 继续观察 / 暂不处理）及触发条件与失效条件", shape: "text",
      table: null, entries: null, conclusion: true, display: { component: "text" },
    },
  ],
  unknowns: [],
};

export const REVIEW_PRESETS: ReviewPreset[] = [
  {
    presetId: "daily-holdings", name: DAILY_HOLDINGS_CONTRACT.name,
    audience: "主要看自己的持仓和自选股，想知道今天怎么样、明天怎么做",
    contract: DAILY_HOLDINGS_CONTRACT,
  },
  {
    presetId: "industry", name: MG_INDUSTRY_REVIEW_CONTRACT.name,
    audience: "看行业与资金动向，想追踪哪些行业在走强、之前的判断对不对",
    contract: MG_INDUSTRY_REVIEW_CONTRACT,
  },
];

export const REVIEW_PRESET_SOURCE = "preset";

export function listReviewPresets(): ReviewPreset[] {
  return REVIEW_PRESETS;
}

export function reviewPreset(presetId: string): ReviewPreset | null {
  return REVIEW_PRESETS.find((preset) => preset.presetId === presetId) ?? null;
}

/** 这个模板在本范围内是否已被采用过（按模板来源找，不按名字）。 */
export function adoptedReviewPreset(scope: ReviewScope, presetId: string): { methodId: string; taskId: string } | null {
  const row = sqlite.prepare(`
    SELECT m.method_id, m.task_id FROM review_methods m
    JOIN review_method_versions v ON v.version_id = m.current_version_id
    WHERE m.user_id = ? AND m.project_id = ? AND m.instance_id = ?
      AND json_extract(v.provenance_json, '$.source') = ? AND json_extract(v.provenance_json, '$.presetId') = ?
    ORDER BY m.created_at LIMIT 1`).get(scope.userId, scope.projectId, scope.instanceId, REVIEW_PRESET_SOURCE, presetId) as
    | { method_id: string; task_id: string | null }
    | undefined;
  return row?.method_id && row.task_id ? { methodId: row.method_id, taskId: row.task_id } : null;
}

/**
 * 采用模板：冻结为方法、启用定时运行，并立即跑第一次。同一模板重复采用返回已有方法，
 * 不重复建、也不改动它现在的定时状态。定时与立即运行都是用户在页面上点出来的动作，
 * scope 一律来自注册 connector。
 */
export async function adoptReviewPreset(scope: ReviewScope, presetId: string, requestId: string): Promise<{
  methodId: string; taskId: string; created: boolean; runId: string | null; runError: string | null;
}> {
  const preset = reviewPreset(presetId);
  if (!preset) throw new Error(`未知的复盘模板：${presetId}`);
  const existing = adoptedReviewPreset(scope, presetId);
  if (existing) return { ...existing, created: false, runId: null, runError: null };
  const frozen = await freezeReviewMethod(scope, { contract: preset.contract, provenance: { source: REVIEW_PRESET_SOURCE, presetId } });
  await enableReviewMethodSchedule(scope, frozen.methodId);
  let runId: string | null = null;
  let runError: string | null = null;
  try {
    const run = await runAutomationTaskNow({ scope, taskId: frozen.taskId, origin: "manual", idempotencyKey: `review-preset:${requestId}` });
    runId = run.run?.runId ?? null;
  } catch (error) {
    // 第一次运行没起来不影响方法本身：定时已启用，页面可以再点「立即复盘」。
    runError = (error as Error)?.message?.split(":").slice(1).join(":") || "第一次复盘没有启动";
  }
  return { methodId: frozen.methodId, taskId: frozen.taskId, created: frozen.created, runId, runError };
}
