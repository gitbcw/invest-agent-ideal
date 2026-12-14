# 待办工作项清单（owner 口述，Agent 维护）

> **阶段说明（2026-10-30）**：项目进入低成本维护观察期。本文保留既有工作项的事实与历史状态，但不再把候选项自动视为当前路线；主动开发只由新的真实使用、用户沟通反馈或 owner 明确重启决定触发。当前判断见 [current-state.md](./current-state.md)。

> 本文档是 owner 与 Agent 之间的工作项台账：owner 口述需求记入，Agent 逐项实现并验收后关闭。
> 新增项追加到文末；实现细节在设计确认后回填到对应小节。
> 建档：2026-08-17（上线日）。以下 W1–W8 保留各阶段结论，不代表维护观察期仍需逐项推进。

## W1 · 自动模型路由（设计已确认 2026-08-17）

**状态**：**P1 已实现并部署（2026-08-17）**——first_token_ms 采集、model-health 服务（真实反馈判定 + 降级防抖 + 30 分钟冷却乐观回升）、自动链接线（chat 与自动化任务）、UI「自动」默认项。实测：新轮次 model_source=auto，首字延迟已入库（首个样本 62.5s>30s，构成 sol 首个坏证据，连续第二次慢将降级 terra）。P2 探针与缓刑回升、P3 轮内兜底重试已于 2026-08-17 部署（探针启动即捕获 sol 20s 超时并计入证据；45s 首字看门狗 + 换模型重试一次 + 失败证据入健康）。

**2026-08-21 owner 延迟裁决**：GPT 系列增加独立自动路由门禁。每个 GPT 模型自己的最新探针必须在最近 2 小时内成功且延迟 `<=10s`，才允许进入自动候选链；无探针、探针过期、失败或 `>10s` 时，该 GPT 模型直接排除。若 GPT 系列均未过门禁，自动路由和轮内兜底都直接使用国产模型，不再 `sol -> terra -> gpt-5.5` 逐个等待。手动选择具体 GPT 不受此自动路由门禁影响。

### 用户语义

- 模型下拉默认第一项「自动（推荐）」，副标签实时显示当前路由结果（如「自动 · GPT-5.6 Sol」）。
- 手动选择具体模型 = 锁定，不参与路由；不发 model 字段的调用（微信端、自动化任务）一律走自动。

### 候选链（能力过滤 + 质量优先级）

| 顺位 | 模型 | 进入条件 |
| --- | --- | --- |
| 1 | gpt-5.6-sol | 自身最新有效探针 `<=10s` 且健康 |
| 2 | gpt-5.6-terra | 自身最新有效探针 `<=10s` 且顺位 1 不可用 |
| 3 | gpt-5.5 | 自身最新有效探针 `<=10s` 且顺位 1-2 不可用 |
| 4 | deepseek-v4-flash-vision-exp | 国产全模态首选，文本与图片均可用 |
| 5 | qwen3.7-flash | 国产全模态后备，文本与图片均可用 |
| 6 | doubao-seed-2-1-turbo-260628 | 历史全模态后备；2026-10-05 起临时禁用，不参与新调用 |

- 图片轮不采用上述文本顺位；当前有效链以运行时 `model-health.ts` 为准，豆包虽保留历史计价与目录信息，但 2026-10-05 起不参与新调用。
- Portal 国产模型展示收敛为 DeepSeek Vision、Qwen、Doubao 三个；DeepSeek 只展示 `deepseek-v4-flash-vision-exp`，不再展示 `deepseek-v4-pro` 和 `deepseek-v4-flash`。

### 链位变更记录（自动链）

现行链位以 `src/services/model-health.ts` 为准：文本链与图片链同序，只有 `deepseek-flash`。以下为 owner 历次裁决的记录，按时间排列。

