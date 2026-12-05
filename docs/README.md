# Invest Agent Docs

This directory keeps current, agent-useful knowledge small and navigable. Start with [current-state.md](./current-state.md) for the project phase, then use the domain index below. Historical plans, experiments, test records, migration notes, and superseded decisions live in [archive/](./archive/) and should not guide new implementation unless a current document explicitly points there.

## 文档状态约定

- **当前契约/现行指导**：可直接影响今天的开发、验收或运维决策。
- **草案/设计**：提出方案但不代表已经实现；以文档中的状态和验收记录为准。
- **执行记录/验收记录**：记录某次变更或演练的证据，不等于当前系统全貌。
- **历史归档**：仅用于考古、审计和理解决策来源，不作为新实现输入。

若当前文档与归档文档冲突，以 `AGENTS.md`、本页、`current-state.md` 及明确标注为现行的领域文档为准。

本次 2026-10 文档收敛归档清单见 [archive/2026-10-consolidation/](./archive/2026-10-consolidation/)。归档材料保留审计价值，但不作为新 Agent 的默认实现输入。

## Agent 进入项目

新 Agent 先读 [agent-context-quickstart.md](./agent-context-quickstart.md)，再按任务读取 `current-state.md`、治理原则、系统概览和对应领域契约。该入口明确本项目的 Agent-first 定位：Skill/方法承载投资语义，Agent 提供参考判断，服务/MCP 承担确定性边界；不要把完整 `docs/` 或用户 Workspace 全量注入上下文。

### 2026-10-07 体验、会议与发布收尾

| Document | Use It For |
| --- | --- |
| [2026-10-07-personal-experience-evaluation-kit.md](./2026-10-07-personal-experience-evaluation-kit.md) | `mirror-mg` 本人体验测评清单、结果标签和问题分流 |
| [meeting-brief-2026-10-07.md](./meeting-brief-2026-10-07.md) | 明日会议汇报主线、当前结果、边界和建议口径 |
| [release-notes-2026-10-06-draft.md](./release-notes-2026-10-06-draft.md) | 下一版本更新说明草案与发布前检查 |
| [agent-space-execution/T574-ai-os-task-reconciliation-20261006.md](./agent-space-execution/T574-ai-os-task-reconciliation-20261006.md) | AI OS 中 P-33 相关任务的只读对账和后续建议 |

## Read By Domain

### Mastra Production Branch

领域 Profile：本仓治理执行口径是 [ai-system-governance-principles.md](./ai-system-governance-principles.md)（Invest Agent Profile）；Personal OS 域适用其仓库自己的 tailoring 领域 Profile（`ai-app-complex-systems-tailoring`，v1.1）；[AI应用复杂系统管理落地方案.md](./AI应用复杂系统管理落地方案.md) 是两域共同的方法论素材，不是执行规范（已加 ⚠️ 非规范性标注）。

