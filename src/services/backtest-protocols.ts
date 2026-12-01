/**
 * 执行协议（T-826）：策略版本的可执行解释——定量规则、判断槽、成交语义。
 *
 * 三层模型里 Invest 拥有策略引用、协议版本、确认与 provenance；QSSE 只消费冻结后的协议。
 *   - 首次为某个策略版本生成协议时集中确认一次；同版本、同内容的后续运行直接复用。
 *   - 改日期、基准、费用只产生新运行（在 backtest-runs 里），不产生新协议；
 *     策略换版本不复用旧协议。
 *   - 协议里装不下的规则必须显式列出（unsupportedRules），由模型与用户先落实成判断槽
 *     或经用户同意放弃；服务拒绝带着未处理规则的草案，不静默忽略。
 */
import { createHash, randomUUID } from "node:crypto";
import { sqlite } from "../db/index.js";
import { getRunBasis } from "./agent-space/assembly.js";
import {
  ACCOUNT_KEYS,
  QSSE_ENGINE_ID,
  QSSE_SCHEMA_VERSION,
  isRecord,
  validateDefinitionDraft,
  validateProtocolDraft,
  type QsseDefinition,
  type QsseProtocol,
} from "./backtest-contract.js";
import { BacktestError } from "./backtest-errors.js";

export { BacktestError, isBacktestError } from "./backtest-errors.js";
export { QSSE_SCHEMA_VERSION as BACKTEST_PROTOCOL_SCHEMA_VERSION };
export const BACKTEST_ENGINE = QSSE_ENGINE_ID;

export interface BacktestScope {
  userId: string;
  projectId: string;
  instanceId: string;
}

/** 工具运行上下文里回测需要的部分：真实模型与 run-basis 由运行时注入，用于给 provenance 盖章。 */
export interface BacktestRuntimeContext extends BacktestScope {
  conversationId?: string;
  traceId?: string;
  actualModel?: string;
  modelSource?: string;
  runBasisKey?: string;
}

export interface BacktestProtocolRecord {
  protocolId: string;
  userId: string;
  projectId: string;
  instanceId: string;
  strategyId: string;
  strategyVersionId: string;
  protocolVersion: number;
  engine: string;
  schemaVersion: string;
  canonicalJson: string;
  protocolHash: string;
  provenanceJson: string;
  confirmationId: string;
  createdAt: string;
}

/** 冻结后的协议：canonical = { ...协议, definition }，出站时拆成 QSSE 的 protocol 与 definition。 */
export interface CanonicalProtocol extends QsseProtocol {
  definition: QsseDefinition;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalValue(value));
}

function canonicalValue(value: unknown): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new BacktestError("BACKTEST_PROTOCOL_INVALID", "NaN/Infinity are not valid protocol values");
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => canonicalValue(item));
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const item = (value as Record<string, unknown>)[key];
      if (item !== undefined) result[key] = canonicalValue(item);
    }
    return result;
  }
  throw new BacktestError("BACKTEST_PROTOCOL_INVALID", `unsupported JSON value: ${typeof value}`);
}

