# Invest Agent Docs

本目录只保留能影响今天的开发、验收、运维和产品边界判断的文档。历史计划、实验、测试记录、迁移说明和被取代的决策都在 [archive/](./archive/)，除非现行文档明确指向，否则不作为新实现的输入。当前文档与归档冲突时，以 `AGENTS.md`、本页、`current-state.md` 和明确标注为现行的领域文档为准。

## 文档状态约定

当前契约/现行指导可直接影响今天的决策；草案/设计不代表已实现；执行记录/验收记录是某次变更的证据，不等于系统全貌；历史归档仅用于考古、审计和理解决策来源。留在 `archive/` 之外的条件：文档能帮助 Agent 做出当前的实现、验证、运维或产品边界决策。

## 入口

进入项目先读 quickstart，需要项目事实时再按下面的索引查。

| 文档 | 用途 |
| --- | --- |
| [agent-context-quickstart.md](./agent-context-quickstart.md) | Agent 进入项目的最短上下文入口：Agent-first 定位（Skill/方法承载投资语义，Agent 提供参考判断，服务/MCP 承担确定性边界） |
| [current-state.md](./current-state.md) | 当前状态总览：项目阶段、方向裁决、各任务线的实现与验证状态 |
| [system-overview.md](./system-overview.md) | 10 分钟架构地图、运行时职责与所有权边界（当前基线：`main` 上的 Mastra runtime + `apps/portal`） |
| [user-portal.md](./user-portal.md) | Portal 当前契约：所有权、工作空间浏览、交互、HTTP 与部署 |
| [service-tools-mcp.md](./service-tools-mcp.md) | 服务层 MCP 契约与工具清单：确认写入、服务状态读取与权限边界 |
| [table-ownership.md](./table-ownership.md) | SQLite 表归属：服务 / Workspace / 待丢弃 |
| [open-work-items.md](./open-work-items.md) | 待办工作项清单（owner 口述，Agent 维护）：既有工作项的事实与历史状态；新工作从此追加 |
| — | 项目身份：P-17（旧投研助手）已于 2026-08-28 归档，用户与数据全部迁入 P-33；P-33 走现役深化路线，P-17 决策书仅作历史参照 |
| [apps/portal/docs/production-runbook.md](../apps/portal/docs/production-runbook.md) | Portal 生产运维手册（待重写） |
| `.codex/skills/volcano-ops/references/server-deployment.md` | 火山云当前操作入口：代码发布、健康检查、回滚；普通版本只走代码发布 |

生产 `.env`、SQLite、真实 Workspace、`reviews/`、`.state/` 与微信状态不随普通发布变更；真实 Workspace 的模板差异只读报告，需要采用时遵循 [workspace-compatibility.md](./workspace-compatibility.md) 的逐用户、逐文件确认、备份和单点验收。

## 现行契约与设计

### 架构与运行时