| Document | Use It For |
| --- | --- |
| [ai-system-governance-principles.md](./ai-system-governance-principles.md) | Invest Agent AI 系统治理上位原则：评估反馈、服务护栏、韧性、观测、灰度发布和回滚边界 |
| [archive/2026-10-consolidation/next-direction-governance-analysis-2026-08-22.md](./archive/2026-10-consolidation/next-direction-governance-analysis-2026-08-22.md) | 历史治理成熟度评估；不创建产品执行任务 |
| [governance-assessment-matrix.md](./governance-assessment-matrix.md) | G1–G5、L1–L4 治理证据矩阵与复核规则 |
| [evaluation-assets-registry.md](./evaluation-assets-registry.md) | 第一批版本化评估资产目录及 executable/candidate 数量口径 |
| [customer-friction-signal-collection-design.md](./customer-friction-signal-collection-design.md) | 客户体验受阻信号自动采集机制设计（已采纳 9-3，T-442 实施中）：S1~S7 信号源（含 S7 诊断链关联缺口，9-6 增）、受阻点数据模型（含语义信号字段）、日/周/月三级产出、语义受阻信号与 Diagnosis Record 移交格式（§八）与落地分期 |
| [evaluation-deepening-plan.md](./evaluation-deepening-plan.md) | 评估深化方案（已采纳 9-3）：程序性+AI 效果两层、行业前沿实践对照、ED-P1 错误分析例行化→ED-P2 产出 rubric→ED-P3 judge 按需启用的摩擦驱动路线 |
| [evaluation-rubric-industry-review.md](./evaluation-rubric-industry-review.md) | ED-P2 试点一：行业复盘 17 列产出的人工评分 rubric（五维+四硬门槛，评分兼作 judge 校准样本） |
| [evaluation-rubric-intraday-watch.md](./evaluation-rubric-intraday-watch.md) | ED-P2 试点二：盘中盯盘微信简报的人工评分 rubric（五维+三硬门槛，含幽灵个股回归哨兵） |
| [failure-taxonomy.md](./failure-taxonomy.md) | 失败分类法 v1.1（ED-P1 产出，9-3 增补 M4/P3）：调度/投递/模型/数据/产品语义/成本六层 16 类，失败知识的单一入口，新签名先归类再处理 |
| [semantic-change-regression-gate.md](./semantic-change-regression-gate.md) | 语义变更回归门（T-470，2026-09-06）：两级门（tier-1 非阻塞 / tier-2 阻塞）与 SCR 轻量记录模板（程序/语义/性能/业务终态四栏独立结论）；运营环未决问题 2 的答案 |
| [ai-application-operating-loop.md](./ai-application-operating-loop.md) | **运营环方法论文档（T-460，本目录上位框架）**：REALITY→PRODUCTION 九段环，双职（操作手册+实验对象，项目稳定文档收敛即为方法论）；逐段现状/目标/缺口、双速环主攻方向、实践→文档维护纪律、既有计划挂环映射 |
| [evaluation-driven-agent-engineering-reference-2026-09.md](./evaluation-driven-agent-engineering-reference-2026-09.md) | 前沿参考（非规范，owner 与 GPT 对话整理）：Evaluation-Driven Agent Engineering——失败知识三层（Instance/Finding/Eval）、三 Suite（Regression/Capability/Holdout）与毕业生命周期、Outcome/Constraint 双 grader、三层 grader、multi-trial reliability、harness、离线+在线双循环、Finding→Eval 晋升流水线、Diagnosis Layer 行业缺口定位与本项目 12 项对照 |
| [model-evaluation-2026-08-27-glm-qwen.md](./model-evaluation-2026-08-27-glm-qwen.md) | 共创期首轮模型评测论文：glm-5.3-flash×3 档 vs qwen3.7-flash×思考开关的双层对照（120 层1 样本 + 2 类自动化任务），含路由建议、成本模型、完整复现指南与两次误诊翻案记录 |
| [model-routing-and-context-governance-roadmap.md](./model-routing-and-context-governance-roadmap.md) | 现行指导：模型路由与上下文治理演进规划——对照前沿共识（四旋钮/三阶段路由/eval-driven/escalation）的现状定位、P1-P5 摩擦驱动路线图与不做清单 |
| [strategy-indicator-roadmap.md](./strategy-indicator-roadmap.md) | 现行指导：客户策略指标化统一路标（T-419 落地件）——终局（策略资产化/数据系统化/序列可复现/信号自动化）、现状盘点（取代 7-27 调研现状结论）、S0-S3 阶段与待验证项；按 9-02 裁决按需推进 |
| [evaluation-gap-enumeration-2026-08-24.md](./evaluation-gap-enumeration-2026-08-24.md) | 工具面×失败模式盲区地图：已覆盖/待盘点标注与 candidate 优先级队列 |
| [bad-case-record-template.md](./bad-case-record-template.md) | Bad Case 证据、归因、修复、回归和回滚记录模板 |
| [bad-cases/BC-20260821-001-long-conversation-coherence-latency.md](./bad-cases/BC-20260821-001-long-conversation-coherence-latency.md) | 首次治理演练：长会话逻辑已修复但性能与 Trace 证据未过放行门 |
| [bad-cases/BC-20260823-001-chips-snapshot-premature-gap.md](./bad-cases/BC-20260823-001-chips-snapshot-premature-gap.md) | 筹码集中度查询缓存未命中即宣告缺口：归因 L1 工具学说缺证据穷尽规则，修复为指令补行，回归样例 EV-013 |
| [bad-cases/BC-20260824-001-phantom-attachment-attribution.md](./bad-cases/BC-20260824-001-phantom-attachment-attribution.md) | 附件引用被冒称已读：真实工具数据（portfolio_read）被表述为「截图识别」，两轮回放复现，回归样例 EV-009 |
| [bad-cases/BC-20260904-001-empty-summary-push.md](./bad-cases/BC-20260904-001-empty-summary-push.md) | 空壳简报照推（程序全绿、语义失败的范式案例，T-469 走通案例）：主因模型单轮漂移+次因服务层无 summary 质量下限；服务层质量下限已上线（T-473），观察窗口终局无复发、建议关闭（待 owner 终裁） |
| [run-diagnostic-view-contract.md](./run-diagnostic-view-contract.md) | 从 traceId 串起对话、工具、审计、调度、产物和投递的最小诊断契约 |
| [diagnostic-coverage-report-2026-09-06.md](./diagnostic-coverage-report-2026-09-06.md) | 诊断链生产覆盖率首轮实测（T-467）：7 天窗口 99.6% 串通、audit 100%、缺口归因三分法（历史/n.a./新代码）、S7 巡查阈值、GAP-1/GAP-2 登记 |
| [diagnostic-coverage-retest-2026-09-10.md](./diagnostic-coverage-retest-2026-09-10.md) | 覆盖率复测中期报告（T-474）：GAP-1 断点归零未回升、S7 三率全达标、GAP-2 发现 trace_payload_retention 等未登记 n.a. 白名单致平台比率仍 0%（一行补登待发布）；SCR-01/02 业务终态中期回填 pass |
| [diagnostic-coverage-retest-2026-09-12.md](./diagnostic-coverage-retest-2026-09-12.md) | 覆盖率复测终局报告（T-474，owner 裁决提前收口）：GAP-1 归零未回升终局通过、S7 三率 100%、异常终态零未解释；GAP-2 白名单一行待发布；SCR-01/02 业务终态终局 pass |
| [governance-review-2026-09-12.md](./governance-review-2026-09-12.md) | 治理放行复核增量（T-476）：扩大范围三前置条件①②已达成、③待 owner 裁决 BC-20260904-001 关闭；解除 no-go 建议与遗留移交清单 |
| [release-governance-evidence-template.md](./release-governance-evidence-template.md) | 变更影响、验证、灰度、观测、回滚和 go/no-go 记录模板 |
| [release-record-20260824-dd072a15.md](./release-record-20260824-dd072a15.md) | 真实发布记录：T-357 治理执行线（WP0–WP5）上线，含验收九项与 known-good 标记 |
| [release-record-20260906-2afb5e0f.md](./release-record-20260906-2afb5e0f.md) | 真实发布记录：T-472 诊断链口径修复 + T-473 summary 质量下限；语义门首两份 SCR（tier-2）实战；发布记录纪律自本次恢复逐次 |
| [release-record-20260906-8790ecfb.md](./release-record-20260906-8790ecfb.md) | 真实发布记录：T-479 自动化失败/恢复通知上线（SCR-20260906-03 tier-2）；失败静默空白收口，7 天观察窗口至 9-13 |
| [release-record-20260906-6e57155.md](./release-record-20260906-6e57155.md) | 真实发布记录：T-480 工作簿 schema 契约上线（SCR-20260906-04 tier-2）+ mg 行业/持仓复盘生产对齐（17/10 列），9-07 自然 run 与 10-01 rollover 待验 |
| [release-record-20260908-b5f065c7.md](./release-record-20260908-b5f065c7.md) | 真实发布记录：确认身份比对忽略持仓 name/notes（111 三连确认 9-08 回归）——复用与执行同口径收窄，业务字段漂移仍另立新草案；观察窗口至 9-15 |
| [release-record-20260910-da8df7a0.md](./release-record-20260910-da8df7a0.md) | 真实发布记录：DeepSeek 4.1 换挡——deepseek-flash 上架双链与计价（weekdaysOnly 工作日峰谷）、vision-exp 桥接兜底、pro 下线；外部依赖=newapi 补通道后探针自动换回 |
| [release-record-20260910-d7ff4fa0.md](./release-record-20260910-d7ff4fa0.md) | 真实发布记录：DeepSeek 统一合并（同日二次裁决）——全系统只保留 deepseek-flash，桥接位撤销、旧 ID 九个并轨别名计价 |
| [release-record-20260911-b7202c2.md](./release-record-20260911-b7202c2.md) | 真实发布记录：行业复盘质量控制失效链修复——工具入参宽容矫正（qwen 字符串参数定性）、零写入收口（skipReason 契约）、expectedSchema 真实列头+列语义校验（rev22/rev9 重切）、推送 JSON 信封剥离 |
| [release-record-20260911-0824e856.md](./release-record-20260911-0824e856.md) | 真实发布记录：复盘推送断供修复——8-17 迁移 delivery=none 链路修复（8 任务 rev2 wechat_summary+时效窗口）、推送正文改用发布后 pushBrief（不泄漏工具名/artifactId）；当晚 19:00-19:20 三用户首验 |
| [release-record-20260911-066a777b.md](./release-record-20260911-066a777b.md) | 真实发布记录：行业复盘口径归还 agent（rev24 格式级列规则+说明约束，mgreplay 全链验证）、qwen3.7-flash 下线、qwen3.8-flash 上架顶替链位；周一 19:30 rev24 首验 |
| [release-record-20260911-ea1ee19d.md](./release-record-20260911-ea1ee19d.md) | 真实发布记录：行业复盘白名单扩至申万一级∪二级（owner 晚间裁决，rev23 162 值）+ 枚举匹配支持括号注释/Ⅱ后缀形态；9-11 当日行补录待腾讯网关恢复 |
| [release-record-20260912-63f10507.md](./release-record-20260912-63f10507.md) | 真实发布记录：scheduler n.a. 白名单补登三类无模型维护调度（GAP-2 收尾，EV-017 断言同步+基线 §九 变更记录）；发布后 scheduledRunsNa 96→107 对账一致，约 9-17 八月行滑出后比率进 0/0 结构性 n.a. |
| [governance-review-2026-09-06.md](./governance-review-2026-09-06.md) | 治理放行复核记录（T-471，治理闭环包 T-466~T-471 收口）：G1–G5/L1–L4 逐项结论、扩大使用范围三前置条件、未解决风险与下次复核触发清单 |
| [isolated-fault-drill-matrix.md](./isolated-fault-drill-matrix.md) | 四类隔离故障演练的注入点、终态、副作用和通过门槛 |
| [AI应用复杂系统管理落地方案.md](./AI应用复杂系统管理落地方案.md) | 方法论来源（非执行规范，2026-08-24 起带 ⚠️ 非规范性标注）：复杂系统评估/护栏/韧性/演化/可观测性的通用方法论素材；固定数字、工具栈与团队规模仅为示例，执行口径以 [ai-system-governance-principles.md](./ai-system-governance-principles.md) 为准 |
| [mastra-architecture-baseline.md](./mastra-architecture-baseline.md) | Candidate architecture baseline: verified topology, layering, data architecture, capability surface inventory, UX contracts, confirmed directions, and the layer-by-layer review agenda |
| [context-and-prompt-architecture.md](./context-and-prompt-architecture.md) | Context/prompt layering for the Mastra runtime: persistent instructions, per-turn state injection, multi-turn history from the authoritative conversation table, and user-evolvable methodology skills |
| [go-live-beta-test-checklist.md](./go-live-beta-test-checklist.md) | Pre-go-live dense test checklist (user-journey scenarios, expected behaviors, go-live actions, Monday scheduler first-run verification) |
| [go-live-cutover-runbook-2026-08-17.md](./go-live-cutover-runbook-2026-08-17.md) | 正式上线切换执行手册（8-17 早 8:00-9:30，Agent/owner 分工、逐步命令与核验点、回滚） |
| [open-work-items.md](./open-work-items.md) | owner 口述工作项台账（W1 自动模型路由、W2 模型选择器信息升级、W3 使用统计页等；新增工作从此追加） |
| [preset-system-design.md](./preset-system-design.md) | Preset object system design (draft): system provides generic capabilities; packs like the low-disturbance review mode are preset configuration data |
| [scheduled-flows-to-automation-design.md](./scheduled-flows-to-automation-design.md) | Review/market-watch to automation-task unification design (draft): task model extensions, preference field mapping, migration phases |
| [automation-failure-notify-design.md](./automation-failure-notify-design.md) | Scheduled automation failure/recovery user notification (T-479): notify contract (first-failure + recovery aggregation), idempotency keys, copy templates, hooks, and acceptance map |
| [screen-current-flow.md](./screen-current-flow.md) | 选股与复盘重新设计前的现状底稿（T-836 / T-837）：选股一次运行的入口、会话、模型预算、指令注入、产出校验，两套偏好存储，任务协议限制，复盘读模型，对已定方向的逐条对照，以及设计前要补的事实 |
| [review-method-design.md](./review-method-design.md) | 复盘方法与结果存储设计草案（T-837，待 owner 认可）：复盘方法 → 方法契约（Agent 起草、用户确认）→ 结果落 SQLite → 组件按输出形态展示；方法变更规则、mg 行业复盘表达样例 |
| [agent-space-execution/T823-T837-review-consolidation-20261205.md](./agent-space-execution/T823-T837-review-consolidation-20261205.md) | 复盘线任务总表（T-823 / T-837）：现状、待裁决 D1–D6、待补事实 F1–F4、候选工作 R1–R7、不做项 |
| [automation-workbook-schema-contract.md](./automation-workbook-schema-contract.md) | Workbook schema contract for update-mode automation tasks (T-480): expectedSchema binding, auto-snapshot on edit, pre-model fail-fast gate, rollover create structural check, and the verified mg 17/10-column facts |
| [archive/2026-10-consolidation/mastra-main-parity-verification.md](./archive/2026-10-consolidation/mastra-main-parity-verification.md) | 历史迁移 parity verification；保留作审计 |
| [cost-statistics-design.md](./cost-statistics-design.md) | Cost-statistics rebuild design (draft): per-model pricing registry, price-at-trace-write, backfill, admin cost view server-side rework |
| [archive/2026-10-consolidation/mastra-workspace-exit-mapping.md](./archive/2026-10-consolidation/mastra-workspace-exit-mapping.md) | 历史 Agent Space 迁移工作包与技术证据 |
| [archive/2026-10-consolidation/mastra-workspace-exit-mapping_acceptance_review.md](./archive/2026-10-consolidation/mastra-workspace-exit-mapping_acceptance_review.md) | 历史迁移验收记录 |
| [archive/2026-10-consolidation/mastra-long-work-package.md](./archive/2026-10-consolidation/mastra-long-work-package.md) | 历史迁移阶段工作包 |
| [archive/2026-10-consolidation/mastra-real-data-migration-plan.md](./archive/2026-10-consolidation/mastra-real-data-migration-plan.md) | 历史只读迁移验证方案 |
| [archive/2026-10-consolidation/mastra-real-data-migration-validation-2026-08-15.md](./archive/2026-10-consolidation/mastra-real-data-migration-validation-2026-08-15.md) | 历史真实数据迁移验证记录 |
| [archive/2026-10-consolidation/mastra-main-sync.md](./archive/2026-10-consolidation/mastra-main-sync.md) | 历史迁移分支同步规则 |