export function sha256Json(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

const RUNTIME_FIELDS = [
  "start_date", "end_date", "trading_days", "benchmark", "data_policy", "judgments", "account",
  "client_request_id", "replay_of_run_id", "provenance", "confirmationId", "confirmedByUser",
];

export interface NormalizedProtocolDraft {
  protocol: QsseProtocol;
  definition: QsseDefinition;
  canonical: CanonicalProtocol;
  protocolHash: string;
}

/** 规范化模型给出的协议草案；策略版本身份由服务端填入，模型给的必须一致。 */
export function normalizeProtocolDraft(input: unknown, version: { strategyId: string; versionId: string }): NormalizedProtocolDraft {
  if (!isRecord(input)) {
    throw new BacktestError("BACKTEST_PROTOCOL_REQUIRED", "protocol must be an object compiled from the selected strategy version");
  }
  const { definition: rawDefinition, unsupportedRules, ...draft } = input;
  const present = RUNTIME_FIELDS.filter((key) => Object.prototype.hasOwnProperty.call(draft, key));
  if (present.length) {
    // 模型有强烈倾向把用户给的费率与本金写进协议（2026-11-30 镜像）：账户参数是运行级的
    const hint = present.every((key) => key === "account" || ACCOUNT_KEYS.has(key))
      ? "。账户参数（初始资金、费率）在 backtest.run.start 的 account 里传，不写进协议；区间与基准同理"
      : "";
    throw new BacktestError("BACKTEST_PROTOCOL_RUNTIME_FIELD", `runtime/provenance fields do not belong in a protocol: ${present.join(", ")}${hint}`);
  }
  const unresolved = Array.isArray(unsupportedRules) ? unsupportedRules.filter((item) => typeof item === "string" && item.trim()) : [];
  if (unresolved.length > 0) {
    throw new BacktestError(
      "BACKTEST_UNSUPPORTED_RULES",
      [
        `有 ${unresolved.length} 条策略规则无法用支持的执行形状表达：${unresolved.map((item) => `「${String(item).trim()}」`).join("、")}。`,
        "请先与用户确认每一条的处理方式：能落到判断槽的写进 protocol.signals 并由你按历史时点给出判断；用户同意放弃的才可不实现。不要静默忽略。",
      ].join(""),
    );
  }
  const protocol = validateProtocolDraft(draft);
  const definition = validateDefinitionDraft(rawDefinition, version);
  const canonical = JSON.parse(canonicalJson({ ...protocol, definition })) as CanonicalProtocol;
  return { protocol, definition, canonical, protocolHash: sha256Json(protocol) };
}

export function resolveBacktestProvenance(context: BacktestRuntimeContext): Record<string, unknown> {
  const model = context.actualModel?.trim();
  const basisKey = context.runBasisKey?.trim();
  if (!model || !basisKey) {
    throw new BacktestError(
      "BACKTEST_PROVENANCE_UNAVAILABLE",
      "真实模型和 run-basis 上下文不可用；服务端不会采用模型自报的 provenance，已拒绝",
    );
  }
  const basis = getRunBasis(context, basisKey);
  if (basis.resolution.agent.agentId === undefined) {
    throw new BacktestError("BACKTEST_PROVENANCE_UNAVAILABLE", "run-basis has no resolved agent");
  }
  return JSON.parse(canonicalJson({
    model: { id: model, source: context.modelSource?.trim() || "runtime" },
    run_basis: {
      basis_id: basis.basisId,
      basis_key: basis.basisKey,
      created_at: basis.createdAt,
      resolution_hash: sha256Json(basis.resolution),
    },
    skills: basis.resolution.skills.map((skill) => ({
      skill_id: skill.skillId,
      version_id: skill.versionId,
      checksum: skill.contentChecksum,
      source: skill.source,
    })),
    methods: basis.resolution.methods.map((method) => ({
      method_id: method.methodId,
      version_id: method.versionId,
      checksum: method.contentChecksum,
    })),
    recorded_by: "invest-agent-service",
  })) as Record<string, unknown>;
}

function strategyVersion(context: BacktestScope, strategyId: string, requestedVersionId?: string) {
  const row = sqlite.prepare(`
    SELECT m.method_id AS strategyId, m.current_version_id AS currentVersionId, m.kind,
           v.version_id AS versionId, v.content_checksum AS contentChecksum, v.status
    FROM agent_space_methods m
    LEFT JOIN agent_space_method_versions v
      ON v.method_id=m.method_id AND v.user_id=m.user_id AND v.project_id=m.project_id AND v.instance_id=m.instance_id
     AND v.version_id=COALESCE(?, m.current_version_id)
    WHERE m.method_id=? AND m.user_id=? AND m.project_id=? AND m.instance_id=?
  `).get(requestedVersionId?.trim() || null, strategyId, context.userId, context.projectId, context.instanceId) as {
    strategyId: string; currentVersionId: string | null; kind: string; versionId: string | null;
    contentChecksum: string | null; status: string | null;
  } | undefined;
  // 错误信息带上收到的 id 与正确的来源（2026-11-30 镜像：模型在确认轮把协议/确认的 id
  // 当成策略版本传进来，被拒两次后才开始重新查 strategy.list）
  const idHint = `（收到 strategyId="${strategyId}"${requestedVersionId ? ` versionId="${requestedVersionId}"` : ""}；strategyId 与 versionId 只能用 strategy.list / strategy.create 返回的 strategyId 与 currentVersionId，不要传协议、确认或运行的 id）`;
  if (!row || row.kind === "framework") {
    throw new BacktestError("BACKTEST_STRATEGY_NOT_FOUND", `strategy does not exist in the current scope${idHint}`);
  }
  if (!row.versionId || !row.contentChecksum || row.status !== "approved") {
    throw new BacktestError("BACKTEST_STRATEGY_VERSION_INVALID", `the selected strategy version must exist and be approved${idHint}`);
  }
  return { strategyId: row.strategyId, versionId: row.versionId, contentChecksum: row.contentChecksum };
}

const PROTOCOL_COLUMNS = `
  protocol_id AS protocolId, user_id AS userId, project_id AS projectId, instance_id AS instanceId,
  strategy_id AS strategyId, strategy_version_id AS strategyVersionId, protocol_version AS protocolVersion,
  engine, schema_version AS schemaVersion, canonical_json AS canonicalJson, protocol_hash AS protocolHash,
  provenance_json AS provenanceJson, confirmation_id AS confirmationId, created_at AS createdAt
`;

export function getBacktestProtocol(context: BacktestScope, protocolId: string): BacktestProtocolRecord {
  const row = sqlite.prepare(`
    SELECT ${PROTOCOL_COLUMNS} FROM backtest_protocols
    WHERE protocol_id=? AND user_id=? AND project_id=? AND instance_id=?
  `).get(protocolId, context.userId, context.projectId, context.instanceId) as BacktestProtocolRecord | undefined;
  if (!row) {
    throw new BacktestError(
      "BACKTEST_PROTOCOL_NOT_FOUND",
      `protocol does not exist in the current scope（收到 protocolId="${protocolId}"；protocolId 只能用 backtest.protocol.freeze 返回的 protocol.protocolId，bproto_…，不要传 confirmationId、strategyId 或 runId）`,
    );
  }
  return row;
}

export function canonicalProtocolOf(row: BacktestProtocolRecord): CanonicalProtocol {
  return JSON.parse(row.canonicalJson) as CanonicalProtocol;
}

/** 起草时的提醒（只提醒、不拒绝）：判断槽的代价容易被模型低估。 */
function draftWarnings(protocol: QsseProtocol): string[] {
  const selectionExpression = protocol.selection.expression;
  const squash = (value: string) => value.replace(/\s+/g, "");
  return (protocol.signals ?? []).flatMap((signal) => {
    // 2026-11-30 镜像：纯动量策略被同时声明成一个必需判断槽，数据准入因此要求
    // 逐日提供判断而阻断。同表达式的判断槽有合法用法（定量选股后再按公告筛选），
    // 所以不拒绝，只把代价讲清楚。
    if (signal.required && selectionExpression && squash(signal.expression) === squash(selectionExpression)) {
      return [
        `判断槽 "${signal.rule_key}" 与选股表达式相同。必需判断槽要求对窗口内每个信号日（约 60 天）逐日提供有据可查的判断，否则数据准入会阻断、不会启动；如果策略里没有公式表达不了的规则，请删除该判断槽后重新 backtest.prepare。`,
      ];
    }
    return [];
  });
}

/** 给用户看的协议摘要：确认的就是这些执行语义。 */
export function describeProtocol(protocol: QsseProtocol, definition: QsseDefinition): string[] {
  const selection = protocol.selection;
  const frequencyLabel: Record<string, string> = { day: "日频", week: "周频（只用已完成周）", month: "月频（只用已完成月）", year: "年频（只用已完成年）" };
  const lines: string[] = [];
  if (selection.mode === "top_n") {
    const ranked = selection.expression ? `按「${selection.expression}」${selection.order === "asc" ? "升序" : "降序"}` : "按判断槽参考值";
    lines.push(`选股：${ranked}取前 ${selection.top_n} 只，等权${selection.filter ? `；入池条件「${selection.filter}」` : ""}`);
  } else {
    lines.push("仓位：由判断槽给出的目标权重决定，权重合计不超过 1，余额留现金");
  }
  lines.push(`信号频率：${frequencyLabel[selection.frequency ?? "day"]}`);
  if (protocol.signals?.length) {
    lines.push(`判断槽：${protocol.signals.map((signal) => `${signal.rule_key}（${signal.required ? "每日必需" : "可选"}）`).join("、")}`);
  }
  const execution = protocol.execution ?? {};
  const limit = execution.limit_threshold === null ? "不施加涨跌停约束" : `涨跌停按板块阈值近似判定（主板 ${Math.round((execution.limit_threshold ?? 0.1) * 1000) / 10}%）`;
  const volume = execution.volume_limit === null ? "不限成交量" : `单日成交不超过当日成交量的 ${Math.round((execution.volume_limit ?? 0.25) * 100)}%`;
  lines.push(`成交：T 日收盘后出信号，T+1 收盘成交；${execution.trade_unit ?? 100} 股整手；${limit}；${volume}；只做多，期末不强平`);
  lines.push(`股票池：${definition.instruments?.length ? `${definition.instruments.length} 只指定标的` : definition.market}`);
  lines.push("账户默认：虚拟资金 100 万，买入费率 0.15‰、卖出 0.25‰（最低 5 元）；区间默认最近 60 个完整交易日，预热不计入收益");
  return lines;
}

export function prepareBacktestProtocol(input: {
  context: BacktestScope;
  strategyId: string;
  versionId?: string;
  protocol?: unknown;
}):
  | { status: "reused"; confirmationRequired: false; protocol: BacktestProtocolRecord; canonical: CanonicalProtocol }
  | { status: "protocol_draft_required"; confirmationRequired: false; strategy: { strategyId: string; versionId: string; contentChecksum: string }; message: string }
  | {
      status: "requires_confirmation"; confirmationRequired: true;
      strategy: { strategyId: string; versionId: string; contentChecksum: string };
      protocolHash: string; protocolDraft: CanonicalProtocol; protocolSummary: string[];
      /** 起草时的提醒（不拒绝）：判断槽的代价容易被模型低估。 */
      warnings: string[];
      confirmation: { operation: "backtest.protocol.freeze"; payload: Record<string, unknown> };
      confirmationSummary: string;
    } {
  const version = strategyVersion(input.context, input.strategyId, input.versionId);
  const draft = input.protocol === undefined ? null : normalizeProtocolDraft(input.protocol, version);
  const hash = draft ? draft.protocolHash : null;
  const existing = sqlite.prepare(`
    SELECT ${PROTOCOL_COLUMNS} FROM backtest_protocols
    WHERE strategy_id=? AND strategy_version_id=? AND user_id=? AND project_id=? AND instance_id=?
      AND (? IS NULL OR protocol_hash=?)
    ORDER BY protocol_version DESC LIMIT 1
  `).get(version.strategyId, version.versionId, input.context.userId, input.context.projectId, input.context.instanceId, hash, hash) as BacktestProtocolRecord | undefined;
  if (existing) {
    return { status: "reused", confirmationRequired: false, protocol: existing, canonical: canonicalProtocolOf(existing) };
  }
  if (!draft || !hash) {
    return {
      status: "protocol_draft_required",
      confirmationRequired: false,
      strategy: version,
      message: "请先把当前策略版本解释为完整执行协议草案；装不进支持形状的规则列在 unsupportedRules，不要省略。",
    };
  }
  const summary = describeProtocol(draft.protocol, draft.definition);
  return {
    status: "requires_confirmation",
    confirmationRequired: true,
    strategy: version,
    protocolHash: hash,
    protocolDraft: draft.canonical,
    protocolSummary: summary,
    warnings: draftWarnings(draft.protocol),
    confirmation: {
      operation: "backtest.protocol.freeze",
      payload: { strategyId: version.strategyId, versionId: version.versionId, protocol: draft.canonical },
    },
    confirmationSummary: `确认策略执行语义：${summary.slice(0, 2).join("；")}。确认只冻结协议，不启动回测。`,
  };
}

export function freezeBacktestProtocol(input: {
  context: BacktestRuntimeContext;
  strategyId: string;
  versionId?: string;
  protocol: unknown;
  confirmationId: string;
}) {
  if (!input.confirmationId?.trim()) throw new BacktestError("BACKTEST_CONFIRMATION_REQUIRED", "confirmationId is required to freeze a protocol");
  const version = strategyVersion(input.context, input.strategyId, input.versionId);
  const draft = normalizeProtocolDraft(input.protocol, version);
  const provenance = resolveBacktestProvenance(input.context);
  const now = new Date().toISOString();
  const versionNumber = (sqlite.prepare(`
    SELECT COALESCE(MAX(protocol_version), 0) + 1 AS nextVersion FROM backtest_protocols
    WHERE user_id=? AND project_id=? AND instance_id=? AND strategy_id=? AND strategy_version_id=?
  `).get(input.context.userId, input.context.projectId, input.context.instanceId, version.strategyId, version.versionId) as { nextVersion: number }).nextVersion;
  const protocolId = `bproto_${randomUUID()}`;
  try {
    sqlite.prepare(`
      INSERT INTO backtest_protocols (
        protocol_id,user_id,project_id,instance_id,strategy_id,strategy_version_id,protocol_version,
        engine,schema_version,canonical_json,protocol_hash,provenance_json,confirmation_id,created_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      protocolId, input.context.userId, input.context.projectId, input.context.instanceId,
      version.strategyId, version.versionId, versionNumber, BACKTEST_ENGINE, QSSE_SCHEMA_VERSION,
      canonicalJson(draft.canonical), draft.protocolHash, canonicalJson(provenance), input.confirmationId, now,
    );
  } catch (error) {
    const existing = sqlite.prepare(`
      SELECT protocol_id FROM backtest_protocols
      WHERE user_id=? AND project_id=? AND instance_id=? AND strategy_id=? AND strategy_version_id=? AND protocol_hash=?
    `).get(input.context.userId, input.context.projectId, input.context.instanceId, version.strategyId, version.versionId, draft.protocolHash) as { protocol_id: string } | undefined;
    if (!existing) throw error;
    return { status: "reused" as const, protocol: publicProtocol(getBacktestProtocol(input.context, existing.protocol_id)) };
  }
  return { status: "frozen" as const, protocol: publicProtocol(getBacktestProtocol(input.context, protocolId)) };
}

export function publicProtocol(row: BacktestProtocolRecord) {
  const canonical = canonicalProtocolOf(row);
  return {
    protocolId: row.protocolId,
    strategyId: row.strategyId,
    strategyVersionId: row.strategyVersionId,
    protocolVersion: row.protocolVersion,
    engine: row.engine,
    schemaVersion: row.schemaVersion,
    protocolHash: row.protocolHash,
    protocol: canonical,
    summary: describeProtocol(canonical, canonical.definition),
    provenance: JSON.parse(row.provenanceJson) as Record<string, unknown>,
    confirmationId: row.confirmationId,
    createdAt: row.createdAt,
  };
}