| 文档 | 用途 |
| --- | --- |
| [adr-mastra-runtime-portal-monorepo.md](./adr-mastra-runtime-portal-monorepo.md) | ADR：Mastra Runtime 与 Portal 同仓，生产发布源为 `main` |
| [mastra-architecture-baseline.md](./mastra-architecture-baseline.md) | Mastra 架构基线：已验证的拓扑、分层、数据架构、能力面清单与已确认方向 |
| [context-and-prompt-architecture.md](./context-and-prompt-architecture.md) | Mastra runtime 的上下文组装分层、多轮历史、系统指令与方法论 Skills 归属；存量项目 Skill 播种流程 |
| [mastra-observability-contract.md](./mastra-observability-contract.md) | Mastra Runtime 可观测性契约：`agent_traces` 为权威执行表，各业务表归属不变 |
| [mastra-backup-snapshot-test-policy.md](./mastra-backup-snapshot-test-policy.md) | 用生产灾备快照验证真实数据兼容性的强制边界（快照只作复制源，不得写入） |
| [tool-injection-strategy.md](./tool-injection-strategy.md) | 工具注入策略：两段式发现（交互轮给模型看多少工具、长尾能力如何按需到达） |
| [model-routing-and-context-governance-roadmap.md](./model-routing-and-context-governance-roadmap.md) | 模型路由与上下文治理演进规划：现状定位、P1–P5 摩擦驱动路线图与不做清单 |
| [23-multi-user-sandbox-design.md](./23-multi-user-sandbox-design.md) | 多用户沙箱当前契约：用户隔离、授权、确认和审计边界 |
| [platform-partner-admin-design.md](./platform-partner-admin-design.md) | Platform Owner / Partner 当前契约：账号、RBAC、Partner 聚合面和部署边界 |
| [external-mcp-registry-generalization-plan.md](./external-mcp-registry-generalization-plan.md) | 外部 MCP 注册表现行契约：已注册的外部 server 与 registry 强制的行为 |
| [data-source-policy-decision.md](./data-source-policy-decision.md) | 已接受的数据源策略与成本姿态 |
| [mcp-registry-and-agent-tooling-refactor-plan.md](./mcp-registry-and-agent-tooling-refactor-plan.md) | MCP 注册、Agent 自主研究、scheduler 简化与窄确定性规则事实（WP0–WP8 已完成并验收） |
| [mcp-refactor-acceptance-follow-up-tasks.md](./mcp-refactor-acceptance-follow-up-tasks.md) | MCP 重构独立验收后提出的修复任务 |
| [composite-indicator-system.md](./composite-indicator-system.md) | 复合指标系统当前契约：已实现的 L1、L3a、L3b 能力与安全边界 |
| [onboarding-draft-commit-design.md](./onboarding-draft-commit-design.md) | Onboarding 草稿确认与统一提交当前契约：草稿状态机与提交不变量 |
| [preset-system-design.md](./preset-system-design.md) | 预设对象体系设计：通用能力 + 个性化配置，预设注册表与 `applyPreset` |
| [cost-statistics-design.md](./cost-statistics-design.md) | 开销统计设计：按模型计价表、写入时计价、管理端开销视图；人民币计价与统计起点切换 |
| [conversation-coherence-state-design.md](./conversation-coherence-state-design.md) | 会话逻辑连贯性补齐设计（已实现） |
| [run-diagnostic-view-contract.md](./run-diagnostic-view-contract.md) | 一次运行诊断视图契约：从 traceId 串起对话、工具、审计、调度、产物和投递 |
| [conversation-history-repair-plan.md](./conversation-history-repair-plan.md) | 对话历史修复计划（T-187 对话记录历史规则核验） |
| [user-config-mutation-closure-audit.md](./user-config-mutation-closure-audit.md)、[user-config-mutation-closure-implementation-brief.md](./user-config-mutation-closure-implementation-brief.md) | 用户配置变更闭环的审计与补全实施任务书：普通对话能否完成读取、草案、确认、写入、回读与审计 |
| [workspace-compatibility.md](./workspace-compatibility.md) | 旧 Workspace 兼容预检与受控升级：只读预检、受管资产所有权、备份、迁移与回滚 |
| [workspace-user-asset-transparency-refactor-plan.md](./workspace-user-asset-transparency-refactor-plan.md) | Workspace 用户资产透明化与确认流收敛的小重构方案（执行契约 v1） |

### 自动化、调度与投递