The pre-cutover candidate description in the Mastra documents is historical.
The active production baseline branch is `main` (promoted from
`feat/mastra-migration` on 2026-08-28; the pre-Mastra old-system line is
archived as the tag `archive/pre-mastra`, formerly the branch
`legacy/pre-mastra`): PM2 `invest-agent-mastra`, runtime
`/home/claude/invest-agent-mastra`, port `23655`, with `mastra-portal` on
`23657/23658`. Use the current production facts above for deployment and
diagnosis; preserve production `.env`, SQLite, Workspaces, reviews, state, and
WeChat bindings.

### Product And Investment Method

| Document | Use It For |
| --- | --- |
| [strategy-simulation-design.md](./strategy-simulation-design.md) | 产品设计草案（2026-09-19）：对话澄清与开启、初始净值 1 的日频策略模拟、Portal 日/周记录、进化建议及多模拟分阶段验收；尚未实现 |
| [backtest-v0.2-design.md](./backtest-v0.2-design.md) | T-826 现行实施契约：可复用执行协议、动态数据准入与快照、Qlib 账户级回测、最少确认和按需操盘记录；实现状态以 current-state 为准 |
| [02-investment-methodology.md](./02-investment-methodology.md) | User investment methodology reference |
| [04-core-workflows.md](./04-core-workflows.md) | Core loops across monitoring, alerts, reviews, screening, and feedback |
| [best-effort-answering-design.md](./best-effort-answering-design.md) | Accepted default-data and evidence-bounded answering principle: graceful degradation, explicit methodology, strict-request boundary, capability-gap handling, and rollout acceptance |
| [default-data-methodology-implementation-brief.md](./default-data-methodology-implementation-brief.md) | Execution brief for default usable data and explicit methodology across chat, reports, files, automations, and Portal |
| [investment-model-design.md](./investment-model-design.md) | Investment model as user-facing configuration center |
| [trading-strategy-design.md](./trading-strategy-design.md) | Implemented strategy entity and plan linkage, two-gate confirmation, and explicit unimplemented workflow boundary |
| [personas/README.md](./personas/README.md) | Persona index |
| [personas/lao-zhang.md](./personas/lao-zhang.md) | User empathy and product judgment aid |

