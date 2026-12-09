/**
 * 选股方案参数：选股页只配置上下文，选股由 Agent 执行。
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
  /** 方案指定的策略 id：运行时把该策略正文注入给 Agent；为空表示只按 basis 文字执行。 */
  strategyId?: string;
  /** 底部补充条件的原话，与表单一起交给助手整理。 */
  supplement?: string;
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
  strategyId: "", supplement: "",
};

/** 选股示例：不知道怎么配时，点一个把表单填好，再按自己的情况改。条件口径只是示例原话，提交前仍由助手预检。 */
export interface ScreenExample {
  exampleId: string;
  label: string;
  detail: string;
  build: (primary: { strategyId: string; name: string } | null) => ScreenSchemeParams;
}

export const SCREEN_EXAMPLES: ScreenExample[] = [
  {
    exampleId: "watchlist-primary", label: "从自选按主策略选 5 只", detail: "最常见：在自己的自选里，按主策略挑出值得看的几只",
    build: (primary) => ({
      ...DEFAULT_SCREEN_PARAMS, title: "自选里按主策略选 5 只", scope: "watchlist", limit: 5, depth: "verdict",
      strategyId: primary?.strategyId ?? "", basis: primary ? `策略：${primary.name}` : DEFAULT_SCREEN_PARAMS.basis,
    }),
  },
  {
    exampleId: "market-prescan", label: "全市场初筛前 10", detail: "不限范围，按量价粗筛，每天收盘后跑一次",
    build: () => ({
      ...DEFAULT_SCREEN_PARAMS, title: "全市场初筛前 10", scope: "custom", scopeText: "全市场", limit: 10, depth: "facts",
      strategyId: "", basis: "成交额与涨幅居前，量比大于 1.5，排除 ST 与停牌", schedule: "daily", time: "15:30",
    }),
  },
  {
    exampleId: "holding-check", label: "持仓快速复核", detail: "不选新股，只看持仓今天有没有需要处理的",
    build: () => ({
      ...DEFAULT_SCREEN_PARAMS, title: "持仓快速复核", scope: "holding", limit: 0, depth: "verdict",
      strategyId: "", basis: "列出今天的涨跌与公告，逐只判断有没有需要处理的变化", schedule: "daily", time: "15:30",
    }),
  },
];

/** 方案里哪些字段算「用户的默认值」：新建下一个方案时沿用，方案名与补充条件除外。 */
export type ScreenSchemeDefaults = Omit<ScreenSchemeParams, "v" | "title" | "supplement">;

