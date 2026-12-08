/**
 * 选股方案：选股页只负责配置上下文，执行交给 Agent。
 * 方案是一个任务名以「选股」开头的自动化任务；Portal 侧的同一约定见
 * apps/portal/src/lib/screen-scheme.ts（两处 SCREEN_TASK_NAME_PREFIX 与 SCREEN_PARAMS_MARKER
 * 的一致性由 tests/screen-scheme.test.ts 比对）。
 *
 * `scheduled-screen` 会话种类只对走 runScheduledAgentTask（src/runtime/scheduled-tasks.ts）的类型化任务有意义；
 * 选股方案是 generic 任务，经 createRuntimeAgent 走 `interactive` 会话，量化工具靠
 * qsse-qlib 注册项自身的 sessionKinds 进入（见 docs/screen-current-flow.md §1.2）。
 *
 * 选股任务的两项确定性事实由服务端注入，不依赖模型主动取数：
 * 范围是自选 / 持仓时注入代码清单（已转成量化工具的 instruments 格式），
 * 方案指定了策略时注入该策略正文，没指定时注入主策略正文。
 */
import { sqlite } from "../db/index.js";
import { portfolioBackend, watchlistBackend } from "../lib/data-backend.js";
import { logger } from "../lib/logger.js";
import { readMethodVersionContent } from "./agent-space/methods.js";

export const SCREEN_TASK_NAME_PREFIX = "选股";

export type ScheduledExternalSessionKind = "scheduled-read" | "scheduled-screen";

export function isScreenTaskName(name: string | null | undefined): boolean {
  return typeof name === "string" && name.trim().startsWith(SCREEN_TASK_NAME_PREFIX);
}

/** 按任务的当前版本名判断会话种类；查不到任务或名称不符时一律回落 `scheduled-read`。 */
export function scheduledExternalSessionKindForTask(input: { taskId?: string | null; userId?: string | null; instanceId?: string | null }): ScheduledExternalSessionKind {
  if (!input.taskId || !input.userId || !input.instanceId) return "scheduled-read";
  try {
    const row = sqlite.prepare(`
      SELECT r.name AS name FROM automation_tasks t
      JOIN automation_task_revisions r ON r.revision_id = t.current_revision_id
      WHERE t.task_id = ? AND t.user_id = ? AND t.instance_id = ?
    `).get(input.taskId, input.userId, input.instanceId) as { name?: string } | undefined;
    return isScreenTaskName(row?.name) ? "scheduled-screen" : "scheduled-read";
  } catch {
    return "scheduled-read";
  }
}

/** 选股参数首行标记，与 Portal 的 apps/portal/src/lib/screen-scheme.ts 保持一致。 */
export const SCREEN_PARAMS_MARKER = "【选股参数】";