### P-17 Convergence Decisions (2026-08)

> ⚠️ 项目身份标注（2026-09-02 owner 裁决）：P-17（旧投研助手）已于 2026-08-28 归档，用户与数据全部迁入 P-33。P-33 走**现役深化**路线：主线 = 产品稳定 + 好用（服务客户在产品内打磨投资策略），选股产品化只是其中一部分而非单点主线；配合客户商业化，当前不启动。P-17 决策书已移至 [archive/2026-10-consolidation/](./archive/2026-10-consolidation/)，仅作历史决策与证据参照。

| Document | Use It For |
| --- | --- |
| [archive/2026-10-consolidation/p17-convergence-positioning-2026-08.md](./archive/2026-10-consolidation/p17-convergence-positioning-2026-08.md) | P-17 历史收敛决策，保留作方向来源 |
| [archive/2026-10-consolidation/p17-convergence-mg-core-loop-2026-08.md](./archive/2026-10-consolidation/p17-convergence-mg-core-loop-2026-08.md) | P-17 历史 MG 核心闭环，保留作证据来源 |
| [archive/2026-10-consolidation/p17-convergence-execution-draft-2026-08.md](./archive/2026-10-consolidation/p17-convergence-execution-draft-2026-08.md) | P-17 历史执行草案，不作为当前路线图 |
| [p17-weekly-meeting-2026-08-22-slides.html](./p17-weekly-meeting-2026-08-22-slides.html) | 08-22 周会团队内部场幻灯片（T-308 产物）：架构、项目情况、使用数据、定位与里程碑 |