- 2026-08-26 GPT 系列裁撤（同日二次修订）：sol 因上游持续首字超时禁用；terra、luna 可用，terra 优先级高于 luna。
- 2026-08-27 文本链国产兜底换挡：glm-5.3-flash 上线且网关已支持，顶替 vision-exp 的文本兜底位，vision-exp 降一位保留。同日更正：glm-5.3-flash 是多模态模型，图片链同样顶替 vision-exp 成为首选。
- 2026-09-02 高峰计价成本裁决：deepseek 峰时价（输入 3 / 输出 9）偏贵，qwen3.7-flash 单一价 0.6 / 2.4 提到 vision-exp 之前；doubao-seed-2-1-turbo 官方价 3 / 15 / 0.6 全时段不低于 deepseek（输出贵 67%、缓存读贵 6 倍），维持在 deepseek 之后作末位兜底。
- 2026-09-10 DeepSeek 4.1 换挡：上游 V4.1-Flash 以新 ID `deepseek-flash` 上线（全模态），顶替 vision-exp 的链内位置与计价档。同日二次裁决：上游只剩 deepseek-flash 一个模型，不保留旧 ID 桥接位；pro 同日从选择器下线。
- 2026-09-11 qwen3.7-flash 下线：文本、图片双链移除，选择器出册（9-9 / 9-10 行业复盘参数字符串化事故档）。同日深夜 qwen3.8-flash 回归，顶回原 qwen 链位；再调整：deepseek 前置于 qwen3.8（qwen3.8 在重载定时任务上空响应），qwen3.8 降为 deepseek 之后的次选。
- 2026-09-18 glm 容忍度放宽：glm 偶发空响应或慢首字不应轻易退出链位，坏证据阈值放宽到 3，其余模型维持 2。
- 2026-10-04 GPT-5.6 Terra / Luna 临时禁用：双链移除，选择器出册，运行时拒绝客户端显式选择；计价表保留条目供历史 trace 计价。
- 2026-10-05 豆包临时禁用：作为末位兜底仍会重复完整工具轮并产生高额费用；保留计价与目录信息，不参与新调用。
- 2026-10-17 国产链首选换挡：DeepSeek V4.1-Flash-1017 快照上线（模型名、价格不变），deepseek-flash 前置 glm-5.3-flash 成为双链国产首选。
- 2026-12-03 GLM 临时停用：网关 GLM 系余额不足（上游 code 1113）并引发路由 429，双链移除、选择器出册，显式选择回落自动链。思考深度路由与裁判固定用 glm-5.3-flash，触发条件是回合落点为 glm，出链后二者休眠。
- 2026-12-03 qwen3.8-flash 停用、gpt-6-luna 入链：qwen3.8 出链、选择器出册（计价条目保留）；gpt-6-luna 顶替其次选链位，走 GPT 探针门禁。
- 2026-12-14 GPT 系列出链：生产网关对当前 key 的分组返回 gpt-6-luna `model_not_found`，小时探针自 12-13 发布起持续 404，门禁从未通过；owner 裁决 GPT 系列用不了就不用。gpt-6-luna 双链移除、选择器出册并加入停用名单（计价条目保留）；代码默认模型与本地开发默认值统一为 deepseek-flash。生产 `.env` 的 `MASTRA_DEFAULT_MODEL` 同日经 owner 授权由 gpt-5.6-terra 改为 deepseek-flash，随 `20261214T114712Z-8eac8a22` 上线，见 [发布记录](release-record-20261214-gpt-out.md)。链上只剩单模型，deepseek-flash 不健康时没有兜底。

### 健康状态（双信号源 + 防抖）

- **信号 A 真实调用反馈（主力）**：每轮结束从 trace 记录该模型首字延迟与成败；需新增 `agent_traces.first_token_ms`（流式首 chunk 时间）。
- **信号 B 小时探针（兜底）**：每小时对链上 5 模型各发一次 `max_tokens=1` 补全测首字延迟（约 120 次/天，成本忽略不计），为不常用模型提供回升依据。
- **GPT 家族硬门禁**：真实调用即使很快也不能代替探针；每个 GPT 必须由自身最近 2 小时内的最新探针证明 `<=10s`。最新探针变慢或失败立即关闭该模型的自动准入。
- **判定**：健康 = 近 30 分钟真实调用 p50 首字 < 30s 且错误率 < 20%；无真实调用时以最近探针（< 30s）为准。
- **降级防抖**：连续 2 个证据（两次慢调用，或 1 次失败 + 1 次探针慢）才降级。
- **回升防抖**：连续 2 个探针周期健康才升回，避免边界横跳。
- 全链不健康：只在通过家族门禁的候选中硬选；GPT 未过探针门禁时不得作为硬兜底，优先落到国产模型。

### 执行语义（两层兜底）