| 文档 | 用途 |
| --- | --- |
| [watch-runtime-phased-implementation.md](./watch-runtime-phased-implementation.md) | 盘中巡检与定时任务当前契约：scheduler、market-watch、规则目录/API、独立规则告警检查 |
| [scheduled-flows-to-automation-design.md](./scheduled-flows-to-automation-design.md) | 复盘/盯盘任务化与偏好映射设计：任务模型扩展、偏好字段映射、迁移阶段 |
| [scheduled-message-retry-and-expiry-plan.md](./scheduled-message-retry-and-expiry-plan.md) | 定时消息重试与有效期实施计划：生成重试、投递重试、消息过期、幂等与恢复 |
| [scheduled-claim-lease-and-review-handoff-implementation-brief.md](./scheduled-claim-lease-and-review-handoff-implementation-brief.md) | 调度 Claim 租约与复盘 Prepare 交接实施简报 |
| [automation-task-interaction-design.md](./automation-task-interaction-design.md) | 用户自动化任务交互设计：已实现的 CSV/XLSX 文件维护首期，保留作旧任务兼容参考 |
| [automation-portal-list-template-management-design.md](./automation-portal-list-template-management-design.md) | 自动化 Portal 列表、模板与批量管理设计（设计提案） |
| [automation-workbook-schema-contract.md](./automation-workbook-schema-contract.md) | 工作簿 schema 契约（T-480）：expectedSchema 绑定、编辑自动快照、模型前快速失败、rollover 结构检查 |
| [automation-failure-notify-design.md](./automation-failure-notify-design.md) | 自动化失败/恢复通知契约（T-479）：首次失败 + 恢复合并、幂等键、文案模板与验收映射 |
| [attention-triage-and-delivery-guidance-design-20261019.md](./attention-triage-and-delivery-guidance-design-20261019.md) | 待处理分级与交付建议设计：区分任务失败与成果已生成但无法送达的交付记录 |

### 选股、复盘与回测

| 文档 | 用途 |
| --- | --- |
| [screen-current-flow.md](./screen-current-flow.md) | 选股与复盘重新设计前的现状底稿（T-836 / T-837）：入口、会话、模型预算、产出校验与硬限制 |
| [review-method-design.md](./review-method-design.md) | 复盘方法与结果存储设计（T-837）：复盘方法 → 方法契约 → 结果落 SQLite → 按输出形态展示 |
| [backtest-v0.2-design.md](./backtest-v0.2-design.md) | 完整策略回测与按需操盘记录 v0.2（T-826 实施契约） |
| [agent-space-execution/T823-T837-review-consolidation-20261205.md](./agent-space-execution/T823-T837-review-consolidation-20261205.md) | 复盘线任务总表（T-823 / T-837）：现状、待裁决项、待补事实、候选工作与不做项 |
| [agent-space-execution/T826-local-mirror-walkthrough-20261130.md](./agent-space-execution/T826-local-mirror-walkthrough-20261130.md) | T-826 本地镜像走查记录：完整回测与按需操盘记录 |
| [agent-space-execution/T836-local-mirror-screen-20261205.md](./agent-space-execution/T836-local-mirror-screen-20261205.md) | T-836 选股本地镜像实验记录 |
| [custom-formula-historical-screening-research.md](./custom-formula-historical-screening-research.md) | 用户自定义公式、时点正确的 A 股截面选股需求调研与分期交付边界 |
| [strategy-indicator-roadmap.md](./strategy-indicator-roadmap.md) | 客户策略指标化统一路标：终局、现状盘点、S0–S3 阶段与待验证项 |
| [mg-screening-timeout-recovery-plan.md](./mg-screening-timeout-recovery-plan.md) | mg 选股超时与数据批量能力修复方案 |

### Portal、用户产物库与工作空间

