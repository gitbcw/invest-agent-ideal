# Invest Agent 开发 Agent 入口

Invest Agent 是一个网页端（Portal）优先的投资决策助手，自动化通知对已在设置页绑定 QQ 的用户走 QQ 官方 Bot、其余走微信（管理员可强制全部走微信），微信仍承担轻量沟通渠道。本文件只保留开发 Agent 必须始终遵守的项目红线；当前文档索引见 [docs/README.md](docs/README.md)，需要项目事实或领域契约时再按索引查找。

## Agent-first 上下文入口

进入本项目先读 [docs/agent-context-quickstart.md](docs/agent-context-quickstart.md)。本项目首先是在开发一个 Agent 系统，而不是把投资判断全部硬编码成规则的量化系统：用户方法与 Skills 承载业务语义，Agent 负责理解、研究、判断和解释，服务/MCP 负责确定性事实、权限、确认、审计和运行边界。投资分析默认是有证据边界的参考，不是绝对准确结论。

当一个问题看起来可以“结构化”时，先判断是不是上下文、Skill 或方法缺失；不要为了可计算而替用户决定投资口径或创建业务节点。只有服务需要审计、聚合、调度、恢复或版本绑定时，才增加通用记录或确定性契约。

## 全局红线

- 不得未经用户明确授权替换、删除或迁移生产 `.env`、SQLite、真实 Workspace、`reviews/`、`.state/` 或微信状态；普通发布只能同步代码、模板和构建输入。
- 真实 Workspace 的 `AGENTS.md`、Skills、方法、配置和产物属于用户实例。模板差异只能报告；采用具体模板资产必须逐用户、逐文件确认并先备份。
- 访问控制、scope、确认、审计、调度和推送等安全保证必须由服务/MCP 层强制，不能把 Skill 或文档文本当作安全边界。
- 当前生产维护与发布基线是 `main`（2026-08-28 由 `feat/mastra-migration` 晋升；旧系统线归档为标签 `archive/pre-mastra`，原分支 `legacy/pre-mastra` 已删除）。除非用户明确要求，不得把 `archive/pre-mastra`、旧系统或旧端口当作生产目标。快照、冻结标签和历史分支仅用于审计、比较和回滚。
- 正式 Portal 由本仓库 `apps/portal`（PM2 `mastra-portal`，生产目录 `/home/claude/invest-agent-mastra/apps/portal`）承担，随 `scripts/deploy-volcano.sh` 的构建感知流程发布（2026-08-24 用户裁决）。旧 `invest-agent-portal` 仓库仅作审计与历史参照（服务器目录 `/home/claude/invest-agent-portal` 已于 2026-08-28 删除），不得当作生产目标。`test-projects/` 下的任何项目均不得作为 Portal 实现、验收证据或生产发布源；操作 Portal 发布前必须核对当前仓库与分支身份。
- `docs/archive/` 仅用于考古，除非当前权威文档明确引用。不得根据历史方案推翻当前契约。
- 保留用户已有工作树改动；不得用 reset、checkout、批量覆盖或无关重构清除它们。

红线里能判定的部分由仓库根的 `npm run check:guardrails` 强制（Portal 不引用运行时内部、`test-projects/` 不作实现来源、不引用已退役的生产目标、发布只同步代码且不推送）。授权类的红线检查不出来，仍然靠执行的人。

## 纠正之后

Agent 犯的错被纠正后，按顺序问三个问题，停在第一个答“能”的地方：

1. 能不能改代码或脚本，让这个错误根本写不出来。
2. 能不能写成确定性检查：lint 规则、编译选项、测试，或 `npm run verify` 里的检查脚本。
3. 都不能，才写进说明，并且只写需要判断的部分。

写在说明里的警告没有强制力，Agent 还会把它过度套用。清单与做法见 [docs/quality/code-layers-2026-12-08.md](docs/quality/code-layers-2026-12-08.md)。

命令以 `package.json` 为准；当前运行时职责以 [docs/system-overview.md](docs/system-overview.md) 为准；可重复的工程与运维流程以项目 `.codex/skills/` 为准，其中 AI 应用故障诊断走 [ai-application-diagnosis](.codex/skills/ai-application-diagnosis/SKILL.md)（竞争性因果假设 + 最小验证实验持续降低不确定性；Context First 仅为先验偏好而非固定流程）。
