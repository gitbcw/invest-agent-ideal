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
  // ── read: 研究证据、用户状态（market_watch.snapshot 已于 2026-08-28 摘除）──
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
  // 规则改/删只允许交互会话确认后执行，与 automation.delete 同归 other-write，
  // 不进 scheduled 授权基线——定时巡检不得自改或清理规则。
  "watch_rules.update": "other-write",
  "watch_rules.delete": "other-write",
  // ── other-write: 确认与发布 (2) ──
  "confirmations.request": "other-write",
  "artifacts.publish": "other-write",
  "spreadsheet.create": "other-write",
  // In-process staging-file transformation; asset version commits stay with
  // the automation runner, so this grants no service write path.
  "spreadsheet.transform": "read",
  // Read-only by effect, but deliberately NOT "read": unpublished working
  // copies (Portal editor drafts) must stay out of the scheduled read
  // baseline — automations keep running on pinned/adopted versions only,
  // so drafts never leak into scheduled outputs before the user commits
  // and adopts them. Interactive conversations still see this tool via the
  // Mastra face in tools/registry.ts.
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
  // 删除是终态软删（status=deleted），但分类语义里的 final-action 专指定时任务的
  // 唯一最终动作并会进入定时授权；删除只允许交互会话确认后执行，与 assets.delete
  // 同归 other-write。
  "automation.delete": "other-write",
  // ── other-write: onboarding 族 (10) ──
  "onboarding.confirm_portfolio": "other-write",
  "onboarding.draft.get": "other-write",
  "onboarding.draft.upsert_step": "other-write",
  "onboarding.draft.request_confirmation": "other-write",
  // T-540 纠错候选：只能创建/修订草案（用户批准才生效），不进 scheduled
  // grant 白名单——自动化轮默认无候选权，候选发生在交互会话（含问题处理
  // 会话）内，owner 由请求上下文强制派生。
  "state.candidate.propose": "other-write",
  "state.candidate.revise": "other-write",
  // 模型侧创建私有 Skill（草案；对话中用户明确要求时同轮 skill.install 启用）：
  // 只发生在交互会话（要求 conversation 上下文），自动化轮无此工具。
  "skill.create": "other-write",
  // 对话 Agent 技能管理（2026-10-08 裁决）：list 只读；install/set_enabled
  // （启用侧）/edit 为免确认写；set_enabled（停用侧）/uninstall 虽走确认流，
  // 但执行仍发生在交互会话，归 other-write 而不进 scheduled 授权基线。
  "skill.list": "read",
  "skill.install": "other-write",
  "skill.set_enabled": "other-write",
  "skill.uninstall": "other-write",
  "skill.edit": "other-write",
  // 2026-10-08「我的策略」：list/read 只读；create/edit 保存即采用（用户已在
  // 会话中确认内容）归 other-write；set_primary 走确认流后执行，同样
  // other-write（与 skill.set_enabled 同档，不进 scheduled 授权基线）。
  "strategy.list": "read",
  "strategy.read": "read",
  "strategy.create": "other-write",
  "strategy.edit": "other-write",
  "strategy.set_primary": "other-write",
  // 2026-10-19 对话整理：list 只读（Portal 镜像元数据）；rename/label.assign
  // 免确认写（元数据可逆、服务端按 connector 身份逐条校验归属）；delete 虽为
  // 软删且走确认流，但与 assets.delete 同档归 other-write，不进 scheduled
  // 授权基线——定时任务不得批量清理对话。
  "conversation.list": "read",
  "conversation.rename": "other-write",
  "conversation.label.assign": "other-write",
  "conversation.delete": "other-write",
  // 完整策略回测与按需操盘记录（2026-11-30，T-826）：run.get/list 只读；prepare 在首次
  // 回测时登记执行协议的确认草案（草案由服务端登记，不经模型转述），与
  // confirmations.request 同档归 other-write。冻结协议、启动运行、发布报告、记录
  // 操盘是交互会话里的用户动作，同归 other-write，都不进 scheduled 授权基线——
  // 首次协议确认必须由用户在会话里完成，回测是一次性异步运行，不复用自动化任务。
  "backtest.prepare": "other-write",
  "backtest.run.get": "read",
  "operation.list": "read",
  "backtest.protocol.freeze": "other-write",
  "backtest.run.start": "other-write",
  "backtest.result.publish": "other-write",
  "operation.record": "other-write",
  // 复盘方法与结果（T-837）：list/query 只读；draft 登记契约确认草案，freeze 冻结并
  // 绑定运行任务，result.save 写结果——都不进 scheduled 授权基线，首次确认必须由用户
  // 在会话里完成；复盘运行里的保存经运行白名单单独放行。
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

/**
 * 每类定时任务可授权的 final-action。
 * market-watch 无服务写动作；daily 授权 reviews.save；
 * weekly/monthly 在 F1 只 scope reads（F2 引入保存动作后更新）。
 */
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

/**
 * 计算定时任务的有效 service tool 授权。
 * = scope reads（全部 read 工具）+ 该任务的 final-action。
 * 未知 taskType 兜底返回只读（保守：只读不写）。
 */
export function resolveScheduledServiceGrant(taskType: string): string[] {
  const finalActions = SCHEDULED_FINAL_ACTIONS[taskType];
  if (finalActions === undefined) {
    // 未知 scheduled taskType：保守只读，不授权任何写动作
    return [...READ_TOOLS];
  }
  return [...READ_TOOLS, ...finalActions];
}

/**
 * R2: 判断 taskType 是否属于 scheduled（前缀级 fail closed）。
 * 任何以 "scheduled-" 开头的 taskType 都走 grant 计算（已知类型有 final-action，
 * 未知类型 resolveScheduledServiceGrant 返回只读兜底）。这保证未来新增的 scheduled
 * 任务不会因不在表里而获得全工具（空 allowlist）。
 */
export function isScheduledTaskType(taskType: string | undefined): boolean {
  return Boolean(taskType && taskType.startsWith("scheduled-"));
}