1. 选时路由：每轮开始按当时健康状态选模型。
2. 轮内兜底（P3）：选中模型 45s 无首字或直接报错 → 本轮立刻换下一顺位重试一次；失败计入健康状态。

### 实施切分

- **P1**：first_token_ms 采集 + 健康状态服务（真实反馈判定 + 降级防抖 + 30 分钟冷却回升）+ 自动链路由 + UI「自动」默认项。
- **P2**：小时探针 + 探针驱动回升。
- **P3**：轮内 45s 兜底重试（动流处理，单独充分测试）。

### 可观测性

- trace 记 `agent_model` + `model_source=auto|manual`（字段已有）；健康状态定期快照落库，平台管理端可查。

## W2 · 模型选择器信息升级（两行展示 + 价格）

**状态**：已实现并部署（2026-08-17），**后于 2026-12-08 退役**——选择器长期无人渲染，ModelPicker、`/api/models` 与 Portal 兜底列表已删除，聊天请求不再发送 `model`（裁决史见 [user-portal.md](./user-portal.md)「Per-Turn Model Selection (Retired)」）。models.state 仍是 connector 命令。

- 下拉展开后每个选项两行：
  1. 模型名称（主行）；
  2. 灰色小字：一句话说明模型定位（下方文案草案）。
- 价格标签（2026-08-17 owner 修订）：显示**输入/输出双价**，格式 `¥2/12`（每百万 tokens，峰谷按峰值），峰谷模型统一按**峰值**显示；下拉底部注明「价格为每百万 tokens 输入价（峰谷模型按峰值）」。实际计费仍按注册表峰谷规则计算，不受展示简化影响。
- luna 已禁用，不出现在选择器。
- **附带修补**：`gpt-5.5` 当前不在 `model-pricing.ts` 注册表中（UI 可选但计价走兜底标记），需补价格行。

### 文案与价格草案

> 2026-08-17 owner 定价口径：GPT 系列按美元牌价走中转折扣——美元数值 1:1 视为人民币基数再乘系数（默认 0.4，区间 0.2~0.4，`GATEWAY_USD_RELAY_RATE` 可覆盖）；terra 牌价修正为 $2.5/$15；gpt-5.5 与 sol 同价 $5/$30（注册行已补）。

| 模型 | 第二行文案 | 价格（元/百万 tokens，输入/输出） |
| --- | --- | --- |
| 自动（推荐） | 按质量优先自动选择，异常时逐级降级 | 显示当前路由结果 |
| gpt-5.6-sol | 旗舰质量，复杂分析与长推理首选 | ¥2/12 |
| gpt-5.6-terra | 高质量均衡档，日常深度分析推荐 | ¥1/6 |
| gpt-5.5 | 上代旗舰，质量稳定，速度通常更快 | ¥2/12 |
| 豆包 Seed 2.1 Turbo | 历史多模态档（当前禁用） | ¥6/30（仅历史 trace） |

## W3 · 用户菜单 + 使用记录 / 使用统计页

**状态**：**已实现并部署（2026-08-17）**——左下角用户菜单「使用记录」入口 + /usage 页（时间筛选/汇总卡片/按天与按模型图表/分页明细），usage.summary 与 usage.records 走 connector。

- 入口：门户左下角用户头像位菜单，点击展开含「使用记录」。
- 「使用记录」页（标准统计页设计）：
  - 时间查询：今天 / 近 7 天 / 近 30 天 / 自定义区间；
  - 汇总卡片：总开销（元）、调用次数、总 tokens；
  - 图表：按模型开销分布、按天开销趋势、（可选）时延分布；
  - 调用记录明细表：时间、模型、来源（自动/手动）、会话入口、输入/输出 tokens、费用、耗时。
- 数据源：`agent_traces`（个人维度查本人；已有 cost_amount/cost_currency/tokens/agent_model/elapsed_ms）。
- 平台侧管理视图（admin 成本总览）已有设计见 [cost-statistics-design.md](./cost-statistics-design.md)，本页为终端用户个人视角，不重复建设管理端能力。


## W4 · 行情数据源韧性治理（回放实测暴露，2026-08-17）