export interface ScreenSchemeHint {
  scope: string;
  /** 方案指定的策略 id；缺省或为主策略时为空串。 */
  strategyId: string;
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/** 从指令首行读出运行时需要的字段；没有标记或解析失败返回 null。 */
export function readScreenSchemeHint(instruction: string | null | undefined): ScreenSchemeHint | null {
  if (!instruction?.startsWith(SCREEN_PARAMS_MARKER)) return null;
  try {
    const raw = JSON.parse(instruction.slice(SCREEN_PARAMS_MARKER.length).split("\n", 1)[0]) as Record<string, unknown> | null;
    if (!raw || raw.v !== 1) return null;
    return { scope: text(raw.scope, 20) || "watchlist", strategyId: text(raw.strategyId, 120) };
  } catch {
    return null;
  }
}

/** 6 位 A 股代码转量化工具的 instruments 格式（SH600519 / SZ000001 / BJ430047）；认不出返回 null。 */
export function toQuantInstrument(code: string): string | null {
  const bare = code.replace(/\D/g, "");
  if (bare.length < 6) return null;
  const digits = bare.slice(-6);
  // 北交所：4/8 开头与新 92 段；沪市：6 开头（主板/科创板）与 9 开头的 B 股；其余深市。
  if (/^(4|8|92)/.test(digits)) return `BJ${digits}`;
  if (/^(6|9)/.test(digits)) return `SH${digits}`;
  if (/^(0|2|3)/.test(digits)) return `SZ${digits}`;
  return null;
}

/** 自选 / 持仓清单的注入文本；清单为空时明确说明，禁止模型自行补位。 */
export function buildScreenUniverseFact(label: string, rows: Array<{ code: string; name: string }>): string {
  if (!rows.length) {
    return `【选股范围事实（服务端注入）】${label}为空。不要自行挑选清单外的标的充当${label}；在回复里说明${label}为空、本次没有可筛对象。`;
  }
  const instruments = Array.from(new Set(rows.map((row) => toQuantInstrument(row.code)).filter((item): item is string => !!item)));
  const brief = rows.map((row) => `${row.name}(${row.code})`).join("、");
  return [
    `【选股范围事实（服务端注入，与 watchlist.read / portfolio.read 同源）】${label}共 ${rows.length} 只：${brief}`,
    `调用 quant_screen_stocks 时用参数 instruments 传这份清单（优先于 market），不要改用 market=${'"all"'}：${JSON.stringify(instruments)}`,
    "候选只能出自这份清单；清单里的标的如果数据缺失，如实说明，不要用清单外的标的补位。",
  ].join("\n");
}

/** 策略正文上限：足够承载一份策略，同时不挤占单次运行的消息预算。 */
const SCREEN_STRATEGY_CONTENT_MAX_CHARS = 12_000;

async function buildScreenStrategyFact(scope: { userId: string; projectId?: string; instanceId?: string }, strategyId: string): Promise<string | null> {
  const namespace = { userId: scope.userId, projectId: scope.projectId ?? "invest-agent", instanceId: scope.instanceId ?? "" };
  try {
    const row = sqlite.prepare(`
      SELECT m.name AS name, m.current_version_id AS versionId, b.method_id IS NOT NULL AS isPrimary
      FROM agent_space_methods m
      LEFT JOIN agent_space_agent_method_bindings b
        ON b.method_id = m.method_id AND b.user_id = m.user_id AND b.project_id = m.project_id
        AND b.instance_id = m.instance_id AND b.status = 'active'
      WHERE m.method_id = ? AND m.user_id = ? AND m.project_id = ? AND m.instance_id = ?
        AND m.status = 'active' AND m.kind = 'strategy'
    `).get(strategyId, namespace.userId, namespace.projectId, namespace.instanceId) as { name: string; versionId: string | null; isPrimary: number } | undefined;
    if (!row) {
      return `【选股策略事实（服务端注入）】方案指定的策略 ${strategyId} 已不存在或不可用：不要猜测它的内容，在回复里说明并仅按条件依据的文字执行。`;
    }
    if (!row.versionId) return `【选股策略事实（服务端注入）】方案指定的策略「${row.name}」还没有可用的版本：不要猜测它的内容，在回复里说明并仅按条件依据的文字执行。`;
    const content = (await readMethodVersionContent(namespace, row.versionId)).bytes.toString("utf8");
    const truncated = content.length > SCREEN_STRATEGY_CONTENT_MAX_CHARS;
    return [
      `## 选股方案指定策略${row.isPrimary ? "（主策略）" : ""} ${row.name} @ ${row.versionId}（服务端注入）——本方案的选股条件以它为准；它之外的仓位与买卖纪律仍按你的既定方法执行。${truncated ? "（正文超长已截断）" : ""}`,
      truncated ? content.slice(0, SCREEN_STRATEGY_CONTENT_MAX_CHARS) : content,
    ].join("\n");
  } catch (error) {
    logger.error(`选股方案指定策略读取失败，已跳过 strategy=${strategyId}: ${(error as Error).message}`);
    return `【选股策略事实（服务端注入）】方案指定的策略正文读取失败（${(error as Error).message}）：不要猜测它的内容，在回复里说明并仅按条件依据的文字执行。`;
  }
}

/** 用户当前绑定的主策略 id；没有绑定时为空串。 */
function primaryStrategyId(scope: { userId: string; projectId?: string; instanceId?: string }): string {
  const row = sqlite.prepare(`
    SELECT b.method_id AS methodId FROM agent_space_agent_method_bindings b
    JOIN agent_space_agents a ON a.agent_id = b.agent_id
    WHERE b.user_id = ? AND b.project_id = ? AND b.instance_id = ? AND b.status = 'active' AND a.status = 'active'
    LIMIT 1
  `).get(scope.userId, scope.projectId ?? "invest-agent", scope.instanceId ?? "") as { methodId: string } | undefined;
  return row?.methodId ?? "";
}

/** 选股任务消息里的服务端事实；非选股任务或没有参数标记时返回 null。 */
export async function buildScreenSchemeFacts(input: {
  scope: { userId: string; projectId?: string; instanceId?: string };
  instruction: string | null | undefined;
}): Promise<string | null> {
  const hint = readScreenSchemeHint(input.instruction);
  if (!hint) return null;
  const facts: string[] = [];
  if (hint.scope === "watchlist" || hint.scope === "holding") {
    const label = hint.scope === "holding" ? "持仓" : "自选股";
    let rows: Array<{ code: string; name: string }> | null;
    try {
      rows = hint.scope === "holding"
        ? await portfolioBackend.listActive(input.scope.userId, input.scope.instanceId ?? "")
        : await watchlistBackend.list(input.scope.userId, input.scope.instanceId ?? "");
    } catch {
      rows = null;
    }
    facts.push(rows
      ? buildScreenUniverseFact(label, rows)
      : `【选股范围事实（服务端注入）】${label}读取失败。不要自行挑选标的充当${label}；在回复里说明数据缺口。`);
  }
  // 装配层对自动化任务不注入任何策略正文（任务未声明依赖即空装配），所以策略正文一律在这里注入：
  // 方案指定了策略就用它；没指定时用用户绑定的主策略，让「按主策略」的文字条件有所指。
  const strategyId = hint.strategyId || primaryStrategyId(input.scope);
  if (strategyId) {
    const fact = await buildScreenStrategyFact(input.scope, strategyId);
    if (fact) facts.push(fact);
  }
  return facts.length ? facts.join("\n") : null;
}