export function readScreenDefaults(value: unknown): Partial<ScreenSchemeDefaults> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  // 复用完整参数的校验逻辑：补齐必填项后读一遍，丢掉不合法的取值。
  const merged = readScreenParams(`${SCREEN_PARAMS_MARKER}${JSON.stringify({ ...DEFAULT_SCREEN_PARAMS, ...(value as object), v: 1 })}`);
  if (!merged) return null;
  const { title: _title, supplement: _supplement, ...rest } = merged;
  return rest;
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/** 从指令首行读回参数；没有标记或解析失败返回 null（例如旧模板建的方案）。 */
export function readScreenParams(instruction: string | null | undefined): ScreenSchemeParams | null {
  if (!instruction?.startsWith(SCREEN_PARAMS_MARKER)) return null;
  try {
    const head = instruction.slice(SCREEN_PARAMS_MARKER.length).split("\n", 1)[0] ?? "";
    const raw = JSON.parse(head) as Partial<ScreenSchemeParams> | null;
    if (!raw || raw.v !== 1) return null;
    const scope: ScreenScope = raw.scope === "holding" || raw.scope === "industry" || raw.scope === "custom" ? raw.scope : "watchlist";
    const title = text(raw.title, 40) || DEFAULT_SCREEN_PARAMS.title;
    return {
      v: 1,
      title,
      scope,
      scopeText: text(raw.scopeText, 200),
      basis: text(raw.basis, 500) || DEFAULT_SCREEN_PARAMS.basis,
      strategyId: text(raw.strategyId, 120),
      supplement: text(raw.supplement, 500),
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
    `条件依据：${params.basis}${params.strategyId ? `（策略 ${params.strategyId}，正文见服务端注入；若方案指定了策略，选股条件以它为准）` : ""}`,
    ...(params.supplement ? [`补充条件（用户的原话，先理解再执行；与上面冲突时以补充条件为准）：${params.supplement}`] : []),
    "怎么筛：量化工具只能表达价格、成交量、涨跌幅、资金流、筹码这几类条件；能表达的先用 quant_screen_stocks 粗筛，表达不了的（例如排除 ST、基本面、公告、行业归属）在粗筛结果上逐只核对。在回复里逐条说明每个条件是量筛还是逐只核对。",
    `候选数量：${params.limit ? `最多 ${params.limit} 只` : "不限"}`,
    `复核深度：${params.depth === "verdict" ? "对每只候选给出结论和下一步条件，并说明依据" : "只列事实与命中规则，不下结论"}`,
    "工具：先用可用的量化筛选工具做粗筛（有 quant_capabilities 时先确认能力与表达式，再用 quant_screen_stocks）；没有这类工具或调用失败时，改用行情工具对范围内的标的逐只核对，并在回复里说明用了哪种方式。对入围的每只核对事实，拿不准的不要列入。",
    `产出：把结果输出成一张 xlsx 候选表（文件名以 ${SCREEN_OUTPUT.fileName} 为基础），第一行是表头，固定列为 代码、名称、行业、收盘价、涨跌幅、命中规则、结论、下一步条件；没有候选时输出只有表头一行的空表，说明原因写在回复里，不要把备注、结论或说明写进表格的行里（页面会把表里的每一行都当成一只候选）。`,
    "边界：区分事实与判断，不给出交易指令；行情缺失或数据过期时明确说明，不用旧数据充当当日数据。",
  ].join("\n");
}

/** 选股预检（T-836）：提交方案前先让助手整理条件并判断能否运行，结果给用户确认。 */
export const SCREEN_PRECHECK_TASK_NAME_PREFIX = "方案预检";
export const SCREEN_PRECHECK_SECTIONS = ["整理后的条件", "能否运行", "判断依据", "建议修正", "量筛表达式"] as const;
export type ScreenPrecheckVerdict = "可以" | "有条件可以" | "不能" | "unknown";
export type ScreenPrecheckResult = { verdict: ScreenPrecheckVerdict } & Record<(typeof SCREEN_PRECHECK_SECTIONS)[number], string>;

export function screenPrecheckTaskName(title: string): string {
  return `${SCREEN_PRECHECK_TASK_NAME_PREFIX} · ${title}`;
}

/** 预检指令：首行沿用参数标记（运行时据此注入范围清单与策略正文），正文只整理和判断，不产出文件。 */
export function buildScreenPrecheckInstruction(params: ScreenSchemeParams): string {
  return [
    `${SCREEN_PARAMS_MARKER}${JSON.stringify(params)}`,
    "",
    `用户正在 Portal 里新建选股方案「${params.title}」，这一步是提交前的预检：只整理条件并判断它能不能正常运行，不产出文件、不要执行完整选股，也不需要逐只核对行情。`,
    `方案内容：范围=${scopeLabelOf(params)}；条件依据=${params.basis}；候选数量=${params.limit ? `最多 ${params.limit} 只` : "不限"}；复核方式=${SCREEN_DEPTH_LABEL[params.depth]}；补充条件=${params.supplement || "（无）"}。`,
    "你要做的：",
    "1. 调 quant_capabilities 确认量化工具与数据状态，把用户的条件拆成两类：量化工具能筛的（价格、成交量、涨跌幅、资金流、筹码）和只能逐只核对的（例如排除 ST、基本面、公告、行业归属）。能筛的尽量写成 qlib 表达式并用 quant_validate_expression 校验，写不出就说明原因。",
    "2. 范围或策略读不到（例如自选股为空、策略不存在）时如实说明，这属于「不能」。",
    "3. 最终回复的 summary 严格按下面五个小节输出，小节标题原样保留、顺序不变，不要输出小节之外的内容：",
    ...[
      "【整理后的条件】逐条列出，每条末尾标注（量筛）或（逐只核对）",
      "【能否运行】只写三者之一：可以 / 有条件可以 / 不能",
      "【判断依据】说明为什么，包括数据状态与历史是否充足",
      "【建议修正】没有就写「无」；有就逐条给出用户可以直接替换的写法",
      "【量筛表达式】没有就写「无」；有就给出校验通过的表达式，并注明还没校验通过的部分",
    ].map((line) => `- ${line}`),
    "边界：区分事实与判断，不给出交易指令；用户的投资口径以用户为准，不要替用户新增条件，建议修正只解决「能不能跑」，不改变口径。",
  ].join("\n");
}

function scopeLabelOf(params: ScreenSchemeParams): string {
  if (params.scope === "watchlist" || params.scope === "holding") return SCREEN_SCOPE_LABEL[params.scope];
  return `${SCREEN_SCOPE_LABEL[params.scope]}：${params.scopeText || "未写明"}`;
}

/** 把预检回复按小节标题切开；缺的小节为空串，能否运行识别不出时记为 unknown。 */
export function parseScreenPrecheck(summary: string | null | undefined): ScreenPrecheckResult {
  const result = Object.fromEntries(SCREEN_PRECHECK_SECTIONS.map((name) => [name, ""])) as ScreenPrecheckResult;
  // 只看小节的第一行：「有条件可以」优先于「不能」和「可以」。
  const verdictOf = (text: string): ScreenPrecheckVerdict => {
    const head = text.split("\n")[0] ?? "";
    if (/有条件可以/.test(head)) return "有条件可以";
    if (/不能/.test(head)) return "不能";
    if (/可以/.test(head)) return "可以";
    return "unknown";
  };
  if (!summary) return { ...result, verdict: "unknown" };
  const matches = Array.from(summary.matchAll(/【([^【】]+)】/g));
  matches.forEach((match, index) => {
    const title = match[1];
    if (!title) return;
    const name = SCREEN_PRECHECK_SECTIONS.find((item) => title.replace(/\s/g, "").includes(item));
    if (!name) return;
    result[name] = summary.slice(match.index! + match[0].length, matches[index + 1]?.index ?? summary.length).trim();
  });
  result.verdict = verdictOf(result["能否运行"]);
  return result;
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