**状态**：**连接韧性已实现并部署（2026-08-17）；时延复验未通过，瓶颈确认在数据工具上游（2026-08-19 盘中复验）**。2026-08-23 owner 裁决（T-355）：W4 首字延迟议题关闭，不再投入专项优化；巡查只记录不重建任务，除非轮内兜底打穿或出现真实用户失败。——进程级共享连接（消灭每轮重连）+ 3 次指数退避重连 + 最终失败降级为无工具继续作答（不再判死轮次）+ 10 分钟蓝绿换新；实测验证轮行情数据正常。重查询批量化/缓存已由数据工具侧上线（2026-08-17 傍晚）。复验时间线：8-17 收盘后 125s（缓存生效中）；8-18 收盘后 214s（首字 111s）；**8-19 盘中（13:58）行业资金流经典用例 313.5s（首字 268s、191k tokens、¥0.24，轮次最终 success 但远超 240s 轮询窗）**。结论：60s 验收线远未达成且盘中恶化，瓶颈在 market-data-tool 上游取数与超长工具上下文（其自述资金流无降级链、akshare 走东财 push2 被 IP 限流）——需数据工具侧结构性优化（P-27 范畴），Agent 侧连接韧性已到位。依据：mg 全量回放 164 轮中 16 轮无回复，全部集中在盘中实时拉全市场数据的重负载场景；日志直接证据为 `market-data-tool` MCP 连接超时（3 秒握手失败即终）与 LLM 上游偶发 `upstream failed`。

- 行情 MCP 连接/调用失败增加重试与退避（当前一次超时即整轮失败）。
- 重负载问题的市场数据查询做批量化/缓存（行业资金流单轮要打满全市场）。
- 与 W1-P3（轮内换模型重试）互补：一个救数据源，一个救模型上游。

## W5 · 部署重启优雅排空

**状态**：已实现并部署（2026-08-17，commit 792928d）。shutdown 等待在途轮次最长 240s。2026-08-18 复盘补充：排空要生效还依赖 PM2 条目携带 `kill_timeout`（300s，ecosystem.mastra.config.cjs）；8-17 晚 20:45 的中断发生在旧进程条目（默认 kill_timeout ~1.6s）上，SIGKILL 早于排空。8-18 14:36 重建的条目已带 kill_timeout=300000（`pm2 jlist` 可核对）。发布必须走 `pm2 restart`（保留条目），不要 `pm2 delete + start dist/index.js` 之外的旁路杀进程。

## 附 · 经典回归用例集（工具轻量化）

2026-08-17 全量回放（12 会话 164 轮，报告 `data/migration-golive-20260817` 同级 `data/replay-mgreplay-20260817/report.html`）只作为一次性摸底，**不再全量重跑**。日常回归用 9 条经典用例（约 10 分钟）：

```bash
# 以 mgreplay 账号重放经典用例（计划/输出均可覆盖）
cd data/replay-mgreplay-20260817
REPLAY_PLAN=./classic-plan.json REPLAY_RESULTS=./classic-results.jsonl REPLAY_CONVMAP=./classic-conv-map.json node driver.mjs
```

用例覆盖：周复盘（重）、行业资金流（最重）、个股+自选写操作、策略问答、公式分析×2、个股趋势（轻）、公众号链接（外部依赖）、附件缺失边界。mgreplay 账号与 connector 已常驻，状态导入（持仓/记忆/偏好）随当日迁移完成。

## W6 · 微信在途轮次的中断源排查

**状态**：已修复（2026-08-18）。8-17 现象的两个根因：
- 根因一（主因）：当时 PM2 进程条目仍是默认 kill_timeout（~1.6s），SIGINT 后主进程被 SIGKILL，240s 排空从未真正执行（日志实锤：SIGINT 后 0.9s 新进程即启动）。已随 W5 的 ecosystem kill_timeout=300000 生效修复。
- 根因二：微信回复由 fork 出的 listener worker 内 SDK 直接送达；worker 收到 SIGINT/stop 原本立即 abort 退出，即使主进程排空跑完在途轮，回复也无处转发。修复：worker 停止接收新消息后等待在途 chat 完成并送达再退出（宽限期 `INVEST_AGENT_WEIXIN_SHUTDOWN_GRACE_MS`，默认与排空预算对齐 240s；父进程断开则立即退出）。停止窗口内的新微信消息回复明确的发布提示而不是静默丢失。
- 验收方式：下一次发布窗口若有微信在途轮，观察「优雅排空中」日志后主进程存活至轮次完成、worker 在回复送达后退出。

## 附 · 微信通道修复记录（2026-08-17，已完成）

