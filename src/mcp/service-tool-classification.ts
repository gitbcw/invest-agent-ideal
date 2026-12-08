/**
 * 服务 MCP 工具分类与定时任务授权 (F1)
 *
 * 这是 service MCP 工具风险分类的**单一真相**，同时驱动工具注册提示和定时任务
 * 的有效授权计算。避免维护两份漂移的工具清单。
 *
 * 分类语义:
 *   - read: 只读，无副作用（行情/研究/持仓观察/计划读取/会话历史/规则目录等）
 *   - final-action: 任务唯一最终动作（复盘保存/报告发布）
 *   - other-write: 其他写操作（持仓变更/观察添加/计划设置/onboarding/确认/规则创建等）
 *
 * 定时任务的授权 = scope reads（全部 read 工具）+ 该任务的 final-action。
 * 这保证后台任务不会发现与本任务无关的写工具（portfolio/onboarding/rule mutation 等）。
 */

export type ServiceToolClass = "read" | "final-action" | "other-write";

/** 服务 MCP 工具的风险分类单一真相。 */
export const SERVICE_TOOL_CLASSIFICATION: Record<string, ServiceToolClass> = {
  // ── read: 研究证据、用户状态 ──
  "file.parse": "read",
  "research.news_search": "read",
  "research.web_search": "read",
  "research.web_read": "read",
  "assets.list": "read",
  "assets.version.read": "read",
  "automation.list": "read",
  "automation.get": "read",
  // ── read: 用户状态与上下文 (9) ──
  "portfolio.read": "read",
  "watchlist.read": "read",
  "plans.read": "read",
  "conversation.history": "read",
  "confirmations.pending": "read",
  "watch_rules.catalog": "read",
  "watch_rules.list": "read",
  "watch_rules.validate": "read",
  "watch_rules.dry_run": "read",
  // ── final-action: 任务唯一最终动作 (1) ──
  "reviews.save": "final-action",
  // ── other-write: 持仓/观察/计划/方法变更 (6) ──
  "portfolio.apply_changes": "other-write",
  "watchlist.add": "other-write",
  "watchlist.add_many": "other-write",
  "plans.set": "other-write",
  "plans.watch_conditions": "other-write",
  "method_changes.propose": "other-write",
  "method_changes.apply": "other-write",
  "preferences.apply": "other-write",
  "watch_rules.create": "other-write",
  "watch_rules.update": "other-write",
  "watch_rules.delete": "other-write",
  // ── other-write: 确认与发布 (2) ──
  "confirmations.request": "other-write",
  "artifacts.publish": "other-write",
  "spreadsheet.create": "other-write",
  // In-process staging-file transformation; asset version commits stay with
  // the automation runner, so this grants no service write path.
  "spreadsheet.transform": "read",
  // Read-only by effect, but kept out of the scheduled read baseline so
  // unpublished drafts never reach scheduled outputs.
  "assets.working_copy.read": "other-write",
  "assets.version.commit": "other-write",
  "assets.conversation.save": "other-write",
  "assets.attachment.save": "other-write",
  "assets.rename": "other-write",
  "assets.folder.create": "other-write",
  "assets.folder.rename": "other-write",
  "assets.folder.delete": "other-write",
  "assets.move": "other-write",
  "assets.archive": "other-write",
  "assets.delete": "other-write",
  "automation.create": "other-write",
  "automation.update": "other-write",
  "automation.activate": "other-write",
  "automation.pause": "other-write",
  "automation.delete": "other-write",
  // ── other-write: onboarding 族 (10) ──
  "onboarding.confirm_portfolio": "other-write",
  "onboarding.draft.get": "other-write",
  "onboarding.draft.upsert_step": "other-write",
  "onboarding.draft.request_confirmation": "other-write",
  // 纠错候选：只能创建/修订草案，用户批准才生效。
  "state.candidate.propose": "other-write",
  "state.candidate.revise": "other-write",
  "skill.create": "other-write",
  "skill.list": "read",
  "skill.install": "other-write",
  "skill.set_enabled": "other-write",
  "skill.uninstall": "other-write",
  "skill.edit": "other-write",
  "strategy.list": "read",
  "strategy.read": "read",
  "strategy.create": "other-write",
  "strategy.edit": "other-write",
  "strategy.set_primary": "other-write",
  "conversation.list": "read",
  "conversation.rename": "other-write",
  "conversation.label.assign": "other-write",
  "conversation.delete": "other-write",
  "backtest.prepare": "other-write",
  "backtest.run.get": "read",
  "operation.list": "read",
  "backtest.protocol.freeze": "other-write",
  "backtest.run.start": "other-write",
  "backtest.result.publish": "other-write",
  "operation.record": "other-write",
  "review.method.list": "read",
  "review.results.query": "read",
  "review.method.draft": "other-write",
  "review.method.freeze": "other-write",
  "review.result.save": "other-write",
};

/** 查表分类；未知工具默认归 other-write（保守）。 */
export function classifyServiceTool(name: string): ServiceToolClass {
  return SERVICE_TOOL_CLASSIFICATION[name] ?? "other-write";
}

/** 全部只读服务工具（定时任务的 scope reads 基线）。 */
export const READ_TOOLS: string[] = Object.entries(SERVICE_TOOL_CLASSIFICATION)
  .filter(([, cls]) => cls === "read")
  .map(([name]) => name)
  .sort();

/** 全部其他写工具（定时任务不应看到这些）。 */
export const OTHER_WRITE_TOOLS: string[] = Object.entries(SERVICE_TOOL_CLASSIFICATION)
  .filter(([, cls]) => cls === "other-write")
  .map(([name]) => name)
  .sort();

/** 全部 final-action 工具。 */
export const FINAL_ACTION_TOOLS: string[] = Object.entries(SERVICE_TOOL_CLASSIFICATION)
  .filter(([, cls]) => cls === "final-action")
  .map(([name]) => name)
  .sort();

/** 每类定时任务可授权的 final-action。 */
const SCHEDULED_FINAL_ACTIONS: Record<string, string[]> = {
  "scheduled-market-watch": [],
  "scheduled-daily-review": ["reviews.save"],
  "scheduled-weekly-review": ["reviews.save"],
  "scheduled-monthly-review": ["reviews.save"],
  // The runner, not ACP, owns version submission. ACP may read its declared
  // inputs; write tools would allow a direct commit before structured output
  // validation and break the output/run atomicity boundary.
  // spreadsheet.create is exceptional here: its implementation detects this
  // task type and writes only inside the fenced staging workspace. The runner
  // remains the sole owner of durable asset commits.
  "scheduled-automation": ["assets.version.read", "spreadsheet.create"],
};

/** 定时任务的有效授权 = 全部 read 工具 + 该任务的 final-action；未知 taskType 只有 read。 */
export function resolveScheduledServiceGrant(taskType: string): string[] {
  const finalActions = SCHEDULED_FINAL_ACTIONS[taskType];
  if (finalActions === undefined) {
    // 未知 scheduled taskType：保守只读，不授权任何写动作
    return [...READ_TOOLS];
  }
  return [...READ_TOOLS, ...finalActions];
}

/** taskType 以 "scheduled-" 开头即为定时任务：新增的 scheduled 类型走只读兜底，而不是全工具。 */
export function isScheduledTaskType(taskType: string | undefined): boolean {
  return Boolean(taskType && taskType.startsWith("scheduled-"));
}