### Runtime, Workspace, And Security

| Document | Use It For |
| --- | --- |
| [system-overview.md](./system-overview.md) | Fast architecture map and ownership boundaries |
| [service-tools-mcp.md](./service-tools-mcp.md) | Codex ACP service-tools MCP contract, tool list, and smoke verification |
| [table-ownership.md](./table-ownership.md) | SQLite table ownership: service / workspace / discard |
| [23-multi-user-sandbox-design.md](./23-multi-user-sandbox-design.md) | Sandbox token, permission, audit, and isolation model |
| [composite-indicator-system.md](./composite-indicator-system.md) | Implemented L1, L3a and L3b indicator contracts, acknowledgement gate, and runtime red lines |
| [onboarding-draft-commit-design.md](./onboarding-draft-commit-design.md) | Draft confirmation, frozen commit, retry, and completion-notification contract |
| [context-and-prompt-architecture.md](./context-and-prompt-architecture.md) | Current context layering and prohibited service-side context wrapping |
| [workspace-compatibility.md](./workspace-compatibility.md) | Read-only preflight, managed-asset ownership, backup, migration and rollback contract for existing user Workspaces |
| [agent-space-workspace-exit-design-v3.md](./agent-space-workspace-exit-design-v3.md) | 当前执行权威：拆分用户资产、方法、技能、任务、对话与 Agent 状态；Agent 空间控制面、隔离迁移、真实切换及旧 Workspace 退出 |
| [agent-space-execution/](./agent-space-execution/) | v3 的 W0-W7 可派发执行稿：权威源基线、领域契约、方法资产、技能目录、运行时、任务状态、隔离演练与 owner 切换 |
| [agent-space-execution/local-mirror-test-playbook-20261005.md](./agent-space-execution/local-mirror-test-playbook-20261005.md) | 本地 production-mirror 常态化测试手册：启动、健康检查、用户切换、工作流顺序、证据边界与生产前门槛 |
| [agent-space-execution/T566-issue-consolidation-20261005.md](./agent-space-execution/T566-issue-consolidation-20261005.md) | T-561/T-562/T-565 体验与工作流问题总表、优先级、证据性质和推进顺序 |
| [agent-space-execution/T567-strategy-improvement-candidate-20261005.md](./agent-space-execution/T567-strategy-improvement-candidate-20261005.md) | MG 判断到行动的策略改进候选草案；仅供确认和隔离回放，不自动采用 |
| [agent-space-execution/T567-strategy-improvement-replay-20261005.md](./agent-space-execution/T567-strategy-improvement-replay-20261005.md) | T-567 隔离回放记录：有效数据缺口样本、夹具缺口和后续回放门槛 |
| [open-work-items.md](./open-work-items.md) | 当前工作台账；W8 记录本地镜像默认路径与生产只读 MCP 桥接待办 |
| [agent-space-execution/T524-current-state-and-next-work.md](./agent-space-execution/T524-current-state-and-next-work.md) | T-524 三用户生产灰度后的当前状态、线上观察线与本地 Agent 空间可视化路线 |
| [agent-space-user-product-design.md](./agent-space-user-product-design.md) | 用户资产管理与失败告知 GUI 正式设计：工作空间双 Tab、文件/自动化升级、待处理、问题对话、纠错候选与本地 111 验证门槛（T-537~T-541 的上游依据） |
| [agent-space-execution/T537-p0-baseline.md](./agent-space-execution/T537-p0-baseline.md) | T-537 P0 基线：111 隔离副本来源与校验、隔离环境（runtime 23660/Portal 3110/假投递）启动与自检方式 |
| [agent-space-execution/T537-gap-analysis.md](./agent-space-execution/T537-gap-analysis.md) | 现有 API/页面/表 vs 正式设计的逐项差距清单（T-538~T-541 契约输入） |
| [agent-space-execution/T538-execution-report.md](./agent-space-execution/T538-execution-report.md) | T-538 工作空间方法/Skills GUI 执行报告（connector 协议、portal-actions、/workspace 页面、111 构造） |
| [agent-space-execution/T539-execution-report.md](./agent-space-execution/T539-execution-report.md) | T-539 失败告知/通知偏好执行报告（attention 事实、T-479 恢复默认静默、待处理页、详情四块） |
| [agent-space-execution/T540-execution-report.md](./agent-space-execution/T540-execution-report.md) | T-540 问题对话与纠错候选执行报告（候选工具面、结构性断言、批准生效链） |
| [agent-space-execution/T541-acceptance-report.md](./agent-space-execution/T541-acceptance-report.md) | T-541 端到端验收报告（e2e 20/20、owner 复核清单、生产发布建议）；旧面板退出方案见同目录 T541-legacy-panel-exit-plan.md |
| [agent-self-correction-workspace-design.md](./agent-self-correction-workspace-design.md) | T-524 v2 历史设计：Agent 工作状态、经验/工作说明、承诺与履约的已确认语义；总体执行顺序以 v3 为准 |
| [workspace-backup-operations.md](./workspace-backup-operations.md) | 每日工作区备份范围、allowlist、排除项、加密与恢复门禁 |
| [disaster-recovery-restore-sop.md](./disaster-recovery-restore-sop.md) | 灾备恢复 SOP：纯用户数据快照的真实恢复路径、验收清单与门禁（T-415 2026-09-07 演练验证） |
| [version-snapshot-and-assisted-rollback-plan.md](./version-snapshot-and-assisted-rollback-plan.md) | Release snapshot, known-good retention, standard deploy/code rollback, and audited AI-assisted Workspace recovery |
| [t194-maintenance-window-handoff.md](./t194-maintenance-window-handoff.md) | Current T-194 release/rollback demonstration, evidence capture, human gate, and Personal OS completion handoff |