- 根因一：发版重启杀监听且不自愈 → `PLATFORM_WEIXIN_AUTO_START=true`（owner 授权），实测重启后自动恢复 invest-agent-111 监听。
- 根因二：生产迁移的微信会话行 `project_id` 为旧口径 `invest-agent-<user>`，与新系统 `invest-agent` 白名单不匹配 → `CONVERSATION_SCOPE_MISMATCH` 拒收；已规范化 16 会话/658 消息。
- 验证：owner 实机「你好」20 秒收到回复，「日复盘」会话续聊正常。

## 附 · 用户文件迁移缺口补齐（2026-08-17，已完成）

- 现象：111 的「我的文件」多数预览报「文件内容不可用」。审计：66 个在册资产仅 29 个文件在位。
- 根因：cutover 整库拷贝带过来了 user_assets/user_asset_versions 记录，但这些记录指向的存储文件在生产的**旧工作区布局**（`invest-agent-data/workspaces/<user>/assets/<id>/`），不在六域迁移范围，未随 data/projects 重建。
- 修复：从生产按 asset id 补拷 37 个目录到新 digest 根（只读拷贝，生产未动）；复核 66/66 在位。
- 教训（后续 runbook 修订要点）：**任何数据刷新流程必须包含「user_assets 文件从旧工作区布局到 digest 根的搬运」步骤**；生产退役后文件可从 DR 备份的 workspaces 快照恢复。

## 附 · 上线 24h 诊断修复记录（2026-08-18）

- **C2 · 旧会话 403（已修复）**：mg 等 3 个真实用户在迁移前 web 会话发送消息全部 `CONVERSATION_SCOPE_MISMATCH`（HTTP 403），根因与 8-17 微信通道根因二相同（旧口径 `project_id='invest-agent-<user>'`），8-17 的规范化只覆盖了微信通道。8-18 晚以 `scripts/normalize-legacy-conversation-project.mjs`（dry-run→备份→apply）规范化全部 62 会话/697 消息；备份 `data/runtime.db.pre-c2-normalize-2026-08-18T1131`。
- **C1 · 单会话 7 万条 NULL message_id 复制风暴（已闭环）**：portal 镜像 `upsertMessage` 的 `ON CONFLICT(message_id)` 无法去重 NULL 行，会话同步每轮把 NULL 行原样再插（每 pass 上限 ~10k）。防御：portal `upsertMessage` 拒绝空 messageId、detail sync 跳过无 id 消息。数据清理已获 owner 授权并于 2026-08-18 晚执行：`scripts/dedupe-null-message-id-rows.mjs` 删除 70,110 条重复、按组保留 8 条真实轮次唯一副本（洪水轮次无 canonical 行，保留副本是唯一记录），表 71,988→1,882 行；备份 `data/runtime.db.pre-c1-dedupe-2026-08-18T1204`。
- **C4 · 模型兜底加强**：自动路由轮内兜底从一跳扩展为走完整条自动链（`MASTRA_AUTO_FALLBACK_MAX`，默认 3 跳），网关 upstream 错误（如 `Upstream error: 400`）纳入可重试签名（大小写不敏感）。8-18 上午 111 的 market-watch 失败即「deepseek 首字超时→兜底到 sol→sol 网关 400→无下一跳」链路。
- **观测缺口**：`external_mcp_tool_calls` 随 ACP 退役停写；已在 W4 共享连接收口点（`withExternalToolCallObserver`）恢复记录（chat 与 scheduled 两条路径）。`conversation_task_runs` 为 ACP 时代死台账（无写入方，仅启动恢复引用），在 table-ownership 标注 legacy。

## W7+ · T-524 后续工作

**状态**：**已收口（台账 2026-10-26 回填）**——设计冻结任务 T-524 与 mg/dyk/111 三批真实切换（T-531/532/533）于 2026-10-07 归档；兼容窗口收口 T-534 于 2026-10-13 完成并落地；本地只读可视化首版 T-536 于 2026-10-07 归档（产品化由 T-537~T-541 承接）；W7 后产品决策池 T-535 于 2026-10-13 经 owner 裁决撤池。

