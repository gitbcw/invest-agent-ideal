/**
 * 选股方案参数（2026-12-04 用户裁决）：选股页只配置上下文，选股由 Agent 执行。
 * 方案就是一个任务名以「选股」开头的自动化任务；参数存在任务指令的首行标记里，
 * 不新增数据库字段。运行时按任务名前缀给这类任务的运行配量化筛选工具（src/services/screen-scheme.ts）。
 */

/** 选股方案 = 任务名以此开头的自动化任务；运行时侧的同一约定见 src/services/screen-scheme.ts。 */
export const SCREEN_TASK_NAME_PREFIX = "选股";

export type ScreenScope = "watchlist" | "holding" | "industry" | "custom";
export type ScreenDepth = "facts" | "verdict";

export interface ScreenSchemeParams {
  v: 1;
  /** 方案名，不含「选股 ·」前缀。 */
  title: string;
  scope: ScreenScope;
  /** scope 为 industry / custom 时的范围说明。 */
  scopeText: string;
  /** 条件依据，例如「主策略；排除 ST」。投资口径由用户决定，这里只是原话。 */
  basis: string;
  /** 候选数量上限；0 表示不限。 */
  limit: 0 | 3 | 5 | 10;
  depth: ScreenDepth;
  /** manual：只在页面手动运行；daily：每个交易日收盘后自动运行。 */
  schedule: "manual" | "daily";
  time: string;
}

export const SCREEN_PARAMS_MARKER = "【选股参数】";
export const SCREEN_OUTPUT = { mode: "create", format: "xlsx", fileName: "选股结果.xlsx" } as const;

export const SCREEN_SCOPE_LABEL: Record<ScreenScope, string> = {
  watchlist: "我的自选", holding: "我的持仓", industry: "指定行业或概念", custom: "我来描述范围",
};
export const SCREEN_DEPTH_LABEL: Record<ScreenDepth, string> = {
  facts: "只列事实", verdict: "逐只给结论和下一步条件",
};

export const DEFAULT_SCREEN_PARAMS: ScreenSchemeParams = {
  v: 1, title: "按策略条件", scope: "watchlist", scopeText: "", basis: "主策略", limit: 5, depth: "facts", schedule: "manual", time: "15:30",
};

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/** 从指令首行读回参数；没有标记或解析失败返回 null（例如旧模板建的方案）。 */
export function readScreenParams(instruction: string | null | undefined): ScreenSchemeParams | null {
  if (!instruction?.startsWith(SCREEN_PARAMS_MARKER)) return null;
  try {
    const raw = JSON.parse(instruction.slice(SCREEN_PARAMS_MARKER.length).split("\n", 1)[0]) as Partial<ScreenSchemeParams> | null;
    if (!raw || raw.v !== 1) return null;
    const scope: ScreenScope = raw.scope === "holding" || raw.scope === "industry" || raw.scope === "custom" ? raw.scope : "watchlist";
    const title = text(raw.title, 40) || DEFAULT_SCREEN_PARAMS.title;
    return {
      v: 1,
      title,
      scope,
      scopeText: text(raw.scopeText, 200),
      basis: text(raw.basis, 500) || DEFAULT_SCREEN_PARAMS.basis,
      limit: raw.limit === 3 || raw.limit === 5 || raw.limit === 10 ? raw.limit : 0,
      depth: raw.depth === "verdict" ? "verdict" : "facts",
      schedule: raw.schedule === "daily" ? "daily" : "manual",
      time: /^\d{2}:\d{2}$/.test(raw.time ?? "") ? (raw.time as string) : "15:30",
    };
  } catch {
    return null;
  }
}

function scopeClause(params: ScreenSchemeParams): string {
  if (params.scope === "watchlist") return "我的自选股";
  if (params.scope === "holding") return "我的持仓";
  return params.scopeText || "范围未写明，先问我";
}

/** 由参数生成给 Agent 的指令：首行是参数标记，正文是上下文与产出要求。 */
export function buildScreenInstruction(params: ScreenSchemeParams): string {
  const head = JSON.stringify(params);
  return [
    `${SCREEN_PARAMS_MARKER}${head}`,
    "",
    `你在执行选股方案「${params.title}」。选股由你完成：下面是用户设定的上下文，条件里的投资口径以用户的策略为准，不要替用户新增口径。`,
    `范围：${scopeClause(params)}`,
    `条件依据：${params.basis}`,
    `候选数量：${params.limit ? `最多 ${params.limit} 只` : "不限"}`,
    `复核深度：${params.depth === "verdict" ? "对每只候选给出结论和下一步条件，并说明依据" : "只列事实与命中规则，不下结论"}`,
    "工具：先用可用的量化筛选工具做粗筛（有 quant_capabilities 时先确认能力与表达式，再用 quant_screen_stocks）；没有这类工具或调用失败时，改用行情工具对范围内的标的逐只核对，并在回复里说明用了哪种方式。对入围的每只核对事实，拿不准的不要列入。",
    `产出：把结果输出成一张 xlsx 候选表（文件名以 ${SCREEN_OUTPUT.fileName} 为基础），第一行是表头，固定列为 代码、名称、行业、收盘价、涨跌幅、命中规则、结论、下一步条件；没有候选时也输出只有表头的空表，并在回复里说明原因。`,
    "边界：区分事实与判断，不给出交易指令；行情缺失或数据过期时明确说明，不用旧数据充当当日数据。",
  ].join("\n");
}

export function screenTaskName(title: string): string {
  return `${SCREEN_TASK_NAME_PREFIX} · ${title.trim() || DEFAULT_SCREEN_PARAMS.title}`;
}

/** 候选表列角色：按表头文字找，找不到按固定列顺序。 */
export const SCREEN_COLUMNS = ["代码", "名称", "行业", "收盘价", "涨跌幅", "命中规则", "结论", "下一步条件"] as const;

export function screenColumnIndex(header: string[], name: string, fallback: number): number {
  const index = header.findIndex((cell) => cell.replace(/\s/g, "").includes(name));
  return index >= 0 ? index : fallback;
}

export function parsePercent(value: string): number | null {
  const match = /([+-]?\d+(?:\.\d+)?)\s*%/.exec(value);
  if (!match) return null;
  const number = Number(match[1]);
  return Number.isFinite(number) ? number : null;
}