### Watch Runtime And Scheduler

| Document | Use It For |
| --- | --- |
| [watch-runtime-phased-implementation.md](./watch-runtime-phased-implementation.md) | Current watch runtime source: scheduler, market-watch, rule catalog/API, independent rule-alert-check |
| [scheduled-message-retry-and-expiry-plan.md](./scheduled-message-retry-and-expiry-plan.md) | Implementation plan for generation retry, delivery retry, message expiry, idempotency, and recovery without stale-message disturbance |

For scheduled-task or push-delivery operations, use the project-only skill `.codex/skills/scheduler-push-debug`.

已完成的 2026-07-23 生产修复收敛与 scheduler 验收记录见 [production-reconciliation-release-gate.md](./archive/production-reconciliation-release-gate.md)；当前火山云代码发布、真实 Workspace 迁移和回滚基线见 [workspace-compatibility.md](./workspace-compatibility.md)。

### User Portal

| Document | Use It For |
| --- | --- |
| [user-portal.md](./user-portal.md) | Current ownership, workspace browser, interaction, HTTP and deployment contract |
| [user-portal-protocol.md](./user-portal-protocol.md) | Exact current relay envelope, commands, payloads, scope rules, attachments, artifacts, and workspace file protocol |
| [user-asset-library-and-general-automation-design.md](./user-asset-library-and-general-automation-design.md) | Proposed user asset-library and general-automation product/system design |
| [user-asset-library-and-general-automation-tasks.md](./user-asset-library-and-general-automation-tasks.md) | Execution-ready work packages and acceptance handoff for the asset-library/automation design |
| [automation-portal-list-template-management-design.md](./automation-portal-list-template-management-design.md) | Portal task/run views, search, templates, batch lifecycle actions, responsive behavior, and API increments |