- **线上观察与兼容窗口收口（已完成，2026-10-13）**：收口条件满足——旧 Workspace 默认加载=0、模型驱动双写=0、旧路径引用=0（`reports/daily` 判定为服务层资产链，无旧路径依赖）、灾备恢复路径可用。owner 10-13 批准后发布 release 20261013T020148Z-5a20a61c 在生产锁定装配模式：`AGENT_SPACE_ASSEMBLY_MODE` 非 `on` 一律视为 `on`，配置无法再重开 legacy 装配（旧入口唯一活体即配置回退分支，锁定即关闭）。旧 Workspace 文件保留 history-only；物理删除未做，如需执行另立任务并单独授权。报告：[T534-compatibility-window-closure.md](archive/2026-12-business-slimming/agent-space-execution/agent-space-execution/T534-compatibility-window-closure.md)。
- **本地 Agent 空间只读可视化（已归档，2026-10-07）**：本地只读原型首版已产出（`prototypes/agent-space-control-plane/`，脱敏回放数据，纯只读）。owner 产品讨论后裁决不将 Agent Space 控制面直接发布给普通用户，收敛为正式设计 `docs/agent-space-user-product-design.md` 并拆分 T-537~T-541 承接产品化实施，首版任务随之归档。
- **W7 后产品决策（已撤池，2026-10-13）**：owner 裁决决策池不再作为独立任务持有。dyk 核心模型恢复与 111 策略拆分由体验期（T-560）反馈直接承接，何时拍板何时再立单项；Agent 空间产品化第一轮已由 T-537~T-541 落地；205 个 owner-review 候选的处置归入日常巡查/方法采用流程，不单开决策会。

## W8 · 本地镜像常态化与生产只读 MCP 桥接

**状态**：本地镜像常态化入口已固化（2026-10-19）；默认启动前从 `latest-full` 的已验证全量备份重建本地副本，生产 MCP 只读桥接已通过两套 MCP 的 discovery 与低成本只读调用，整体为 `Pass with caveats`。MG 真实数据主线复验已收口（台账 2026-10-26 回填）：镜像闭环任务 T-558 于 2026-10-07 归档（隔离回放 73/73 checks，剩余真实运行未知项转由体验/生产观察承接）；T571 全持仓重型筛选（Partial）与「会话建立后的中途断开」（Unknown）两个残口不再作为待办跟踪，T574 完整策略判断偏慢不单独立项，后续如复发或需要再按需重开。T568~T574 验证记录文档保留原始判定状态作为证据存档，不随收口改写。

- 默认测试入口：`node scripts/agent-space/p0/start-local-mirror.mjs`，健康检查：`npm run mirror:health`；操作和证据格式见 [本地镜像常态化测试手册](./agent-space-execution/local-mirror-test-playbook-20261005.md)。
- 本地镜像以 `INVEST_AGENT_OFFLINE_MODE=true` 运行：scheduler、push 和微信恢复均关闭，但两个生产只读数据 MCP 保持接入。它用于交互、工作流和历史数据验证；不能把镜像结果当作生产投递证据。
- 后续桥接目标：让本地镜像在明确的临时授权、只读范围和可撤销网络通道下调用生产侧两个 MCP 数据源；不把生产凭证写入仓库或长期环境文件，不开放生产写工具。
- 验收必须分别证明：MCP discovery、单次只读工具调用、超时/断开降级、调用预算与审计；通过后再用于 MG 真实数据主线复核。
- 2026-10-05/06 验证记录：[T568 生产 MCP 只读桥接](archive/2026-12-business-slimming/agent-space-execution/agent-space-execution/T568-production-mcp-bridge-readonly-20261005.md)；[T569 MG 真实数据主线复验](archive/2026-12-business-slimming/agent-space-execution/agent-space-execution/T569-mg-production-mcp-replay-20261005.md)；[T570 MCP 失败降级演练](archive/2026-12-business-slimming/agent-space-execution/agent-space-execution/T570-mg-mcp-failure-degradation-20261005.md)；[T571 MG 重型真实数据筛选](archive/2026-12-business-slimming/agent-space-execution/agent-space-execution/T571-mg-heavy-real-data-screening-20261005.md)；[T572 批量工具描述对照复验](archive/2026-12-business-slimming/agent-space-execution/agent-space-execution/T572-batch-tool-description-replay-20261006.md)；[T573 股票与 ETF 混合资产边界复验](archive/2026-12-business-slimming/agent-space-execution/agent-space-execution/T573-mixed-assets-batch-boundary-replay-20261006.md)。T572 纯股票批量调用通过，T573 混合资产分流通过；T571 全持仓重型流程仍为 `Partial`，已建立会话后的中途断开仍为 `Unknown`。
- T574 已新增全持仓筛选数据准备编排：股票/ETF 分流、一次批量预取、重复行情工具隐藏、失败回退；真实验证确认无重复 `get_hist_kline`，但完整策略判断仍较慢，详见 [T574](archive/2026-12-business-slimming/agent-space-execution/agent-space-execution/T574-screening-preparation-orchestration-20261006.md)。
- 2026-10-05 费用事件结论：高费用来自豆包模型在工具失败后的重复调用链，已通过路由修复并临时禁用豆包；这是一次已处置的路由事件，不构成本地镜像方案的常态风险。