| 文档 | 用途 |
| --- | --- |
| [user-portal-protocol.md](./user-portal-protocol.md) | Portal 命令契约：relay envelope、命令、载荷、scope 规则、附件、制品与工作空间文件协议 |
| [user-asset-library-contract.md](./user-asset-library-contract.md) | 用户产物库与通用自动化契约（WP0 冻结版，契约版本 `2026-08-05`） |
| [user-asset-library-and-general-automation-design.md](./user-asset-library-and-general-automation-design.md) | 用户产物库与通用自动化产品/系统设计（提议设计） |
| [user-asset-library-and-general-automation-tasks.md](./user-asset-library-and-general-automation-tasks.md) | 产物库与通用自动化的可派发工作包与验收交接 |
| [user-file-library-quota-and-preview-execution-plan.md](./user-file-library-quota-and-preview-execution-plan.md) | 「我的文件」配额、映射与预览执行计划（已执行并验收） |
| [agent-space-user-product-requirements-confirmation.md](./agent-space-user-product-requirements-confirmation.md) | 需求确认书：用户资产管理与失败告知 GUI（owner 已确认） |
| [agent-space-user-product-design.md](./agent-space-user-product-design.md) | 用户资产管理与失败告知产品设计：工作空间双 Tab、待处理、问题对话与纠错候选 |
| [agent-space-workspace-exit-design-v3.md](./agent-space-workspace-exit-design-v3.md) | Agent 空间与旧 Workspace 退出设计 v3：对象拆分与运行时切换的执行权威；其 W0–W7 执行包已于 2026-12-08 归档 |
| [agent-space-execution/local-mirror-test-playbook-20261005.md](./agent-space-execution/local-mirror-test-playbook-20261005.md) | 本地 production-mirror 常态化测试手册：启动、健康检查、用户切换、工作流顺序与生产前门槛 |

`agent-space-execution/` 现在只保留本地镜像手册和 T-82x 记录；W0–W7 执行包与 T-53x–T-57x 验收记录已于 2026-12-08 移入 `archive/2026-12-business-slimming/agent-space-execution/`。

### 产品与投资方法

| 文档 | 用途 |
| --- | --- |
| [02-investment-methodology.md](./02-investment-methodology.md) | 用户投资方法论：AI 个性化分析、选股报告、提醒规则和复盘反馈的基础 |
| [04-core-workflows.md](./04-core-workflows.md) | 核心业务流程：监控、提醒、复盘、选股、反馈各闭环 |
| [investment-model-design.md](./investment-model-design.md) | 投资模型：面向用户的配置中心（v1 轻量容器） |
| [trading-strategy-design.md](./trading-strategy-design.md) | 交易策略当前契约：已实现的策略实体、预案关联、两道确认与未实现的工作流边界 |
| [best-effort-answering-design.md](./best-effort-answering-design.md) | 证据边界内尽力回答：已采纳的产品原则（优雅降级、显式口径、严格请求边界） |
| [default-data-methodology-implementation-brief.md](./default-data-methodology-implementation-brief.md) | 默认可用数据与显式口径实施简报（历史简报，Mastra 承接见上下文与提示词架构） |
| [business-workflow-panorama.md](./business-workflow-panorama.md) | 业务工作流全景图 v0：基于 14 天生产数据的历史工作流输入，未定稿 |
| [personas/README.md](./personas/README.md)、[personas/lao-zhang.md](./personas/lao-zhang.md) | 可执行用户画像：产品共情与产品判断辅助 |
| [project-intent-pack/](./project-intent-pack/README.md) | 实现无关的业务意图规格：系统意图、业务架构、功能规格、实施标准、经验与取舍、不要继承项、Agent 指引 |

### 治理、评估与质量