Initial Portal design, completed work packages and acceptance records are under `archive/portal/2026-07/` and are not implementation inputs.

### Platform Administration

| Document | Use It For |
| --- | --- |
| [platform-partner-admin-design.md](./platform-partner-admin-design.md) | Implemented Owner/Partner roles, authentication, Partner allowlist APIs, page boundary, and deployment limitation |

### Data Sources

| Document | Use It For |
| --- | --- |
| [data-source-policy-decision.md](./data-source-policy-decision.md) | Accepted data-source policy and cost posture |
| [data-provider-cost-evaluation.md](./data-provider-cost-evaluation.md) | Provider cost bands and build-vs-buy decision support |
| [archive/2026-10-consolidation/doubao-search-integration-plan.md](./archive/2026-10-consolidation/doubao-search-integration-plan.md) | Historical Doubao Search Custom proposal; currently disabled and not a production capability |
| [mcp-registry-and-agent-tooling-refactor-plan.md](./mcp-registry-and-agent-tooling-refactor-plan.md) | MCP registration, Agent-owned research, scheduler simplification, and narrow deterministic rule facts (WP0-WP8 completed) |
| [mcp-refactor-wp0-baseline.md](./mcp-refactor-wp0-baseline.md) | Refactor WP0 baseline: consumer matrix, conflict-item status table, test baseline |
| [mcp-refactor-wp6-rule-decision.md](./mcp-refactor-wp6-rule-decision.md) | WP6 non-price rule retirement decision and rationale |
| [mg-screening-timeout-recovery-plan.md](./mg-screening-timeout-recovery-plan.md) | mg 选股超时的预算、批量历史数据、终态收敛、超时层级与 Portal 消息协调修复方案 |
| [custom-formula-historical-screening-research.md](./custom-formula-historical-screening-research.md) | User-defined formula, point-in-time A-share screening requirements, evidence, scope, and phased delivery boundary |

> **Note**: The superseded capability-plane extraction plan and its execution records have been moved to [archive/](./archive/) for audit. Its capability contracts and fixture runners remain in use and are inherited by the refactor plan.

### Operations

Repeatable operational actions are kept as project-only skills under `.codex/skills/`, not global skills:

