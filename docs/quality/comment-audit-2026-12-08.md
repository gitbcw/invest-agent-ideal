# 注释审计（2026-12-08）

依据 Lauren Tan《All Code Is Slop》的方法：代码库是 Agent 最大的输入，Agent 会照抄现有模式（包括坏的）；注释不可执行、易过期，常成为绕行的辩解。每次纠正应落成确定性检查（lint 规则、类型、测试），或者直接消除那段代码。本次审计的目的不是删注释省行数，而是借注释找出背后的结构问题。

逐块明细见 [comment-audit-2026-12-08-detail.md](comment-audit-2026-12-08-detail.md)。

## 范围与结果

- 对象：`src/` 与 `apps/portal/src/` 中按关键词筛出的绕行、辩解、兼容与裁决、禁令两类注释，共 1,197 块、7,003 行，由 5 个只读审计任务逐块读代码判定。
- 生产代码注释总量的基数：7,673 行 / 113,667 行（6.8%）。

| 处置 | 块数 | 含义 |
|---|---|---|
| KEEP | 369 | 背景知识，读代码推不出来，保留 |
| TEST | 307 | 运行时或安全语义，应由确定性测试承担（多数已有等价用例，注释可压缩） |
| 误判 | 205+ | 关键词筛错，两类都不是 |
| DEL-COMMENT | 188 | 复述代码、已过期或与代码矛盾 |
| LINT | 42 | 可以表达成静态检查规则 |
| DEL-CODE | 41 | 注释辩解的那段代码可删 |
| TYPE | 24 | 应由类型或函数签名承担 |
| MOVE | 21 | 变更日志，应进文档 |

明细表中「未核实 / 未确认」的条目尚未复核。

## 本次已处理

以下四项由主 Agent 读代码核实后修复。

| 问题 | 位置 | 修复 |
|---|---|---|
| onboarding 代理允许浏览器指定任意 `instanceId`，登录用户可替别人的实例完成向导 | `apps/portal/src/app/api/onboarding/route.ts` | 请求体改为 strict schema，只收向导自己的字段；`instanceId` 只来自会话 |
| `bindMethod` 的审计写在事务外，审计失败会留下已生效的换绑 | `src/services/agent-space/agents.ts` | 审计移入换绑事务 |
| `retireSkillRelease` 对 system 域不校验 owner 令牌，与模块头注释相反 | `src/services/agent-space/skills.ts` | 补 `requireSystemWriteAuthorization` |
| 向导创建的复盘任务投递为 `none`，运行时不推；2026-09-11 的修复只改了存量任务 | `src/services/presets.ts` | 复盘任务改为 `wechat_summary` 并带业务有效期（日 780 / 周 2880 / 月 4320 分钟），与 `scripts/fix-review-delivery.mjs` 一致 |

ESLint 已接入（`eslint.config.mjs`，`npm run lint`，并入 `npm run verify`）：

- 基线：typescript-eslint recommended、`react-hooks/rules-of-hooks`、`react-hooks/exhaustive-deps`、`no-eval`。
- 来自审计的项目规则：ECharts 只能在 `components/**/echarts.ts` 装配；Portal 的 `components/**` 与 `lib/**` 禁止 `window.location` 整页跳转（唯一出口 `resetClientState`）；`src/` 内除 `logger.ts` 与 `src/scripts/` 禁止裸 `console.log`；Portal API 的 `z.object` 请求体 schema 一律 `.strict()` 且不得声明 scope 字段（就地豁免必须写明原因）。
- 接入时已有的违规记录在 `eslint-suppressions.json`，新增违规直接失败；修掉存量后跑 `npm run lint -- --prune-suppressions`。
- 另外两条确定性检查并入 `npm run verify`：`scripts/check-source-constraints.mjs`（自动模型链、工具分派）、`scripts/check-agent-context.mjs` 新增的源码注释路径检查。

## 第二轮处理结果

十五项待裁决均已按推荐处理，逐块注释存量已清理。

**死代码（已删除）**

- 双轨后端残骸：`src/lib/sqlite-portfolio-backend.ts` 整文件，另两个 backend 文件的 Workspace 实现段。
- `ACTIVE_BACKEND` 恒为 `"mastra"` 带出的回退分支：`context-packet.ts`、`automation-tasks.ts`、`handlers/review.ts`、`routes/platform.ts`。
- 旧复盘编排：`isLegacyReviewOrch()` 恒 false 及其分支，测试改为断言行为。
- `src/mcp/mcp-registry.ts` 七个零生产调用方的导出；`market_watch.snapshot` 分支。
- Portal：按回合手选模型链路、产物删除流程残骸、`POST /api/conversations`、`deletedArtifactIds` 恒空链路、产物库列表接口（Portal 与 connector 两侧）。
- 平台后台：`trimmedCoreJs`、两个 re-export 文件。
- 测试专用路由 `/api/alerts/check`、`/api/alerts/mock-and-push`。

**缺陷（已修复）**