## 附 · Portal 代码注释清理时移出的变更史（2026-12-08）

现行约束已由测试或 lint 规则承担，以下只保留来龙去脉。

- T-448（2026-08）：`apps/portal/src/lib/db/conversations.ts` 的 `upsertMessage` 原先每写一条消息就更新一次 `conversation_sessions.updated_at`，全量历史同步会在共享的 Portal 库上每行多发一次 UPDATE。现在由调用方每页 `touchConversation` / `touchConversationPreview` 一次；`apps/portal/tests/conversation-poll-performance.test.ts` 有用例。
- 2026-10-09：Portal 门户页之间改走 Next 客户端路由（`apps/portal/src/lib/app-navigation.ts` 的 `useAppNavigate`）。此前侧栏菜单用 `window.location.assign`，跳页会掐断聊天页在途的 fetch，用户看到「处理中」闪没。整页跳转只保留登出与会话失效（`resetClientState`），由 ESLint `no-restricted-syntax` 限制。
- 2026-10-08：Portal 向导完成接口（`apps/portal/src/app/api/onboarding/route.ts`）改为只把会话里的 `instanceId` 传给 runtime，由 runtime 按 `instanceId` 反查 owner；请求体用严格 schema 校验，浏览器不能提交 scope 字段（`apps/portal/tests/onboarding-wizard-payload.test.ts`）。

## 附 · runtime 预算与降级口径变更记录（2026-12-08 自代码注释迁入）

注释审计把 `src/runtime/agent.ts` 的变更史移出代码，现行值以 [screen-current-flow.md](./screen-current-flow.md) 为准。

- **自动化单次尝试超时**：2026-08-27 由 480s 调到 570s（mgreplay 回放 glm-5.3-flash 三步约 480s，最终 JSON 步差约 90s 被掐；570 + 300 兜底 + 30 提交 = 900s，恰满当时的 15 分钟租约）。2026-09-05（T-462）由 570s 调到 840s：mg 持仓复盘成功轮实测 440/452/543/580s 逐日爬升，9-4 打满 570s 被 `MASTRA_TURN_TIMEOUT` 终止；运行租约同步由 15 分钟调到 20 分钟（840 + 300 + 30 = 1170s）。
- **自动化工具步数**：2026-08-26 由 10 调到 30。无批量接口的数据维度在 10 次预算内对多标的任务无解（13 只持仓 = 13 次调用）。
- **重交互轮（思考深度 depth=high）**：2026-10-09 步数由 20 放宽到 32（多标的行情、策略模拟出报告类轮次撞顶后流终止无最终回复，web_hjtN… 217s 实证）；通道超时由 600s 放宽到 900s（策略模拟 20 日报告 602s 被掐）。
- **失败残留 partial 的放行判定**：2026-10-09 由「含汉字即放行」改为汉字占字母类字符不低于 30%（web_duHM… 复盘叙述 89% 为英文但引用中文策略名/股票名）；automation 通道不适用该降级，见 [发布记录 20261016-7eda0ae](archive/2026-12-business-slimming/release-records/release-record-20261016-7eda0ae.md)。
- **模型坏证据记账**：2026-11-05 起，取消、并发锁、工具预算强制收尾不归因模型（11-04 晚 glm 因取数收尾被误降级 16 小时）；轮内兜底已记过的失败，外层 trace 不再重复记（此前同一次失败被两处各记一次，单次故障即凑满 consecutiveBad=2）。
- **巡检规则类型**（自 `src/services/watch-rules.ts` 注释迁入）：WP6/WP8 曾把 8 类非价格规则全部退役，只留 `price_cross`（见 [mcp-refactor-wp6-rule-decision.md](archive/2026-12-business-slimming/evals-and-diagnostics/mcp-refactor-wp6-rule-decision.md)）。此后 2026-08-15 恢复 `ma_cross`，2026-08-20 恢复五类技术指标（`macd_cross` / `kdj_cross` / `rsi_threshold` / `boll_break` / `wr_threshold`），K 线由 market-data MCP 提供。`volume_ratio` 与 `near_plan_level` 未恢复，按摩擦驱动等真实需求再动。