| 文档 | 用途 |
| --- | --- |
| [ai-system-governance-principles.md](./ai-system-governance-principles.md) | Invest Agent AI 系统治理上位原则：评估反馈、服务护栏、韧性、观测、灰度发布与回滚边界（当前治理基线） |
| [AI应用复杂系统管理落地方案.md](./AI应用复杂系统管理落地方案.md) | 方法论素材，非执行规范；执行口径以治理上位原则为准 |
| [governance-assessment-matrix.md](./governance-assessment-matrix.md) | G1–G5 / L1–L4 治理证据矩阵与复核规则（评估台账，不是执行任务清单） |
| [ai-application-operating-loop.md](./ai-application-operating-loop.md) | AI 应用运营环方法论：REALITY→PRODUCTION 九段环，逐段现状/目标/缺口（v0.3 草稿） |
| [evaluation-deepening-plan.md](./evaluation-deepening-plan.md) | 评估深化方案：程序性 + AI 效果两层、ED-P1 错误分析 → ED-P2 rubric → ED-P3 judge |
| [evaluation-assets-registry.md](./evaluation-assets-registry.md) | 评估资产登记表：版本化评估场景与可复核契约 |
| [evaluation-rubric-industry-review.md](./evaluation-rubric-industry-review.md)、[evaluation-rubric-intraday-watch.md](./evaluation-rubric-intraday-watch.md) | 产出质量 Rubric：行业复盘简报、盘中盯盘简报（ED-P2 两个试点） |
| [evaluation-driven-agent-engineering-reference-2026-09.md](./evaluation-driven-agent-engineering-reference-2026-09.md) | 前沿参考资料（非执行规范）：Evaluation-Driven Agent Engineering 与本项目对照 |
| [failure-taxonomy.md](./failure-taxonomy.md) | 失败分类法 v1.1：六层 16 类，失败知识的单一入口 |
| [semantic-change-regression-gate.md](./semantic-change-regression-gate.md) | 语义变更回归门：两级门与 SCR 轻量记录模板 |
| [customer-friction-signal-collection-design.md](./customer-friction-signal-collection-design.md) | 客户体验受阻信号自动采集机制：信号源、数据模型、三级产出与落地分期 |
| [isolated-fault-drill-matrix.md](./isolated-fault-drill-matrix.md) | 四类隔离故障演练的注入点、终态、副作用和通过门槛 |
| [release-governance-evidence-template.md](./release-governance-evidence-template.md) | 发布治理证据模板：变更影响、验证、灰度、观测、回滚和 go/no-go |
| [bad-case-record-template.md](./bad-case-record-template.md) | Bad Case 记录模板：证据、归因、修复、回归和回滚 |
| [bad-cases/](./bad-cases/) | Bad Case 记录：[BC-20260821-001](./bad-cases/BC-20260821-001-long-conversation-coherence-latency.md)、[BC-20260823-001](./bad-cases/BC-20260823-001-chips-snapshot-premature-gap.md)、[BC-20260824-001](./bad-cases/BC-20260824-001-phantom-attachment-attribution.md)、[BC-20260904-001](./bad-cases/BC-20260904-001-empty-summary-push.md)、[BC-20260913-001](./bad-cases/BC-20260913-001-method-change-empty-response.md) |
| [quality/business-slimming-2026-12-08.md](./quality/business-slimming-2026-12-08.md) | 业务瘦身清单：失去意义的业务代码、脚本与文档的只读盘点和分档建议 |
| [quality/comment-audit-2026-12-08.md](./quality/comment-audit-2026-12-08.md) | 注释审计：纠正应落成确定性检查或直接消除代码；含发布后待办 |
| [quality/test-system-health-review.md](./quality/test-system-health-review.md) | 测试体系健康审计：只保留确定性代码验证的当前基线 |
| [mg-data-capability-gap-statistics.md](./mg-data-capability-gap-statistics.md) | mg 用户对话提取出的平台数据能力缺口、证据索引和优先级 |
| [mg-platform-capability-gap-test-cases.md](./mg-platform-capability-gap-test-cases.md) | 针对数据服务、来源质量、回测和送达闭环的可验收平台测试 |
| [mg-classic-user-requirement-test-cases.md](./mg-classic-user-requirement-test-cases.md) | 从 mg 经典自然语言需求抽取的端到端用户场景测试 |

### 发布记录与周报（2026-12）