| 问题 | 修复 |
|---|---|
| MCP 启停控制面对真实会话无效 | `listActivatedExternalMcps` 按 env 激活、注册项校验、DB 覆盖的顺序求值；校验失败不装配；DB 未建表时退回 env 基线 |
| 巡检规则更新不转发 `ruleType` | Portal 路由转发，connector 删除推断分支 |
| 思考深度裁判调用已停用模型 | `classifyThinkingDepth` 入口按模型停用短路 |
| L3 指标告知协议门禁未接线 | 求值入口调用 `validateAcknowledgement` |
| 任务详情「产物」恒为空 | 按 run 的 `output_asset_id` 与 `artifact_claimed` 记录解析 |
| 退役类型巡检规则被当成 `price_cross` 求值 | 退役行返回不触发，巡检循环跳过 |
| `requireOwnerAuthorization` 非恒定时间比较 | 两侧取 SHA-256 后 `timingSafeEqual` |
| 授权校验靠注释约束「必须在事务内」 | 收敛为 `runAuthorizedWrite`，8 个调用方全部改用 |
| Partner 费用接口脱敏漏口（`groupBy=user` 桶是明文、内层 `filters` 回显） | Partner 一律按实例分组，忽略明文 scope 筛选，内外层 `filters` 均不回显 |
| Drizzle 定义缺 3 列 | `tests/db-schema-parity.test.ts` 对比两份定义，缺列已补 |

**约束的承载方式**

- 授权与审计同事务：由类型承担（`verifyAuthorization` 已私有），不需要 lint 规则。
- 带日期的裁决与变更史：约束已由测试或 lint 强制的，注释删除或压成一句原因；未强制的先补测试再处理；变更史移入 `docs/open-work-items.md` 等现行文档。
- 登录落地页：代码早已按 2026-12-05 裁决落在 `/chat`，只修正了过期注释。
- `conversation_messages` 的 `metadata_json` 与 `metadata`：同表两列分属 Portal 与 runtime，是有意设计，不改。
- 源码注释引用的仓库路径：7 处指向已归档文档的引用已清理，并由检查脚本防新增。

**未做**

- `src/admin/platform-ui/**` 的客户端逻辑迁出模板字符串：需要引入打包与静态资源服务，并改部署与 CSP，且必须做浏览器验收。建议单独立项。
- `listCuratedArtifactLibrary`（产物库列表服务）已无生产调用方，去留是产品决定。

## 需要你知道的运行影响

- 发布后需在生产库跑一次 `scripts/fix-review-delivery.mjs`，修复 2026-09-11 之后由向导创建、投递仍为 `none` 的复盘任务。脚本幂等，先 `--dry-run`。
- 从 Portal 巡检页面编辑 macd / kdj / rsi 规则再保存，现在会得到「规则类型不可变更」的明确错误（之前被服务层拒绝）。页面要支持指标类规则需加表单字段。
- `src/mastra/external-mcp.ts` 现在静态引入数据库模块，模块加载时打开 SQLite；表缺失的进程每轮记一条 warn。

## 新发现的缺陷（未修）

按影响排序，均为处理过程中读代码发现，前两条已由主 Agent 核实或复现。

| # | 问题 | 位置 |
|---|---|---|
| 1 | 非模型错误被记成模型坏证据：装配抛 `AGENT_SPACE_NOT_FOUND` 即触发「模型降级 consecutiveBad」 | `src/runtime/agent.ts` 的 `isModelAttributableFailure` |
| 2 | `executionToolCallCount` 数的是流事件数，一次工具调用记成 5 | `src/mastra/run-turn.ts` 的 `observedToolCalls` |
| 3 | 登录接口账号不存在时不跑 bcrypt，与密码错误的耗时不同 | `apps/portal/src/app/api/auth/login/route.ts` |
| 4 | `saveQqBinding` 在 rename 失败时留下含密钥的临时文件 | `src/channels/qq-binding-store.ts` |
| 5 | 审计「仅异常」把在途运行（`claimed`）算作异常 | `src/routes/platform.ts` |
| 6 | `clearMcpServerOverride` 不把 registry 的启用状态恢复到 env 基线，管理页显示要重启才一致 | `src/services/mcp-control-plane.ts` |
| 7 | 可挂起来源有两份定义，会漂移 | `src/services/weixin-delivery.ts` 与 `push-queue.ts` |
| 8 | 向导修订后的 `activateAutomationTask` 不带 `expectedRevision` | `src/server.ts` |
| 9 | `AUTOMATION_UNLIMITED=1` 下步数预算对不上；`fallbackMinRemainingMs` 没有上限 | `src/runtime/agent.ts` |
| 10 | `buildAgentSpaceTurnOptions` 传 `promptText: ""` 会跳过全部入门技能 | `src/runtime/agent-space-context.ts` |
| 11 | 色值只在 `tokens.ts` 定义的约束没有规则，已有 26 处硬编码 | `src/admin/platform-ui/` |
| 12 | `tests/portfolio-apply-changes.test.ts` 偶发失败：两次 `new Date()` 跨毫秒时修订号差 1 毫秒 | 该测试用 `result.revision` 当当前修订 |

## 后续可做的清理

- `eslint-suppressions.json` 里 `no-unused-vars` 的存量是死代码线索，可与后续清理合并处理。
- 第二轮补的测试里有少数是读源码比字面量（`tests/source-boundaries.test.ts`、`tests/service-tool-specs.test.ts` 等），对应约束落成共享常量或 lint 规则后应替换。