## 附 · 注释清理迁出的变更记录（2026-12-08）

来源是 [注释审计](./quality/comment-audit-2026-12-08.md)。以下裁决原写在代码注释里，约束已由测试承担，叙述迁到这里。

- **外部 MCP 激活改为声明式（T-243）**：`src/mcp/external-mcp-registrations.ts` 的每个注册项自带 `activateIf`，由 `evaluateActivation` 求值；未声明规则一律不激活，env 值只有精确的 `"true"` 算开启。`INVEST_AGENT_MCP_EXTERNAL_ENABLED` 只是 `market-data-tool` 的兼容别名。现行契约见 [service-tools-mcp.md](./service-tools-mcp.md)。
- **确认草案的登记与执行（T-506，2026-09-15 审查定案）**：登记入口按操作做字段契约校验，契约错误当场打回，模型可同轮修正重新登记。此前模型自造 schema 的草案能登记成功，之后只传 `confirmationId` 恢复出缺字段草案、重写全字段又永不匹配，形成双向拒收。登记端与执行端的拒绝按 `stage + reason_code` 写入 `confirmation_rejections`。
- **字段契约的覆盖范围（2026-10-27）**：`portfolio.apply_changes` 的顶层字段集纳入 `src/lib/confirmation-contract.ts`。dyk 调仓回归时规划层对自造字段只能抛「change set is empty」，模型连猜十余种形状全败；同晚 `watchlist.add` 的契约报错让同一模型一次改对——语义级校验挡得住畸形草案，但给不出可自我纠正的信息。
- **已确认草案的复用口径**：
  - 2026-09-03：用户当前消息已是显式确认时，内容一致的重复登记复用注册在先的草案并指路执行。
  - 2026-09-08：复用判定与执行校验只比业务核心字段（代码、权重、股数、成本、现金等），持仓的 name/notes 这类自由文本不再构成「另一个草案」；业务字段漂移仍新建草案并要求再确认。
  - 2026-10-27：可执行草案的定位前移到 payload 校验之前。此前契约不过或规划抛错都直接抛出，模型在确认轮送坏 payload 时走不到复用分支。
  - 不变量：用户的确认指向已登记的草案，与模型此刻送的 payload 无关；payload 无效时同样复用并指路，原错误随 warning 返回。
- **DeepSeek 思考流的传输守卫（T-600，2026-10-24）**：`reasoning_content` 的 wire 契约必须在真实 transport 上强制。挂在配置对象上的 `fetch` 会被 Mastra model router 丢弃（0fce96a 的生产实证），所以 `src/mastra/model-gateway.ts` 对 DeepSeek 直接构造带守卫的模型实例。发布记录见 [release-record-20261024-2a10bd2.md](archive/2026-12-business-slimming/release-records/release-record-20261024-2a10bd2.md)。
- **工具结果预算的 typed 形态（2026-10-18）**：超限改写的 output 必须是 `{type:"text"|"json", value}`，纯字符串 output 的 tool 消息会被序列化器整体丢弃。发布记录见 [release-record-20261018-9445e10.md](archive/2026-12-business-slimming/release-records/release-record-20261018-9445e10.md)。
- **工具声明收敛（T-451，2026-09-01）**：见 [service-tools-mcp.md](./service-tools-mcp.md) 顶部更新。


## 附 · Partner 后台已知限制（从代码注释移出，2026-12-08）

- Partner「客户与助手」页的顶部汇总卡（健康度分布 / 初始配置分布 / 触达可达率）只在前端已分页拉取的客户上计数，不代表全量；全量统计需要服务端聚合，是否做待定。原始设计叙述见 `docs/archive/platform-partner-admin-design-pre-consolidation-2026-07-28.md`。