- `.codex/skills/volcano-ops`: Volcano Cloud deploy, rollback, production health, and runtime migration operations.
- `.codex/skills/scheduler-push-debug`: scheduled reviews, market-watch, rule inspection, push queue, and WeChat delivery diagnosis.
- `.codex/skills/service-api-change`: sandbox, portal, MCP, Platform, and deterministic service API changes.
- `.codex/skills/db-migration`: SQLite schema, table ownership, migration, backfill, and production DB rollout safety.
- `.codex/skills/invest-eval`: audit-driven evaluation, evidence review, and issue classification.
- `.codex/skills/audit-driven-diagnosis`: read-only diagnosis across a specified time range, with case evidence, problem clustering, root-cause confidence, and human review handoff.
- `.codex/skills/onboarding-flow-eval`: onboarding continuous workflow run, log audit, workspace state audit, and issue classification.
- `.codex/skills/screening-flow-eval`: screening, candidate risk scan, observation-pool write, and watchlist-conversion evaluation.
- `.codex/skills/eval-instance-cleanup`: retained evaluation user/workspace inspection and permanent cleanup after a completed run.
- `.codex/skills/local-runtime-restart`: restart and verify the PM2-managed local runtime on port `22655`.

Long runbooks that were formerly under `docs/` have been moved into the corresponding skill `references/` directory so the execution path and detailed operating notes stay together.

火山云当前操作入口是 `.codex/skills/volcano-ops/references/server-deployment.md`。普通版本只走代码发布；真实 Workspace 的模板差异只读报告，不自动覆盖。明确采用具体模板资产时，需同时遵循 [workspace-compatibility.md](./workspace-compatibility.md) 的逐用户、逐文件确认、备份和单点验收。

### User Evidence And Acceptance

| Document | Use It For |
|---|---|
| [mg-data-capability-gap-statistics.md](./mg-data-capability-gap-statistics.md) | 火山云 mg 用户对话提取出的平台数据能力缺口、证据索引和优先级 |
| [mg-platform-capability-gap-test-cases.md](./mg-platform-capability-gap-test-cases.md) | 针对数据服务、来源质量、回测和送达闭环的可验收平台测试 |
| [mg-classic-user-requirement-test-cases.md](./mg-classic-user-requirement-test-cases.md) | 从 mg 经典自然语言需求抽取的端到端用户场景测试 |
| [mg-s1-chip-control-replay-2026-09-06.md](./mg-s1-chip-control-replay-2026-09-06.md) | T-484 执行记录：mg 控盘度 V1.2-S1 最小回放（120 格、冻结口径、逐因子差异、S1 裁定 G-A~G-I、go 有条件）；工件在 data/t484-s1/ |

### Intent Pack

[project-intent-pack/](./project-intent-pack/) is a reusable product/architecture intent pack for downstream agents. Use it when another agent needs to understand what the project is trying to preserve, not when you need line-by-line implementation instructions.

## Directory Grouping

Current files are still mostly flat to avoid breaking many existing links. Conceptually, read them as these groups, and use the target directory names if a future cleanup physically moves files:

| Group | Target Directory | Current Location |
| --- | --- | --- |
| Product | `docs/product/` | `02-*`, `04-*`, `investment-model-*`, `trading-strategy-*`, `personas/` |
| Runtime | `docs/runtime/` | `system-overview.md`, `table-ownership.md`, `23-*`, `composite-*`, `market-data-*`, `watch-runtime-*` |
| Portal | `docs/portal/` | `user-portal-*` |
| Operations | `.codex/skills/` | project-only operational skills with optional `references/` runbooks |
| Quality | `docs/quality/` | `quality/` |
| Intent Pack | `docs/project-intent-pack/` | `project-intent-pack/` |
| Archive | `docs/archive/` | `archive/` |

If the docs are physically moved later, preserve compatibility links or update every reference in the same change.

## Do Not Read Unless Archaeology

Avoid [archive/](./archive/) for current implementation. It contains:

- historical execution plans;
- dated test records;
- old architecture proposals;
- superseded migration plans;
- detailed experiments;
- previous runtime, platform, and triage directions.

Archive material can explain how a decision emerged, but the current decision must live in `AGENTS.md`, this README, or one of the current source-of-truth documents above.

## Keep Or Archive Rule

A document may stay outside `docs/archive/` only if it helps an agent make current implementation, verification, operation, or product-boundary decisions.

Archive it if it is historical, superseded, mainly a dated record, or useful only as background. When in doubt, archive the long record and keep the current decision in a short current document.

Retired service-owned market-data source code and historical design docs are archived under [archive/service-market-data-retirement-2026-07-31](./archive/service-market-data-retirement-2026-07-31/). Current ACP market facts should come from the external `market-data-tool` MCP.