| 文档 | 内容 |
| --- | --- |
| [release-record-20261201-bd085a4.md](./release-record-20261201-bd085a4.md) | 回测终态推送增量部署 |
| [release-record-20261201-eedf809.md](./release-record-20261201-eedf809.md) | 完整策略回测与按需操盘记录（T-826）部署，含一次生产事故与回滚 |
| [release-record-20261201-f4f8884.md](./release-record-20261201-f4f8884.md) | 回测结果可视化（T-832）与复盘页随发布上线（入口隐藏） |
| [release-record-20261201-backtest-interaction.md](./release-record-20261201-backtest-interaction.md) | 回测确认复用与同步等待交互修复 |
| [release-record-20261201-backtest-protocol-precheck.md](./release-record-20261201-backtest-protocol-precheck.md) | 回测协议确认前预检与查找优先 |
| [release-record-20261201-artifact-routes-restore.md](./release-record-20261201-artifact-routes-restore.md) | 恢复记录：Portal 制品 API 路由缺失 |
| [release-record-20261202-backtest-report-chart-only.md](./release-record-20261202-backtest-report-chart-only.md) | 回测报告改为纯图表视图 |
| [release-record-20261203-extended-pool.md](./release-record-20261203-extended-pool.md) | QSSE 扩展池分级存储上线 |
| [release-record-20261208-code-governance.md](./release-record-20261208-code-governance.md) | 代码治理两轮上线：注释审计、死代码删除、ESLint 接入与缺陷修复 |
| [weekly/2026-12-04-weekly-ops.md](./weekly/2026-12-04-weekly-ops.md)、[weekly/2026-12-04-weekly-client.md](./weekly/2026-12-04-weekly-client.md) | 周报自用版与客户版（11-28 ~ 12-04） |

### 工作台账

| 文档 | 用途 |
| --- | --- |
| [open-work-items.md](./open-work-items.md) | 待办工作项清单（owner 口述，Agent 维护）：既有工作项的事实与历史状态；新工作从此追加 |

## 发布与运维

可重复的工程与运维流程以项目 `.codex/skills/` 为准（项目私有，不是全局 Skill）：

| Skill | 用途 |
| --- | --- |
| `volcano-ops` | 火山云发布、回滚、生产健康检查与运行时操作 |
| `scheduler-push-debug` | 定时复盘、盯盘、规则巡检、推送队列与微信投递诊断 |
| `service-api-change` | sandbox、Portal、MCP、Platform 与确定性服务 API 变更 |
| `db-migration` | SQLite schema、表归属、迁移、回填与生产库上线安全 |
| `ai-application-diagnosis` | AI 应用故障诊断：竞争性因果假设 + 最小验证实验 |
| `audit-driven-diagnosis` | 指定时间范围的只读诊断：案例证据、问题聚类、根因置信度 |
| `invest-eval` | 审计驱动的评估、证据复核与问题分类 |
| `onboarding-flow-eval` | Onboarding 连续工作流运行、日志审计与问题分类 |
| `screening-flow-eval` | 选股、候选风险扫描、观察池写入与转自选评估 |
| `eval-instance-cleanup` | 评估用户/工作空间的检查与用后永久清理 |
| `local-runtime-restart` | 重启并验证本机 PM2 管理的 runtime（端口 `22655`） |
| `optimize-project-context` | 基于证据、分阶段的项目 Agent 上下文清理 |

长 runbook 放在对应 Skill 的 `references/` 目录，执行路径和详细操作说明在一起。备份与恢复：[workspace-backup-operations.md](./workspace-backup-operations.md)（每日工作区备份范围与门禁）、[disaster-recovery-restore-sop.md](./disaster-recovery-restore-sop.md)（纯用户数据快照的真实恢复路径）、[version-snapshot-and-assisted-rollback-plan.md](./version-snapshot-and-assisted-rollback-plan.md)（发布快照、known-good 保留、代码回滚与受审计的 Workspace 恢复）。

## 历史

[archive/](./archive/) 收录历史执行计划、带日期的测试与评测记录、旧架构提案、被取代的迁移计划和历次方向文档；2026-12-08 业务瘦身移出的 181 份文档按来源分在 [archive/2026-12-business-slimming/](./archive/2026-12-business-slimming/)。归档材料能解释决策如何形成，但当前决策必须写在 `AGENTS.md`、本页或上面的现行文档里。
