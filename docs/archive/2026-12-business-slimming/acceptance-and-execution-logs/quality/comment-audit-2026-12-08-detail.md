# 注释审计逐块处置表（2026-12-08）
本文件是 [注释审计](../../../../quality/comment-audit-2026-12-08.md) 的逐块明细，由 5 个只读审计任务分区产出后原样合并。处置代码含义、已核实状态与后续批次见主文档；表中「现在由什么强制」「已有测试」等列为审计任务阅读代码时的判断，标注「未核实/未确认」的条目尚未复核。
块头格式为 `文件:起始行-结束行`（第 3 份为 `文件:结束行-起始行`，表格第一列照抄）。


## 第 1 份

## 注释审计 out-1（输入 chunk1.md，共 260 块）

说明：输入文件实际名为 `chunk1.md`（任务里写的 `chunk-1.md` 不存在）。路径省略前缀 `apps/portal/src/`。全程只读，未改动仓库。

### 1. 逐块处置

| 文件:起始行 | 处置 | 现在由什么强制 | 依据（一句） | 具体动作（一句） | 置信度 |
|---|---|---|---|---|---|
| app/api/artifacts/legacy/route.ts:18 | KEEP | 无（路由只是转发 `artifact.publish.legacy`） | 历史消息里存的是旧工作区绝对路径，这个数据事实读代码推不出来 | 保留 | 中 |
| app/api/auth/login/route.ts:37 | TEST | 无；tests/ 下没有任何登录路由测试 | `genericFail()` 靠约定复用，且 `verifyPassword` 只在用户存在时才跑，存在计时侧信道 | 加测试：未知账号与错误密码返回同 status/body；用户不存在时也跑一次 dummy bcrypt | 高 |
| app/api/backtest-report/route.ts:7 | LINT | 仅靠手写只取 `artifactId` | “不收跨用户字段”是对请求形状的约束，当前没有任何检查 | 纳入规则 R4（API 请求体一律 strict schema、禁止 scope 字段） | 中 |
| app/api/conversations/[id]/feedback/route.ts:17 | KEEP | zod `nullish()` + 路由里 `=== undefined` 分支 | `undefined / null / 空串` 三态语义从签名推不出 | 保留 | 高 |
| app/api/conversations/[id]/feedback/route.ts:23 | KEEP | 代码（经 connector 转发） | 说明权威写入在 runtime、镜像只是同步，属于跨进程职责 | 保留 | 中 |
| app/api/conversations/[id]/messages/route.ts:125 | KEEP | `getConversation(id, scope)` 的 scope 参数 | 说明“占位行”的归属判定依据 | 保留，可压成一行 | 中 |
| app/api/conversations/[id]/messages/route.ts:146 | DEL-COMMENT | 代码 | 复述 `status: "pending"` 与 `upsertMessage` | 删除 | 高 |
| app/api/conversations/[id]/messages/route.ts:174 | DEL-COMMENT | 代码 | 复述 `sendConnectorRequest` | 删除 | 高 |
| app/api/conversations/[id]/messages/route.ts:207 | KEEP | 无（fire-and-forget） | 解释为什么 TIMEOUT 后不阻塞再等一个 Relay 超时，属设计取舍 | 保留 | 高 |
| app/api/conversations/[id]/messages/route.ts:248 | DEL-COMMENT | 代码 | 复述两个 `upsertMessage` | 删除 | 高 |
| app/api/conversations/[id]/messages/route.ts:251 | KEEP | 无 | 解释 `remote.userMessage.messageId !== userMessageId` 这个非直觉分支的成因（幂等重试） | 保留 | 高 |
| app/api/conversations/[id]/progress/route.ts:5 | DEL-COMMENT | 无 | 首句“前端在发起聊天 POST 之前订阅”已过期：ChatShell.tsx:594-608 改为处理中即订阅的集中式 effect；尽力而为语义已在 api.ts:533 | 删掉过期首句，其余并进 api.ts:533 | 高 |
| app/api/conversations/[id]/progress/route.ts:43 | DEL-COMMENT | 代码 | 空 catch 里的复述 | 删除 | 高 |
| app/api/conversations/[id]/regenerate/route.ts:21 | KEEP | runtime（conversation-log 的 superseded 状态） | 说明旧行由 runtime 标记而非 Portal 删除，属跨进程职责 | 保留 | 中 |
| app/api/conversations/[id]/regenerate/route.ts:66 | TEST | 无；tests/ 无 regenerate 路由测试，`removeMessage` 仍可在该文件被调用 | “绝不能物理删除”是数据保留语义，静态查不了 | 加测试：regenerate 后旧 assistant 行仍在且可见；再加 lint 禁止该路由调用 `removeMessage` | 高 |
| app/api/conversations/[id]/regenerate/route.ts:75 | TYPE | 无（客户端把响应强转成 `SendMessageResult`） | 服务端返回类型与客户端类型没有连接，漏掉 `ok` 只能在浏览器里发现 | 让路由 `ok()` 的 payload 标注为 `SendMessageResult`，缺 `ok` 即 tsc 报错 | 中 |
| app/api/conversations/[id]/route.ts:21 | KEEP | zod enum + `syncDepth` 字面量联合 | 说明 `first` 与 `full` 各自的调用场景 | 保留 | 高 |
| app/api/conversations/[id]/route.ts:46 | KEEP | tests/conversation-scope-ownership.test.ts:30 | 归属判定已有等价测试，注释解释为什么不用 `user_id` 相等 | 保留，可补一句指向测试 | 高 |
| app/api/conversations/[id]/route.ts:108 | KEEP | 代码（`turnActive || processingStartedAt !== null`） | 解释双信号取或的原因，与 conversation-detail-sync.ts:15 重复 | 保留一处（建议留这里），另一处改成引用 | 中 |
| app/api/conversations/route.ts:42 | TYPE | 靠 `as ... & { turnActive?: boolean }` 强转 | `turnActive` 不在 `ConversationListResult` / `ConversationGetResult` 里，透传全靠强转 | 在协议类型里声明 `turnActive?: boolean`，删掉 route.ts:65 与 conversation-detail-sync.ts:70 的强转 | 中 |
| app/api/conversations/route.ts:83 | DEL-COMMENT | 代码 | 复述 `listConversations` | 删除 | 高 |
| app/api/conversations/route.ts:116 | DEL-CODE | 无 | POST /api/conversations 无任何调用方（见第 3 节 D1） | 删除整个 POST handler | 高 |
| app/api/onboarding/route.ts:35 | TYPE | 无（请求体是手写宽泛类型 `body: {...}`，未校验） | “补齐透传”靠人记；且 `instanceId`/`projectId` 可由浏览器提交 | 改成 zod strict schema，字段固定，透传字段由 schema 类型推导 | 高 |
| app/api/onboarding/route.ts:42 | MOVE | 无 | 变更叙述；且紧邻代码 `body.instanceId \|\| session.instanceId` 与“改传 instanceId 由 runtime 反查”的意图相悖（浏览器可覆盖） | 历史移入 docs（任务台账 T-590 附近），代码里改为只传 `session.instanceId` | 中 |
| app/api/skills/[skillId]/route.ts:37 | TEST | runtime 服务层（skill.uninstall），Portal 侧无测试；tests/skills-installation.test.ts 只测 schema | 卸载语义（安装行保留 removed、私有技能打墓碑）是运行时行为 | 加契约测试：卸载后 `skill.get` 被拒、私有技能从列表与目录消失、系统技能可从目录重装 | 中 |
| app/api/trace/[traceId]/route.ts:6 | KEEP | 代码（只转发 traceId + 会话 scope） | 说明数据为摘要级、scope 由 connector 强制，是协议语义 | 保留 | 中 |
| app/page.tsx:7 | MOVE | 无 | 裁决叙述；且与 docs/user-portal.md:34（2026-12-05：登录后改落在问股 `/chat`）冲突，代码实际落在首页 | 删注释；先裁决以哪条为准（见第 5 节） | 中 |
| app/patrol/page.tsx:7 | KEEP | 无（仓库内已无指向 `/patrol` 的链接） | 说明为什么保留一个只做重定向的页面（外部旧链接） | 保留 | 中 |
| components/assets/AssetLinksDialog.tsx:19 | KEEP | 无 | “不在本页形成第二编辑入口”是产品边界，代码只能看出没有编辑控件 | 保留 | 中 |
| components/attention/AttentionShell.tsx:49 | KEEP | 代码（`view` 只有 pending / notice） | 说明已收口记录不在页面提供，是有意的范围裁剪 | 保留，去掉“首版仅失败告知” | 中 |
| components/automation/TaskDetailPanel.tsx:6 | 误判 | — | 组件用途说明，不是裁决也不是绕行 | 无需处理 | 高 |
| components/backtest/BacktestLibrary.tsx:13 | LINT | 无 | “ECharts 不进首屏包”靠人守 | 纳入规则 R2 | 中 |
| components/chat/ArtifactViewer.tsx:17 | LINT | 无 | 同上 | 纳入规则 R2 | 中 |
| components/chat/ArtifactViewer.tsx:326 | KEEP | 代码（`payload.backtest` 分支） | 说明回测 xlsx 与普通工作簿预览的分流依据 | 保留 | 中 |
| components/chat/ArtifactViewer.tsx:584 | KEEP | 无 | 预览体积阈值与 runtime 发布阈值是两套，属设计取舍 | 保留 | 高 |
| components/chat/ArtifactViewer.tsx:604 | KEEP | 代码（`if (payload.workbook)`，回测分支也依赖它） | 说明 Portal 侧解析工作簿的原因 | 保留；“older runtimes”是否仍是支持目标见第 5 节 | 中 |
| components/chat/ArtifactViewer.tsx:614 | KEEP | 代码（`unsupported` 分支带 payload） | 解释为什么 unsupported 仍保留 payload（可下载） | 保留 | 高 |
| components/chat/ArtifactViewer.tsx:644 | DEL-COMMENT | 无 | 注释自述“moot”，与紧邻代码矛盾 | 删除注释（`rel` 赋值可留可删） | 高 |
| components/chat/ChatShell.tsx:97 | KEEP | 无 | 解释为什么查询走 `debouncedSearch` 而不是 `searchQuery` | 保留 | 高 |
| components/chat/ChatShell.tsx:105 | DEL-COMMENT | 代码 | 复述状态变量名 `attachmentLightbox` | 删除 | 高 |
| components/chat/ChatShell.tsx:107 | DEL-COMMENT | 无 | 与紧邻代码无关：`selectedModel` 恒为 `"auto"`（`setSelectedModel` 从未被调用），ModelPicker 全仓无引用 | 删除 | 高 |
| components/chat/ChatShell.tsx:109 | DEL-CODE | 无 | `deletedArtifactIds` 恒为空 Set，全链路只读（见第 3 节 D2） | 删除该 prop 链与 ArtifactCard 的 `deleted` 分支 | 高 |
| components/chat/ChatShell.tsx:113 | DEL-COMMENT | 代码 | 复述 `liveSteps` 状态 | 删除 | 高 |
| components/chat/ChatShell.tsx:115 | KEEP | 无 | “本地渲染不调模型”从 `guidedStart` 看不出来 | 保留 | 中 |
| components/chat/ChatShell.tsx:118 | KEEP | 无 | 说明与 `guidedPrompt` 的区别及清理时机 | 保留 | 中 |
| components/chat/ChatShell.tsx:122 | KEEP | 无 | 说明一次性自动发送的触发条件 | 保留 | 中 |
| components/chat/ChatShell.tsx:129 | KEEP | tests/artifact-auto-open.test.ts | 规则实现在 artifact-auto-open.ts，此处只是指引 | 保留，去掉与 729、790 的重复 | 高 |
| components/chat/ChatShell.tsx:132 | KEEP | 无 | 解释为什么 ChatShell 重复拉一次 `/api/attention`（不经过 PortalSidebar） | 保留 | 高 |
| components/chat/ChatShell.tsx:183 | KEEP | 无 | 空 catch 的理由（隐私模式下 sessionStorage 抛错） | 保留 | 高 |
| components/chat/ChatShell.tsx:207 | KEEP | 无 | 同上 | 保留 | 高 |
| components/chat/ChatShell.tsx:239 | TYPE | 无 | 324 = 56 + 268 是与布局 CSS 重复的魔数，注释是唯一的关联 | 抽成 `PORTAL_NAV_WIDTH` / `HISTORY_WIDTH` 常量并让布局类名引用同一来源 | 中 |
| components/chat/ChatShell.tsx:287 | DEL-COMMENT | 代码 | 带日期的分节标题 | 删除 | 高 |
| components/chat/ChatShell.tsx:296 | KEEP | 无 | 空 catch 的理由（横幅降级） | 保留 | 中 |
| components/chat/ChatShell.tsx:302 | DEL-COMMENT | 代码 | 分节标题 | 删除 | 高 |
| components/chat/ChatShell.tsx:331 | KEEP | 无 | 对账逻辑的取舍（服务端为准、但不清除乐观标记、列表外不动）无法从循环推不出 | 保留 | 高 |
| components/chat/ChatShell.tsx:370 | DEL-COMMENT | 代码 | 复述 300ms debounce | 删除 | 高 |
| components/chat/ChatShell.tsx:377 | KEEP | 无 | 解释 effect 依赖故意不含 `refreshConversations`（否则 react-hooks 会要求加） | 保留 | 高 |
| components/chat/ChatShell.tsx:419 | DEL-COMMENT | 代码 | 分节标题 | 删除 | 高 |
| components/chat/ChatShell.tsx:430 | KEEP | 无 | 解释 `resolveConversationProcessing` 三个入参的权威顺序 | 保留 | 高 |
| components/chat/ChatShell.tsx:459 | KEEP | 无 | 合并旧消息的边界条件（严格早于、在途消息排除）不易从 filter 推出 | 保留 | 高 |
| components/chat/ChatShell.tsx:564 | DEL-COMMENT | 代码 | 复述 `autoOpenRef.current.armed.delete(...)` | 删除 | 中 |
| components/chat/ChatShell.tsx:568 | KEEP | 无 | 解释为什么用 `setTimeout` 链而不是 `setInterval` | 保留 | 高 |
| components/chat/ChatShell.tsx:580 | KEEP | 无 | 解释轮询为什么传 `"first"` | 保留 | 高 |
| components/chat/ChatShell.tsx:594 | KEEP | 无 | 说明恢复场景也要订阅（此前只在发送路径订阅） | 保留，删掉“此前…”两句历史 | 中 |
| components/chat/ChatShell.tsx:610 | KEEP | 无 | URL 与 sessionStorage 的优先级规则 | 保留 | 高 |
| components/chat/ChatShell.tsx:615 | KEEP | 无 | 解释为什么技能创建入口不自动发送 | 保留 | 高 |
| components/chat/ChatShell.tsx:619 | KEEP | 无 | 一次性标记 + 从 URL 清除的防重放设计 | 保留 | 高 |
| components/chat/ChatShell.tsx:637 | DEL-COMMENT | 代码 | 复述 `setComposerPrefill`；规则已写入 docs/user-portal.md:35 | 删除 | 中 |
| components/chat/ChatShell.tsx:685 | MOVE | 无 | “不再整体清空…（回归）”是变更叙述 | 历史移入 docs/weekly/2026-10-09-weekly-ops.md（已有当日回归条目，未逐条核对）；代码只留一句“标记以服务端 turnActive 为准” | 中 |
| components/chat/ChatShell.tsx:714 | KEEP | 无 | 用户收起右栏后不再自动弹出，是产品规则 | 保留 | 高 |
| components/chat/ChatShell.tsx:729 | DEL-COMMENT | 代码 | 复述 `observeAutoOpenFrame` | 删除 | 高 |
| components/chat/ChatShell.tsx:735 | DEL-COMMENT | 代码 | 复述 `setAttachmentLightbox` | 删除 | 高 |
| components/chat/ChatShell.tsx:740 | DEL-COMMENT | 无 | 孤儿注释：下一行是另一个 handler，滚动恢复实际在 ArtifactViewer.tsx:91-129 | 删除 | 高 |
| components/chat/ChatShell.tsx:742 | KEEP | 代码 | 解释失败走 fatal banner 而不是静默的产品取舍 | 保留 | 中 |
| components/chat/ChatShell.tsx:780 | DEL-COMMENT | 代码 | 分节标题 | 删除 | 高 |
| components/chat/ChatShell.tsx:790 | DEL-COMMENT | 代码 | 与 129 重复 | 删除 | 高 |
| components/chat/ChatShell.tsx:848 | DEL-COMMENT | 代码 | 复述 `setLiveSteps` 删除键 | 删除 | 高 |
| components/chat/ChatShell.tsx:870 | DEL-COMMENT | 代码 | 复述 map 替换 | 删除 | 高 |
| components/chat/ChatShell.tsx:992 | KEEP | 无 | 补发时机（等首屏加载完且不在处理中）是时序约束 | 保留 | 高 |
| components/chat/ChatShell.tsx:1005 | DEL-COMMENT | 代码 | 与 714 同义，复述 `armed.delete` | 删除 | 高 |
| components/chat/ChatShell.tsx:1010 | KEEP | 无 | 解释为什么取消后不本地改 transcript | 保留 | 高 |
| components/chat/ChatShell.tsx:1023 | KEEP | 无 | 解释为什么 catch 里先清状态再 rethrow | 保留 | 高 |
| components/chat/ChatShell.tsx:1030 | DEL-COMMENT | 代码 | 分节标题 | 删除 | 高 |
| components/chat/ChatShell.tsx:1033 | DEL-COMMENT | 代码 | 复述 `findIndex` | 删除 | 高 |
| components/chat/ChatShell.tsx:1036 | DEL-COMMENT | 代码 | 复述 for 循环 | 删除 | 高 |
| components/chat/ChatShell.tsx:1048 | DEL-COMMENT | 代码 | 复述 filter | 删除 | 高 |
| components/chat/ChatShell.tsx:1059 | DEL-COMMENT | 代码 | 分节标题 + 日期，语义已在 MessageBubble.tsx:25 的 prop 文档里 | 删除 | 中 |
| components/chat/ChatShell.tsx:1131 | KEEP | 无 | `comment` 参数 `undefined` 与 `null` 的语义区别 | 保留 | 高 |
| components/chat/ChatShell.tsx:1139 | KEEP | 代码（`.catch` 回滚） | 说明失败静默回滚是有意的 | 保留 | 中 |
| components/chat/ChatShell.tsx:1168 | DEL-COMMENT | 代码 | 分节标题 | 删除 | 高 |
| components/chat/ChatShell.tsx:1224 | DEL-COMMENT | 代码 | 分节标题 | 删除 | 高 |
| components/chat/ChatShell.tsx:1237 | KEEP | 无 | 解释为什么只消费 `attachment.get` 一个能力 | 保留 | 中 |
| components/chat/ChatShell.tsx:1246 | KEEP | 无 | `workspaceVisible` 表达式的理由（保活已打开的工作区）从布尔式推不出 | 保留，或抽成具名函数 `shouldMountWorkspace` | 高 |
| components/chat/ChatShell.tsx:1517 | KEEP | 无 | 解释卡片数组按长度比较的理由 | 保留 | 高 |
| components/chat/ChatShell.tsx:1555 | KEEP | 无 | 解释为什么优先用服务端时长（重新生成不新插 user 行） | 保留 | 高 |
| components/chat/ChatShell.tsx:1619 | KEEP | 无 | 说明开场白为什么是对话式引导而非表单 | 保留，去掉日期 | 中 |
| components/chat/DocumentWorkspace.tsx:26 | KEEP | 代码（prop 契约） | 说明 `activeRequest` 的 one-shot 语义 | 保留 | 中 |
| components/chat/MarkdownLite.tsx:9 | KEEP | 代码（可选 prop + 回退分支） | 说明不设置时的回退行为 | 保留 | 中 |
| components/chat/MarkdownLite.tsx:150 | KEEP | 无 | 解释为什么旧链接不走同源内联 SVG | 保留 | 中 |
| components/chat/MessageBubble.tsx:25 | KEEP | 无 | prop 语义（重放该轮） | 保留 | 中 |
| components/chat/MessageBubble.tsx:27 | KEEP | 无 | `comment` 三态语义 | 保留 | 高 |
| components/chat/MessageBubble.tsx:42 | DEL-COMMENT | 代码 | 复述 prop 类型 | 删除 | 高 |
| components/chat/MessageBubble.tsx:65 | KEEP | 无 | “填不填都可以”是产品规则 | 保留 | 中 |
| components/chat/MessageBubble.tsx:78 | DEL-COMMENT | 代码 | 复述 effect 条件 | 删除 | 高 |
| components/chat/MessageBubble.tsx:103 | KEEP | 无 | toggle 语义在父组件，这里只负责弹窗 | 保留 | 中 |
| components/chat/MessageBubble.tsx:113 | KEEP | 无 | `null` = 显式无评论 | 保留 | 高 |
| components/chat/MessageBubble.tsx:121 | DEL-COMMENT | 代码 | 复述 effect | 删除 | 高 |
| components/chat/MessageBubble.tsx:320 | 误判 | — | 函数文档 | 无需处理 | 高 |
| components/chat/MessageComposer.tsx:114 | KEEP | 无 | 解释为什么换草稿键时要 `setSending(false)` | 保留 | 高 |
| components/chat/ModelPicker.tsx:19 | DEL-CODE | 无 | `ModelPicker` 全仓零引用，整个文件是死代码（见第 3 节 D3） | 删除文件 | 高 |
| components/chat/Sidebar.tsx:79 | KEEP | 代码（初始 `{}` + effect 回填） | 解释为什么初始不读 localStorage（hydration） | 保留 | 高 |
| components/chat/Sidebar.tsx:138 | KEEP | 无 | 空 catch 的降级取舍 | 保留 | 高 |
| components/chat/ToolCallTimeline.tsx:9 | 误判 | — | 组件用途说明 | 无需处理 | 高 |
| components/chat/ToolCallTimeline.tsx:90 | KEEP | 代码（`LIVE_WINDOW` 切片） | 解释实时模式为什么只留尾巴窗口 | 保留 | 中 |
| components/chat/api.ts:295 | KEEP | 无 | `comment` 三态语义（客户端侧） | 保留 | 高 |
| components/chat/api.ts:369 | KEEP | 代码（可选字段） | 说明 `backtest` 标记的来源与用途 | 保留 | 中 |
| components/chat/api.ts:442 | KEEP | 无 | 空 catch 的理由（遥测尽力而为） | 保留 | 高 |
| components/chat/api.ts:446 | DEL-CODE | 无 | `prepareArtifactDelete` / `confirmArtifactDelete` 无调用方（唯一调用方 DeleteArtifactModal 自身零引用）（见第 3 节 D4） | 删除两个函数及对应类型导入 | 高 |
| components/chat/api.ts:525 | 误判 | — | 函数文档 | 无需处理 | 高 |
| components/chat/api.ts:533 | KEEP | 代码（返回 `source.close`） | 说明尽力而为、失败静默的契约 | 保留 | 高 |
| components/chat/api.ts:548 | DEL-COMMENT | 代码 | 复述空 catch | 删除 | 高 |
| components/chat/api.ts:552 | KEEP | 无 | EventSource 自动重连是浏览器行为 | 保留 | 高 |
| components/chat/artifact-auto-open.ts:4 | KEEP | tests/artifact-auto-open.test.ts | 规则已有确定性测试 | 保留 | 高 |
| components/chat/artifact-auto-open.ts:64 | KEEP | tests/artifact-auto-open.test.ts | 进入会话首帧按历史处理的边界已有测试 | 保留 | 高 |
| components/chat/backtest/EChart.tsx:13 | KEEP | 无 | ResizeObserver 挂包裹层的原因是 ECharts 的行为陷阱 | 保留 | 高 |
| components/chat/backtest/EChart.tsx:42 | KEEP | 无 | `isolate` 的原因（tooltip z-index）读代码推不出 | 保留 | 高 |
| components/chat/backtest/echarts.ts:19 | LINT | 无 | 分包纪律靠人守 | 纳入规则 R2 | 中 |
| components/chat/backtest/report-data.ts:1 | KEEP | tests/backtest-report-data.test.ts | “前端不重算账务”的边界已有测试覆盖 | 保留 | 高 |
| components/chat/backtest/report-data.ts:162 | DEL-COMMENT | 无 | 游离注释：位于 `push()` 闭包内且前面多一个空行，与闭包体无关，调用点语义已在 176 行 | 删除 | 高 |
| components/chat/backtest/report-data.ts:176 | KEEP | tests/backtest-report-data.test.ts:51 | null 胜率给占位已有测试 | 保留 | 高 |
| components/chat/backtest/report-data.ts:193 | KEEP | 无 | 换手率量纲是业务口径 | 保留 | 高 |
| components/chat/types.ts:28 | KEEP | 无 | 历史消息可能没有 attachmentId，是数据事实 | 保留 | 高 |
| components/chat/types.ts:92 | DEL-COMMENT | 代码 | 复述 `isLocal` 字段名 | 删除 | 高 |
| components/chat/types.ts:241 | 误判 | — | 类型文档 | 无需处理 | 高 |
| components/chat/types.ts:254 | 误判 | — | 类型文档 | 无需处理 | 高 |
| components/chat/types.ts:277 | 误判 | — | 类型文档 | 无需处理 | 高 |
| components/home/DecisionHome.tsx:58 | KEEP | 代码（`HOME_REQUEST_TIMEOUT_MS`） | 落地页超时降级是产品取舍，docs/user-portal.md:34 有记载 | 保留 | 高 |
| components/navigation/PortalNav.tsx:57 | MOVE | 无 | 五行按日变更叙述；docs/user-portal.md:31-34 已有完整裁决 | 删除，改为一行指向 docs/user-portal.md §Shell, Home And Reports | 高 |
| components/navigation/PortalNav.tsx:129 | KEEP | 代码（初始 false + effect） | hydration 理由 | 保留 | 高 |
| components/navigation/PortalNav.tsx:198 | KEEP | 无 | 解释品牌标为何指向 `/chat` 而不是首页 | 保留 | 中 |
| components/navigation/PortalSidebar.tsx:9 | KEEP | 无 | 说明外壳分工（非聊天页不挂二级栏） | 保留 | 中 |
| components/navigation/PortalSidebar.tsx:17 | DEL-COMMENT | 代码 | 复述请求与 `.catch(() => undefined)` | 删除 | 高 |
| components/review/EChart.tsx:24 | KEEP | 无 | ECharts 把容器宽高写成内联像素，是非显然陷阱 | 保留 | 高 |
| components/review/EChart.tsx:44 | KEEP | 无 | 触屏上 tooltip 行为是 ECharts 的外部事实 | 保留 | 高 |
| components/review/EChart.tsx:62 | KEEP | 无 | `isolate` 的原因 | 保留 | 高 |
| components/review/echarts.ts:25 | LINT | 无 | 分包纪律靠人守 | 纳入规则 R2 | 中 |
| components/review/echarts.ts:35 | KEEP | 无 | 热力图必须有 visualMap 是 ECharts 约束 | 保留 | 高 |
| components/review/method/ReviewLibrary.tsx:376 | KEEP | 无 | 页面布局顺序与“只读、不算口径”的边界 | 保留，去掉日期 | 中 |
| components/review/method/ReviewLibrary.tsx:390 | KEEP | 代码（`preview ? buildSampleStore : null`） | 说明样例预览走同一渲染路径 | 保留 | 中 |
| components/review/method/ReviewLibrary.tsx:405 | DEL-COMMENT | 代码 | 复述 `scrollIntoView` | 删除 | 高 |
| components/review/method/model.ts:1 | KEEP | 无 | 模块边界声明（只搬运、排序、着色） | 保留 | 中 |
| components/review/method/model.ts:202 | KEEP | 代码 | 解释 `statusItems` 与 `listItems` 的互补条件 | 保留 | 中 |
| components/review/method/sample.ts:10 | 误判 | — | 字段文档 | 无需处理 | 高 |
| components/review/method/sample.ts:70 | KEEP | 无 | 样例生成器的意图 | 保留 | 中 |
| components/review/method/sample.ts:135 | KEEP | 代码 | 解释挂载与未挂载的取名来源 | 保留 | 中 |
| components/review/method/sample.ts:149 | KEEP | tests/review-presets.test.ts:36 | 样例确定性有测试；“三分之二命中”是生成规则说明 | 保留 | 中 |
| components/screen/ScreenLibrary.tsx:48 | KEEP | 无 | 选股页的范围边界（页面只配上下文） | 保留 | 中 |
| components/screen/ScreenSchemeForm.tsx:90 | KEEP | 代码 | 解释 `basis` 用策略名而不是固定文案 | 保留 | 中 |
| components/screen/ScreenSchemeForm.tsx:120 | KEEP | 代码（`isComposing`） | 输入法组字是浏览器行为陷阱 | 保留 | 高 |
| components/screen/ScreenSchemeForm.tsx:127 | KEEP | 无 | 预检 → 确认 → 建方案的流程意图 | 保留 | 高 |
| components/screen/ScreenSchemeForm.tsx:130 | DEL-COMMENT | 代码 | 复述 `\|\|` 回退链 | 删除 | 中 |
| components/screen/ScreenSchemeForm.tsx:152 | KEEP | 代码（`finally` + `.catch`） | 临时任务清理的容错意图 | 保留 | 中 |
| components/screen/ScreenSchemeForm.tsx:171 | KEEP | 代码 | 说明只在 daily 且 paused 时启用 | 保留 | 中 |
| components/screen/ScreenSchemeForm.tsx:179 | KEEP | 代码 | 偏好写入失败不影响方案 | 保留 | 中 |
| components/screen/ScreenSchemeForm.tsx:182 | KEEP | 无 | 先 `onSaved` 再启用的顺序理由 | 保留 | 高 |
| components/settings/PushChannelGuide.tsx:3 | KEEP | 无 | 微信 24 小时 context_token 与 QQ 主动消息是外部平台事实，并带来源 | 保留（本批最典型的 KEEP） | 高 |
| components/settings/QqBindingPanel.tsx:14 | KEEP | 无 | 腾讯为扫码用户创建专属机器人是外部系统行为 | 保留 | 高 |
| components/settings/QqBindingPanel.tsx:45 | DEL-COMMENT | 代码 | 复述 effect 条件 | 删除 | 高 |
| components/settings/QqBindingPanel.tsx:84 | KEEP | 代码（`state === null` 分支渲染 error） | 生产事故来源的 UX 约束 | 保留 | 高 |
| components/settings/SettingsShell.tsx:26 | TEST | 无 | 推送任务靠 taskId 后缀识别（`preset_*_<type>`），与 runtime 播种 id 是隐式契约 | 加测试：四个后缀各能匹配到一份播种任务 id | 中 |
| components/settings/WechatBindingPanel.tsx:84 | KEEP | 代码 | 同 QQ 面板的事故约束 | 保留 | 高 |
| components/usage/UsageShell.tsx:50 | KEEP | 代码（`Intl.DateTimeFormat` 指定 Asia/Shanghai） | `created_at` 是 UTC 是数据源事实 | 保留 | 高 |
| components/usage/UsageShell.tsx:117 | DEL-COMMENT | 代码 | 复述补齐循环 | 删除 | 中 |
| components/workspace/SkillsPanel.tsx:154 | DEL-COMMENT | 代码 | 复述 filter（`source === "private"`） | 删除 | 中 |
| components/workspace/SkillsPanel.tsx:156 | KEEP | 无 | “禁用只排名、不分区”是产品裁决，代码只能看出排序 | 保留 | 中 |
| components/workspace/SkillsPanel.tsx:441 | 误判 | — | prop 文档 | 无需处理 | 高 |
| lib/app-navigation.ts:6 | LINT | 无（当前只剩 4 处 `window.location`，均为登出 / 会话失效） | “一律走客户端路由”没有规则拦 | 纳入规则 R3 | 高 |
| lib/auth/passwords.ts:43 | TEST | 无 | “满足字母+数字规则”是对 `validatePasswordPolicy` 的隐式依赖 | 加测试：`generateTemporaryPassword()` 跑 200 次全部通过 `validatePasswordPolicy` 且长度为 12 | 高 |
| lib/auth/passwords.ts:50 | DEL-COMMENT | 代码 | 复述三个 for 循环 | 删除 | 高 |
| lib/automation-schemas.ts:42 | 误判 | zod `.min(1).max(28)` + superRefine | 字段文档，约束已由 schema 强制 | 无需处理 | 高 |
| lib/config.ts:4 | KEEP | 无 | Edge runtime 不经过本模块是平台事实 | 保留 | 高 |
| lib/conversation-detail-sync.ts:15 | KEEP | 代码 | 与 [id]/route.ts:108 同义，保留一处 | 保留此处或改为引用 | 中 |
| lib/conversation-detail-sync.ts:30 | KEEP | 代码（`syncDepth` 类型 + `maxPages` 计算） | 说明两种深度的调用场景 | 保留 | 高 |
| lib/conversation-detail-sync.ts:46 | KEEP | 代码（`syncDepth === "first" && !pending`） | 解释浅同步对未决对账不生效 | 保留 | 高 |
| lib/conversation-detail-sync.ts:145 | KEEP | 无 | Runtime 与 Portal 的 userId 可能不同，是部署事实 | 保留 | 高 |
| lib/conversation-detail-sync.ts:159 | KEEP | tests/conversation-poll-performance.test.ts:149 | 每页只盖一次时间戳已有测试 | 保留 | 高 |
| lib/conversation-detail-sync.ts:165 | KEEP | 无 | 解释 `complete: true` 在浅同步下的含义 | 保留 | 中 |
| lib/db/conversations.ts:464 | MOVE | tests/conversation-poll-performance.test.ts:149（已有等价测试） | “used to run per message”是变更叙述，约束已由测试承担 | 历史移入 docs（T-448 条目）；代码只留“调用方需自行 touch”一句 | 高 |
| lib/db/schema.ts:96 | 误判 | — | 建表语句说明 | 无需处理 | 高 |
| lib/db/schema.ts:104 | TEST | 无 | Portal 用 `CREATE TABLE IF NOT EXISTS` 复制定义 runtime 的表，两份定义没有一致性检查（当前 Portal 的 `conversation_messages` 缺 runtime 的 `metadata` 列、多一个 `metadata_json`） | 加测试：对空库分别用 Portal 与 runtime 初始化，比对 `conversation_sessions` / `conversation_messages` 的 `PRAGMA table_info` | 中 |
| lib/db/schema.ts:174 | KEEP | 代码（`ensureColumn`） | 说明 Portal 侧列的用途；注意 runtime 用的是 `metadata` 列（src/db/index.ts:1183） | 保留 | 中 |
| lib/mock/chat-artifacts.ts:9 | KEEP | 代码（提示词标记解析） | 说明 mock 标记的用法，是测试入口文档 | 保留 | 中 |
| lib/mock/chat-artifacts.ts:76 | KEEP | 代码 | 说明 mock 产物与生产同形 | 保留 | 中 |
| lib/mock/connector.ts:62 | KEEP | 代码（scenario 分支） | scenario 列表是 mock 的使用说明 | 保留 | 中 |
| lib/mock/connector.ts:85 | 误判 | — | 字段文档 | 无需处理 | 高 |
| lib/mock/connector.ts:202 | KEEP | 无 | 解释 mock 为什么声明治理能力（端到端验收） | 保留 | 中 |
| lib/mock/connector.ts:229 | DEL-COMMENT | 代码 | 复述 relay 回包形状 | 删除 | 中 |
| lib/mock/connector.ts:231 | DEL-COMMENT | 代码 | 复述 `if` 条件 | 删除 | 高 |
| lib/mock/connector.ts:295 | KEEP | 无 | 解释 mock 为什么要应答遥测请求 | 保留 | 中 |
| lib/mock/connector.ts:322 | KEEP | 代码 | 说明数据来源 | 保留 | 中 |
| lib/mock/connector.ts:355 | KEEP | 代码 | 说明 mock 行为边界 | 保留 | 中 |
| lib/mock/connector.ts:438 | DEL-COMMENT | 代码 | 复述 fixture 维护 | 删除 | 中 |
| lib/mock/connector.ts:461 | KEEP | 无 | 7 天 TTL 是 runtime 契约，mock 需对齐 | 保留 | 中 |
| lib/mock/connector.ts:493 | DEL-COMMENT | 代码 | 与 438 同义 | 删除 | 中 |
| lib/mock/connector.ts:541 | KEEP | 代码 | 解释为什么把在途 chat 终结为失败 | 保留 | 中 |
| lib/mock/connector.ts:565 | DEL-CODE | 无 | mock 的删除治理 handler（约 300-303、803-851 行）只服务于已死的删除流程（见第 3 节 D4） | 随删除流程一并移除 | 中 |
| lib/mock/connector.ts:724 | KEEP | 代码 | 说明 mock 产物来源 | 保留 | 中 |
| lib/mock/connector.ts:731 | KEEP | 代码 | 说明与生产 connector 同形 | 保留 | 中 |
| lib/mock/connector.ts:748 | 误判 | — | 类型形状说明 | 无需处理 | 高 |
| lib/mock/review-methods.ts:8 | KEEP | 代码（环境变量分支） | 说明环境变量用法 | 保留 | 高 |
| lib/mock/review-presets.ts:3 | TEST | 无；“两边要一起改”靠人守，tests/review-presets.test.ts 不比对两份副本 | Portal 副本与 src/services/review-presets.ts 是重复定义 | 加测试：两份 preset 逐项深度相等 | 高 |
| lib/models.ts:1 | DEL-CODE | 无 | `FALLBACK_MODEL_OPTIONS` 唯一消费者是零引用的 ModelPicker（见第 3 节 D3） | 随 D3 删除，裁决史移入 docs | 高 |
| lib/models.ts:31 | DEL-COMMENT | 无 | `DEFAULT_MODEL_VALUE` 恒为 `"auto"`，注释里的 GPT 禁用说明与常量无关 | 删除 | 高 |
| lib/models.ts:34 | DEL-CODE | 无 | 同 D3 | 随 D3 删除 | 高 |
| lib/models.ts:38 | DEL-CODE | 无 | 位于将删除的数组内 | 随 D3 删除 | 高 |
| lib/models.ts:44 | DEL-CODE | 无 | `MODEL_OPTIONS` 全仓零引用 | 删除 | 高 |
| lib/protocol/envelope.ts:96 | KEEP | 代码（错误码联合） | 指出错误码的产生位置，便于追源 | 保留 | 中 |
| lib/protocol/envelope.ts:170 | DEL-COMMENT | 无 | 与事实不符：`artifact.library.list` 仍被 connector 声明并处理（src/portal/connector.ts:161、1454），不是“历史兼容” | 删除；该命令在 Portal 侧无前端调用方，见第 5 节 | 中 |
| lib/protocol/envelope.ts:214 | TEST | 无；tests 只断言了零散几个 key | “与 connector 侧 TYPES 对齐”没有检查，当前已不一致（见第 2 节 T1） | 加测试：两侧 key 与字符串值集合相等 | 高 |
| lib/protocol/envelope.ts:244 | 误判 | — | 类型分组标签 | 无需处理 | 高 |
| lib/protocol/envelope.ts:256 | 误判 | — | 类型分组标签 | 无需处理 | 高 |
| lib/protocol/envelope.ts:261 | 误判 | — | 类型分组标签 | 无需处理 | 高 |
| lib/protocol/envelope.ts:270 | 误判 | — | 类型分组标签 | 无需处理 | 高 |
| lib/protocol/envelope.ts:273 | 误判 | — | 类型分组标签 | 无需处理 | 高 |
| lib/protocol/envelope.ts:275 | DEL-CODE | 无 | connector 侧没有 `ARTIFACT_DELETE_PREPARE/CONFIRM`，两个路由无条件返回 405（见第 3 节 D4） | 随 D4 删除 | 高 |
| lib/protocol/error-status.ts:23 | 误判 | `Record<PortalErrorCode, ...>`（缺 key 即 tsc 报错） | 映射表的分组说明，且完整性已由类型强制 | 无需处理 | 高 |
| lib/protocol/error-status.ts:57 | KEEP | 代码 | 说明 ATTACHMENT_* 已不再是 connector attachment.get 的主路径（connector.ts:1550 只剩 NOT_FOUND） | 保留 | 中 |
| lib/protocol/error-status.ts:62 | KEEP | tests/portal-contract.test.ts:36 附近有状态码断言 | 410 / 405 的选择理由 | 保留 | 中 |
| lib/protocol/error-status.ts:67 | DEL-CODE | 无 | 删除确认相关三个错误码只服务于已死的删除流程（见第 3 节 D4） | 随 D4 删除 | 中 |
| lib/protocol/types.ts:263 | KEEP | 代码（可选字段） | 说明 `backtest` 标记来源 | 保留 | 中 |
| lib/protocol/types.ts:270 | 误判 | — | 类型文档 | 无需处理 | 高 |
| lib/protocol/types.ts:309 | KEEP | 代码 | `sections` 为 null 的两种成因 | 保留 | 高 |
| lib/protocol/types.ts:334 | KEEP | 无 | 指向协议文档与“浏览器只提交 id/token”的契约 | 保留；其中的删除确认类型随 D4 删除 | 中 |
| lib/protocol/types.ts:817 | KEEP | 无 | 读模型的派生关系与“文本下钻再取” | 保留 | 中 |
| lib/protocol/types.ts:901 | KEEP | 无 | 复盘方法的资产属性与只读边界 | 保留 | 中 |
| lib/protocol/version.ts:1 | TEST | 无 | “破坏性变更必须升级版本”没有任何检查，版本号自 2026-08-05 未动而命令集已变 | 加测试：协议类型文件（envelope.ts / types.ts）变更时 PORTAL_PROTOCOL_VERSION 必须不同于基线（可用 git diff 做提交钩子），至少先落 T1 | 中 |
| lib/relay/progress-bus.ts:1 | KEEP | 无 | 事件流跨进程路径与“最终响应才是权威”的契约 | 保留 | 高 |
| lib/relay/progress-bus.ts:36 | KEEP | 无 | Next dev 双模块图是平台陷阱 | 保留 | 高 |
| lib/relay/progress-bus.ts:76 | KEEP | 代码 | 空 catch 的理由 | 保留 | 高 |
| lib/relay/registry.ts:137 | KEEP | 无 | 同 progress-bus.ts:36 的平台陷阱 | 保留 | 高 |
| lib/relay/server.ts:223 | KEEP | 代码 | 说明 envelope 类型的用途 | 保留 | 中 |
| lib/relay/server.ts:232 | KEEP | 代码 | 说明反向请求的关联方式 | 保留 | 中 |
| lib/relay/server.ts:238 | DEL-COMMENT | 代码 | 复述“落到函数末尾即忽略” | 删除 | 高 |
| lib/relay/server.ts:287 | KEEP | 代码 | 空 catch 的理由 | 保留 | 高 |
| lib/relay/server.ts:374 | KEEP | 代码（scope 查询后拒绝）；tests/conversation-scope-ownership.test.ts 覆盖归属 | 拒绝跨 scope 同步的意图 | 保留 | 中 |
| lib/relay/server.ts:481 | KEEP | 代码（`payload.confirm !== true` 即拒绝，server.ts:590） | 说明 confirm 与软删除两条规则 | 保留 | 中 |
| lib/review-view.ts:1 | KEEP | tests/review-method-model.test.ts | 模块边界声明 | 保留 | 中 |
| lib/screen-scheme.ts:1 | TEST | 无；前缀与标记在 runtime 重复定义，且 runtime 注释指向了错误文件 | Portal 与 src/services/screen-scheme.ts 各有一份 `SCREEN_TASK_NAME_PREFIX` / `SCREEN_PARAMS_MARKER` | 加测试：两份常量相等；修正 src/services/screen-scheme.ts:3-4 的过期指向 | 高 |
| lib/screen-scheme.ts:22 | KEEP | 代码 | `strategyId` 为空时的语义 | 保留 | 中 |
| lib/screen-scheme.ts:148 | KEEP | 代码 | 预检任务的用途 | 保留 | 中 |
| lib/screen-scheme.ts:188 | TEST | tests/screen-scheme.test.ts:34（已有） | “只看小节首行”已有等价测试 | 无需新增 | 高 |
| lib/screen-table.ts:4 | KEEP | 无 | 助手产出的 xlsx 结构不稳定，是数据源事实 | 保留 | 高 |
| lib/screen-table.ts:13 | KEEP | tests/screen-table.test.ts | 6 位代码判据已有测试 | 保留 | 高 |
| lib/ui-preferences.ts:5 | LINT | 无（当前调用方只有 api 路由与选股表单） | “不参与任何服务端判断”没有导入边界 | 纳入规则 R5 | 中 |
| lib/ui-preferences.ts:11 | KEEP | 代码（`serialized.length > MAX` 抛错） | 说明上限的意图 | 保留 | 高 |
| lib/workspace-api.ts:7 | LINT | zod `.strict()`（仅限 workspace-schemas.ts 内） | “浏览器载荷不带 scope”只在这些 schema 上成立，其它路由没有统一规则 | 纳入规则 R4 | 中 |
| lib/workspace-schemas.ts:3 | LINT | zod `.strict()` | 同上；新增 schema 漏写 strict 无人拦 | 纳入规则 R4 | 中 |
| middleware.ts:14 | KEEP | 无 | Edge runtime 不能查库是平台约束，且解释了 `/`、`/login` 的例外 | 保留，删掉末句复述（“未登录访问受保护路径 -> 跳登录”） | 中 |
| middleware.ts:32 | DEL-COMMENT | 代码 | 复述 `ADMIN_PREFIXES` 分支 | 删除 | 高 |
| middleware.ts:42 | KEEP | 代码 | 说明白名单的意图（只放行改密相关） | 保留 | 中 |

### 可落成 lint 规则的约束

前提：`apps/portal` 目前没有任何 ESLint 配置（无 `.eslintrc*` / `eslint.config.*`，`package.json` 无 eslint 依赖与 lint 脚本，只有零散的 `eslint-disable-next-line` 注释）。下面所有规则都要先引入 ESLint（含 `react-hooks` 插件）才能落地。

- **R0 基线规则**：启用 `react-hooks/exhaustive-deps` 与 `@typescript-eslint/no-unused-vars`。依据：ChatShell.tsx:377 的注释正是在解释一个与 deps 规则相邻的取舍；D2/D3/D4 的死代码（未使用导出、未调用 setter）本可由静态工具提前暴露。
- **R2 ECharts 导入边界**：`echarts`、`echarts/core`、`echarts/components`、`echarts/charts` 只允许在文件名为 `components/**/echarts.ts` 的模块中导入；这些模块只允许经 `next/dynamic` 的 `import()` 引用，不允许静态导入。覆盖：`components/chat/backtest/echarts.ts`、`components/review/echarts.ts` 及其引用方。依据：chat/backtest/echarts.ts:19、review/echarts.ts:25、BacktestLibrary.tsx:13、ArtifactViewer.tsx:17。
- **R3 应用内导航**：`components/**`、`lib/**` 中禁止 `window.location.assign` / `window.location.replace` / `window.location.reload` 与对 `location.href` 赋值；白名单只允许出现在登出与会话失效处理中（当前 4 处：ChatShell.tsx:312、320、1296，PortalSidebar.tsx:33）。依据：lib/app-navigation.ts:6。
- **R4 浏览器载荷 schema**：`app/api/**/route.ts` 与 `lib/*-schemas.ts` 中每个 `z.object(...)` 必须链式调用 `.strict()`；schema 顶层禁止声明 `userId` / `assistantId` / `instanceId` / `projectId` 字段。依据：lib/workspace-schemas.ts:3、lib/workspace-api.ts:7、app/api/backtest-report/route.ts:7；onboarding 路由当前没有 schema，改造后自动纳入。
- **R5 界面偏好隔离**：`@/lib/ui-preferences` 只能被 `app/api/ui-preferences/route.ts` 导入；字符串 `/api/ui-preferences` 只能出现在 `components/screen/**`。依据：lib/ui-preferences.ts:5。

### 可删除的代码

- **D1 `POST /api/conversations`**（app/api/conversations/route.ts:112-129）
  - 删除范围：整个 `POST` handler，以及只服务于它的 `getIp` 导入和 `void cfg` / `void getIp(request)` 两行。
  - 证据：`grep 'api/conversations'` 在 src/components、tests、scripts 中的命中全是 GET 或带 id 的路径；scripts/smoke.ts:83 是 GET。前端新建会话由 ChatShell.tsx:789 本地生成 `web_${nanoid(16)}`。
  - 风险：外部客户端若直接调 POST 会拿到 405；仓库内无此类调用。
- **D2 `deletedArtifactIds` 链路**
  - 删除范围：ChatShell.tsx:109-111（常量与 `useMemo`）、ChatShell.tsx:1419（prop 透传）、MessageBubble.tsx:40-41 与 60（prop 声明与解构）、MessageBubble.tsx:206（`deleted=` 透传）、ArtifactCard.tsx 中 `deleted` prop 及“文件已删除”渲染分支。
  - 证据：`grep deletedArtifactIds` 在 components 下只有上述位置；ChatShell 传入的是恒空 `new Set<string>()`，没有任何写入；mock connector 里的同名字段是另一个私有状态，与此无关。
  - 风险：低。Portal 已是只读，不存在“用户从文件库删除”的入口。
- **D3 按回合选模型链路**
  - 删除范围：`components/chat/ModelPicker.tsx` 整个文件；`lib/models.ts` 中的 `FALLBACK_MODEL_OPTIONS`、`MODEL_OPTIONS`、`ModelOption`；`app/api/models/route.ts`（需再确认 scripts 与验收脚本无调用）；ChatShell.tsx:107-108 的 `selectedModel` state 及 863、1094 两处 `selectedModel \|\| undefined`；UsageShell.tsx 里的历史显示名表不在范围内（仍被用量页使用）。
  - 证据：`grep 'ModelPicker\|/api/models'` 在 src、tests、scripts 中零命中；`grep '\bMODEL_OPTIONS\b'` 只有定义处；`setSelectedModel(` 零调用，所以 `selectedModel` 恒为 `"auto"`。
  - 风险：中。删除后请求体里的 `model` 从显式 `"auto"` 变为不传；需确认 runtime 把缺省与 `"auto"` 同义。若要保留手选模型能力，则应反过来把 ModelPicker 接回 ChatShell，并给 LABELS 与兜底列表加一致性检查（当前 ModelPicker.tsx:65-66 的 `LABELS[item.model]` 是非空断言，兜底列表里出现 LABELS 没有的 id 会得到 `undefined` 标签）。见第 5 节。
- **D4 产物删除流程残骸**
  - 删除范围：`PORTAL_TYPES.ARTIFACT_DELETE_PREPARE` / `ARTIFACT_DELETE_CONFIRM`（envelope.ts:278-279）；错误码 `ARTIFACT_DELETE_CONFIRMATION_REQUIRED` / `_EXPIRED` / `ARTIFACT_DELETE_CONFLICT`（envelope.ts 的联合与 error-status.ts:70-72）；路由 `app/api/artifacts/[artifactId]/delete/prepare` 与 `delete/confirm`（两个 handler 都无条件返回 405，且各自带着一段描述已不存在行为的 JSDoc）；`components/chat/DeleteArtifactModal.tsx`；api.ts 中的 `prepareArtifactDelete` / `confirmArtifactDelete` 及 `DeletePrepareOutcome` 等类型；types.ts 中 `ArtifactDelete*Request/Result`；mock connector 的 300-303 行分发与 803-851 行 handler。
  - 证据：`grep ARTIFACT_DELETE` 在 src/portal/connector.ts 零命中（connector 不声明也不处理）；`grep DeleteArtifactModal` 在 components 下只有文件自身；api.ts 中两个函数只有 DeleteArtifactModal 调用。
  - 风险：低到中。删除的是永远返回 405 的路径；mock 的端到端验收脚本若脚本化点击删除需同步清理（未逐一核对 scripts/acceptance-*.mts）。

### 误判

components/automation/TaskDetailPanel.tsx:6、components/chat/MessageBubble.tsx:320、components/chat/ToolCallTimeline.tsx:9、components/chat/api.ts:525、components/chat/types.ts:241、:254、:277、components/review/method/sample.ts:10、components/workspace/SkillsPanel.tsx:441、lib/automation-schemas.ts:42、lib/db/schema.ts:96、lib/mock/connector.ts:85、:748、lib/protocol/envelope.ts:244、:256、:261、:270、:273、lib/protocol/error-status.ts:23、lib/protocol/types.ts:270。

### 需要用户裁决

1. **登录后落在首页还是问股**（app/page.tsx:7）。代码与注释说 2026-12-04 裁决“先落在首页”；docs/user-portal.md:34 与 docs/current-state.md 说 2026-12-05 裁决“登录后改落在问股 `/chat`”。推荐：以 12-05 为准，则 `/` 登录态应重定向到 `/chat`，首页只按地址访问；若首页仍是默认落地页，则改文档。两者必须只留一个说法。
2. **按回合手选模型是否还要**（D3）。ModelPicker 与 /api/models 目前是零引用的死代码，但 models.ts 与 ModelPicker.tsx 里留着三次 owner 裁决史。推荐：若近期不恢复手选，整条删除，裁决史并入 docs/user-portal.md；若要恢复，接回 ChatShell 并落 LINT（兜底列表 id 集合必须等于 LABELS 键集合）。
3. **“older runtimes”是否仍是支持目标**（ArtifactViewer.tsx:604）。Portal 与 runtime 同仓、同一发布脚本，按理不存在“旧 runtime + 新 Portal”的组合。推荐：把注释改成只描述现状（Portal 侧解析 xlsx 工作簿，回测分支依赖它），去掉“兼容旧 runtime”的说法；分支本身不要删。
4. **`artifact.library.list` 在 Portal 侧的去留**（envelope.ts:170）。connector 仍声明并处理该命令，但 Portal 没有任何前端调用方（api.ts 的 `fetchArtifactLibrary` 零引用），路由 `app/api/artifacts/library` 仍在。推荐：随 D4 一并删除 Portal 侧的客户端函数与路由，connector 侧能力另行决定。
5. **onboarding 路由允许浏览器覆盖 `instanceId` / `projectId`**（app/api/onboarding/route.ts:35-52）。注释说“改传 instanceId 由 runtime 反查 owner”，但代码是 `body.instanceId || session.instanceId`，浏览器可以提交任意 instanceId。推荐：只传 `session.instanceId`，请求体用 strict schema 只收 `strategyPackId/portfolioText/style/customText/notify`。这是安全语义，建议优先处理。
6. **Portal 与 runtime 的消息 metadata 列名不一致**（lib/db/schema.ts:174）。Portal 给 `conversation_messages` 加的是 `metadata_json`，runtime 用的是 `metadata`（src/db/index.ts:1183）。regenerate 路由注释称“镜像与 runtime 共库”，若属实，两列各写各的，反馈标注与内联附件是否真的进了权威库需要确认。推荐：先确认生产 `PORTAL_DB_PATH` 是否就是 runtime.db；若是，统一列名；若不是，删掉“共库”的说法。


## 第 2 份

## 注释审计 out-2（输入 chunk2.md，242 块）

说明：任务书里的输入路径 `chunk-2.md` 不存在，实际输入是 `chunk2.md`（242 个 `###` 块，全部在表内）。仓库未配置 ESLint（无 eslint 配置文件），下文所有 LINT 项目前均无任何强制。行号取块标题的第一个数字。

### 1. 逐块处置

| 文件:起始行 | 处置 | 现在由什么强制 | 依据（一句） | 具体动作（一句） | 置信度 |
|---|---|---|---|---|---|
| src/admin/partner-platform-page.ts:1 | DEL-CODE | 无 | 全文件只是 re-export，唯一调用方是 src/routes/platform.ts:9,1715,1722,1740，且都无参调用（走登录壳） | 删除本文件与 unified-app.ts 的 renderPartnerPlatformPage，routes/platform.ts 直接 import renderPlatformPage/renderLoginShell | 高 |
| src/admin/platform-page.ts:1 | DEL-CODE | 无 | 全文件是 re-export，唯一调用方 src/routes/platform.ts:8 | 删除本文件，routes 直接 import unified-app | 高 |
| src/admin/platform-ui/icons.ts:1 | 误判 | - | 普通模块说明 | 无 | 高 |
| src/admin/platform-ui/icons.ts:4 | 误判 | - | 图标规格说明 | 无 | 高 |
| src/admin/platform-ui/icons.ts:11 | 误判 | - | 用途说明 | 无 | 高 |
| src/admin/platform-ui/owner/owner-core.ts:1 | DEL-COMMENT | 无 | 说明"本模块不含 setView/启动"，属于对缺失物的叙述，import 关系已表达 | 删第 2-4 行，留首行 | 中 |
| src/admin/platform-ui/owner/owner-css.ts:1 | LINT | 无，且已被违反 | 注释称色值全部换成令牌，实际 owner-css.ts:30,32,43,67,72,83,84 仍是硬编码 hex；"原 platform-page.ts"已不存在 | 落规则 R1/R2；删掉对已不存在的 platform-page.ts 的叙述 | 高 |
| src/admin/platform-ui/owner/view-audit.ts:45 | TYPE | 无（JS 在模板字符串里，TS 看不到） | presetScope=null 表示不可点击是隐式约定 | 视图 JS 迁出模板字符串成真实 .ts 模块后，参数签名写 `scope: AuditScope \| null` | 中 |
| src/admin/platform-ui/owner/view-audit.ts:105 | KEEP | 无 | "空数据也显示全 0 是审计信息"是产品判断，读渲染代码推不出 | 保留 | 中 |
| src/admin/platform-ui/owner/view-audit.ts:155 | MOVE | 无 | "卡片新增技术区块"是变更叙述 | 删除，git 历史已有；无需进文档 | 高 |
| src/admin/platform-ui/owner/view-audit.ts:182 | 误判 | - | 功能描述 | 无 | 高 |
| src/admin/platform-ui/owner/view-cost.ts:1 | LINT | 服务端运行时脱敏（src/routes/platform.ts:1848-1855）；"无客户端费率表"无强制 | 注释称 Partner 不渲染按客户拆分，但第 16、66、107 行就在渲染；脱敏靠服务端而非注释 | 落规则 R3；把第 3 行改成与代码一致 | 高 |
| src/admin/platform-ui/owner/view-cost.ts:16 | 误判 | - | 描述正确，是上面的头注释过期 | 无 | 高 |
| src/admin/platform-ui/owner/view-cost.ts:99 | MOVE | 无 | 带提交号的修复叙述，且位于会下发到浏览器的 JS 字符串内 | 删除；git 历史（eade549）已有 | 高 |
| src/admin/platform-ui/owner/view-cost.ts:107 | 误判 | - | 函数说明 | 无 | 高 |
| src/admin/platform-ui/owner/view-diagnostic.ts:1 | LINT | src/services/run-diagnostic.ts 自述；tests/run-diagnostic-chain.test.ts 存在（未核实是否覆盖"无时间邻近"） | "只用显式 ID、不用时间邻近"是可静态查的 SQL 约束 | 落规则 R4 | 中 |
| src/admin/platform-ui/owner/view-diagnostic.ts:60 | KEEP | 无 | n.a. 不计入覆盖率是契约语义，读代码推不出 | 保留 | 中 |
| src/admin/platform-ui/owner/view-diagnostic.ts:70 | 误判 | - | 段落标签 | 无 | 高 |
| src/admin/platform-ui/owner/view-diagnostic.ts:81 | 误判 | - | 段落标签 | 无 | 高 |
| src/admin/platform-ui/owner/view-diagnostic.ts:94 | 误判 | - | 段落标签 | 无 | 高 |
| src/admin/platform-ui/owner/view-diagnostic.ts:103 | 误判 | - | 段落标签 | 无 | 高 |
| src/admin/platform-ui/owner/view-diagnostic.ts:112 | 误判 | - | 段落标签 | 无 | 高 |
| src/admin/platform-ui/owner/view-diagnostic.ts:121 | 误判 | - | 段落标签 | 无 | 高 |
| src/admin/platform-ui/owner/view-diagnostic.ts:133 | 误判 | - | 段落标签 | 无 | 高 |
| src/admin/platform-ui/owner/view-diagnostic.ts:142 | 误判 | - | 段落标签 | 无 | 高 |
| src/admin/platform-ui/owner/view-diagnostic.ts:154 | 误判 | - | 段落标签 | 无 | 高 |
| src/admin/platform-ui/owner/view-diagnostic.ts:191 | 误判 | - | 函数说明 | 无 | 高 |
| src/admin/platform-ui/owner/view-instances.ts:1 | DEL-COMMENT | 无 | "与原 platform-page.ts 完全对等"，原文件已不存在 | 删第 3 行 | 高 |
| src/admin/platform-ui/owner/view-rules.ts:1 | 误判 | - | 模块说明 | 无 | 高 |
| src/admin/platform-ui/owner/view-source.ts:1 | DEL-COMMENT | 无 | "此前该表只写不读"是历史叙述 | 删括号里的历史句，留数据源说明 | 中 |
| src/admin/platform-ui/partner/view-customers.ts:1 | MOVE | 无 | "现状对等 / 增强（设计方案 §5.2）/ 待确认项①"是设计变更叙述；对应方案只在 docs/archive/platform-partner-admin-design-pre-consolidation-2026-07-28.md | 头注释缩成一句数据源说明；若"全量拉取性能"仍是待办，进当前任务台账 | 中 |
| src/admin/platform-ui/partner/view-customers.ts:24 | 误判 | - | 说明聚合口径 | 无 | 高 |
| src/admin/platform-ui/partner/view-overview.ts:1 | MOVE | 无 | 同上，变更叙述 | 缩成一句 | 中 |
| src/admin/platform-ui/partner/view-overview.ts:6 | 误判 | - | 函数说明 | 无 | 高 |
| src/admin/platform-ui/partner/view-overview.ts:12 | 误判 | - | 函数说明 | 无 | 高 |
| src/admin/platform-ui/partner/view-overview.ts:21 | 误判 | - | 说明排序口径 | 无 | 高 |
| src/admin/platform-ui/partner/view-quality.ts:1 | MOVE | 无 | 同上，变更叙述 | 缩成一句 | 中 |
| src/admin/platform-ui/partner/view-quality.ts:20 | 误判 | - | 说明聚合口径 | 无 | 高 |
| src/admin/platform-ui/partner/view-runtime.ts:1 | MOVE | 无 | 同上，变更叙述 | 缩成一句 | 中 |
| src/admin/platform-ui/partner/view-runtime.ts:22 | 误判 | - | 说明聚合口径 | 无 | 高 |
| src/admin/platform-ui/primitives.ts:1 | KEEP | 无 | 解释 helper 为何是 JS 字符串注入（SSR 骨架 + 客户端填充），是跨模块的隐式耦合 | 保留 | 中 |
| src/admin/platform-ui/primitives.ts:5 | 误判 | - | 段落标签 | 无 | 高 |
| src/admin/platform-ui/shell.ts:1 | KEEP | 无 | 说明 shell 导出的字符串与各视图字符串之间的全局函数契约，TS 看不到 | 保留 | 中 |
| src/admin/platform-ui/shell.ts:5 | 误判 | - | 段落标签 | 无 | 高 |
| src/admin/platform-ui/shell.ts:42 | 误判 | - | 函数说明 | 无 | 高 |
| src/admin/platform-ui/tokens.ts:1 | LINT | 无，且已被违反 | "色彩只在 tokens.ts 定义"，实际 owner-css.ts 与 unified-app.ts:32 有硬编码 hex | 落规则 R1 | 高 |
| src/admin/platform-ui/tokens.ts:5 | 误判 | - | 段落标签 | 无 | 高 |
| src/admin/platform-ui/unified-app.ts:205 | KEEP | 无 | HTML 禁止 form 嵌套，解释为何改密卡用 div + click，属于外部规范 | 保留 | 高 |
| src/admin/platform-ui/unified-app.ts:224 | 误判 | - | 模块说明 | 无 | 高 |
| src/admin/platform-ui/unified-app.ts:237 | 误判 | - | 函数说明 | 无 | 高 |
| src/admin/platform-ui/unified-app.ts:257 | DEL-CODE | 无 | trimmedCoreJs 全仓库零引用（grep src tests），且把 portalPublicUrl 硬编码成 localhost:3100 | 删除 257-260 行 | 高 |
| src/admin/platform-ui/unified-app.ts:266 | 误判 | - | 复述相邻三元表达式 | 无 | 高 |
| src/admin/platform-ui/unified-app.ts:268 | DEL-COMMENT | 无 | "IS_PARTNER 控制脱敏分支"暗示客户端负责脱敏，实际在服务端；`costJs = \`${COST_JS}\`` 是恒等赋值 | 删注释，costJs 内联 | 中 |
| src/admin/platform-ui/unified-app.ts:270 | 误判 | - | 复述相邻代码 | 无 | 高 |
| src/admin/platform-ui/unified-app.ts:292 | 误判 | - | 复述相邻代码 | 无 | 高 |
| src/admin/platform-ui/unified-app.ts:300 | 误判 | - | 函数说明 | 无 | 高 |
| src/admin/platform-ui/unified-app.ts:321 | DEL-CODE | 无 | 只被 partner-platform-page.ts 使用，见本表第 1 行 | 删除 renderPartnerPlatformPage（321-325） | 高 |
| src/channels/qq-binding-store.ts:89 | TEST | tests/qq-binding.test.ts:217 只断言 0600，无原子性断言 | 注释复述"临时文件再改名"，约束是崩溃后不留半截密钥文件 | 删注释；若要保留约束，补"写入中断不留可解析的部分文件"测试 | 中 |
| src/channels/qq-connect.ts:3 | KEEP | 无 | @tencent-connect/qqbot-connector 1.2.0 的 CJS 构建缺文件，属外部包缺陷 | 保留 | 高 |
| src/channels/qq-inbound.ts:25 | KEEP | 无 | QQ 被动回复的 msg_seq 1..4 / 60 分钟窗口是平台规则 | 保留，去掉日期 | 高 |
| src/channels/qq-inbound.ts:128 | TEST | 未核实 | "自身吞异常"是可测的函数契约 | 补"处理失败时 handleQqInboundMessage 仍 resolve"的测试，注释缩成一句 | 中 |
| src/channels/qq-inbound.ts:136 | TEST | tests/qq-inbound.test.ts:145"非绑定者消息被忽略" | 约束已有等价测试 | 注释可删，测试即依据 | 中 |
| src/channels/qq-inbound.ts:155 | TEST | tests/qq-inbound.test.ts:145-168 | 入站幂等已有等价测试 | 注释可删 | 中 |
| src/channels/qq-inbound.ts:211 | KEEP | 无 | QQ 文本消息不渲染 Markdown 是渠道约束 | 保留 | 中 |
| src/channels/weixin-listener-worker.ts:45 | 误判 | - | 解释回执文案的意图 | 无 | 高 |
| src/channels/weixin-listener-worker.ts:88 | 误判 | - | 解释分支意图 | 无 | 高 |
| src/channels/weixin-message-bridge.ts:275 | KEEP | 无 | 解释与 Portal 上传共用 7 天 TTL 清理路径，跨模块事实 | 保留 | 中 |
| src/channels/weixin-message-bridge.ts:295 | KEEP | 无 | 解释 markTurnStart 到 artifact turn_id 到网页端卡片的跨模块链路 | 保留，去掉 T-328 引用 | 中 |
| src/channels/weixin-message-bridge.ts:306 | KEEP | 无 | 解释为何 id 用 turnId 而非幂等键（三方同键） | 保留，删事故数字与日期 | 中 |
| src/channels/weixin-message-bridge.ts:384 | TEST | tests/weixin-inbound-idempotency-contract.test.ts（未逐条核实） | 助手行与 user 行共用 requestId 是去重契约 | 确认测试覆盖后把注释缩成一句 | 中 |
| src/channels/weixin-message-bridge.ts:398 | KEEP | 无 | "文本回复优先于附件卡片"是优先级裁决 | 保留 | 中 |
| src/channels/weixin-mobile.ts:463 | TEST | tests/weixin-channel-governance.test.ts（未核实 skipChunks） | skipChunks 语义可测 | 补"重试不重复投递已送达分片"断言（若缺） | 中 |
| src/channels/weixin-mobile.ts:502 | 误判 | - | 说明返回字段含义 | 无 | 高 |
| src/channels/weixin-shared.ts:1 | LINT | 无；src/db/index.ts:2444 仍用 `last_error LIKE '%ret=-2%'` 字符串匹配 | "bridge 是唯一抛错点、weixinErrorCode 是唯一分类器"是可静态查的模块约束 | 落规则 R5；头注释删掉"之前…"的变革叙述 | 中 |
| src/channels/weixin-shared.ts:20 | KEEP | 无 | ret=-2 是微信外部接口的错误码 | 保留 | 高 |
| src/channels/weixin-shared.ts:34 | KEEP | 无 | 字符串兜底仍被 src/routes/platform.ts:1078 以 message 字符串调用，不是遗留 | 保留 | 高 |
| src/db/index.ts:12 | DEL-COMMENT | 无 | 复述下一行 mkdirSync | 删除 | 高 |
| src/db/index.ts:21 | DEL-COMMENT | 无 | 复述函数名 | 删除 | 高 |
| src/db/index.ts:1192 | KEEP | 无 | 生产库就地初始化、不替换用户数据，是部署约束而非代码事实 | 保留 | 中 |
| src/db/index.ts:1218 | 误判 | - | 说明列内容 | 无 | 高 |
| src/db/index.ts:1220 | KEEP | 无 | 解释 NULL 行的语义（迁移前行为） | 保留 | 中 |
| src/db/index.ts:1300 | 误判 | - | 说明列用途 | 无 | 高 |
| src/db/index.ts:1542 | 误判 | - | 迁移块说明 | 无 | 中 |
| src/db/index.ts:1984 | DEL-COMMENT | 无 | 函数体只有 markMigration（1981-1986），注释却描述"增量列…旧调用方可读"，与代码矛盾 | 删除注释，或改成一句"空迁移，仅占 key" | 高 |
| src/db/index.ts:1989 | KEEP | 无 | "用户域强制 scope、系统域 scope 为 NULL"是数据域设计约束 | 保留 | 中 |
| src/db/index.ts:2337 | 误判 | - | 说明为何重复 ensureColumn | 无 | 中 |
| src/db/index.ts:2340 | KEEP | 无 | framework/strategy 两层是 owner 产品裁决，列定义表达不了 | 保留 | 高 |
| src/db/index.ts:2349 | 误判 | - | 说明列用途 | 无 | 高 |
| src/db/index.ts:2351 | 误判 | - | 说明列用途 | 无 | 高 |
| src/db/index.ts:2356 | 误判 | - | 说明列用途 | 无 | 高 |
| src/db/index.ts:2358 | 误判 | - | 说明列用途 | 无 | 高 |
| src/db/index.ts:2363 | LINT | 无（目前 2 处 INSERT 都在 src/services/attention-items.ts） | "写入只发生在自动化终态钩子"可表达为写入点白名单 | 落规则 R6 | 中 |
| src/db/index.ts:2416 | 误判 | - | 产品理由（提醒与修复事项分级） | 无 | 中 |
| src/db/index.ts:2456 | 误判 | - | 说明列用途 | 无 | 高 |
| src/db/index.ts:2636 | KEEP | 无 | 只影响早期本地库、append-only 触发器需临时摘除、空串表示持续有效，均为非显然陷阱 | 保留；"空串=持续有效"建议补测试 | 中 |
| src/db/schema.ts:224 | KEEP | 无 | 说明与历史 Workspace YAML 的区别 | 保留 | 中 |
| src/db/schema.ts:472 | TEST | src/runtime/trace.ts:165 运行时 `if (input.runId …)`；tests/t-459-trace-observability.test.ts | "交互会话不落载荷"是隐私裁决 | 确认测试含"无 runId 不写"断言，注释缩成一句 | 中 |
| src/db/schema.ts:498 | KEEP | 无 | env 基线与 DB 覆盖的优先级是运行时约定 | 保留 | 中 |
| src/db/schema.ts:575 | 误判 | - | 列说明 | 无 | 高 |
| src/db/schema.ts:608 | TEST | tests/confirmation-rejection-ledger.test.ts | 拒绝账本尽力而为 | 注释缩成一句 | 中 |
| src/db/schema.ts:672 | LINT | 同 db/index.ts:2363 | 同一段话在 db/index.ts 与 schema.ts 各写一份 | 落规则 R6；schema.ts 只留一行指向索引 | 中 |
| src/db/schema.ts:735 | KEEP | 无 | sentChunks 的重试语义读列名推不出 | 保留 | 中 |
| src/db/schema.ts:1214 | 误判 | - | 表说明 | 无 | 高 |
| src/db/schema.ts:1229 | KEEP | 无 | 说明 Agent Space 域只存引用、事实源在旧表，是边界约束 | 保留 | 中 |
| src/db/schema.ts:1475 | 误判 | - | 表说明 | 无 | 高 |
| src/db/schema.ts:1490 | 误判 | - | 表说明 | 无 | 高 |
| src/db/schema.ts:1521 | 误判 | - | 表说明 | 无 | 高 |
| src/db/schema.ts:1551 | 误判 | - | 表说明 | 无 | 高 |
| src/handlers/data-quality-report.ts:92 | LINT | 无 | "启动早期调用一次"可静态查 | 落规则 R7 | 中 |
| src/handlers/review.ts:391 | DEL-CODE | 无 | reviewQuoteResult（232-234）恒返回空数组，380-385 的 else 分支必然得到 undefined | 删除 reviewQuoteResult 与 else 分支，保留一条 missing_quote 的 source quality 记录 | 中 |
| src/handlers/review.ts:744 | KEEP | 无 | 标题集合对应复盘 agent 的实际输出格式 | 保留 | 中 |
| src/handlers/review.ts:819 | KEEP | 无 | 投影没有 sourceDate 列，解释宽容语义的来源 | 保留 | 中 |
| src/handlers/review.ts:844 | 误判 | - | 说明透出字段的用途 | 无 | 高 |
| src/handlers/review.ts:1097 | KEEP | 无 | "不加 status filter"是产品决策 | 保留 | 中 |
| src/handlers/review.ts:1100 | 误判 | - | 段落标签 | 无 | 高 |
| src/handlers/review.ts:1126 | 误判 | - | 段落标签 | 无 | 高 |
| src/handlers/review.ts:1136 | 误判 | - | 段落标签 | 无 | 高 |
| src/handlers/review.ts:1279 | MOVE | 无 | "T-450 尾巴：此前两处各持一份"是变更叙述 | 删括号内叙述，留首句 | 高 |
| src/handlers/review.ts:1300 | 误判 | - | 步骤标签 | 无 | 高 |
| src/handlers/review.ts:1311 | 误判 | - | 步骤标签 | 无 | 高 |
| src/handlers/review.ts:1384 | 误判 | - | 段落标签 | 无 | 高 |
| src/index.ts:37 | LINT | 无 | "信号注册先于 main 的第一个 await"可静态查 | 落规则 R8 | 高 |
| src/index.ts:51 | KEEP | 无 | 解释按 run 整段而非轮次计数的原因（commit/deliver 阶段孤儿化） | 保留，删具体事故人名与日期 | 中 |
| src/index.ts:77 | 误判 | - | 步骤标签 | 无 | 高 |
| src/index.ts:83 | 误判 | - | 解释启动恢复策略 | 无 | 中 |
| src/index.ts:92 | 误判 | - | 说明调用顺序 | 无 | 中 |
| src/index.ts:96 | DEL-COMMENT | 无 | 与 data-quality-report.ts:92 重复 | 删除 | 高 |
| src/index.ts:99 | 误判 | - | 步骤标签 | 无 | 高 |
| src/index.ts:103 | KEEP | 无 | 解释 scheduler 不依赖外部 agent 可执行文件 | 保留 | 中 |
| src/index.ts:107 | 误判 | - | 说明组件用途 | 无 | 高 |
| src/lib/beijing-day.ts:1 | LINT | 无（当前 grep 未见违规） | "按天统计一律归北京日"可静态查 | 落规则 R9 | 中 |
| src/lib/beijing-day.ts:5 | LINT | 无（当前 grep 未见违规） | 明确点名禁止 `substr(created_at,1,10)` | 并入规则 R9 | 中 |
| src/lib/config.ts:78 | 误判 | - | 配置项说明 | 无 | 高 |
| src/lib/confirmation-contract.ts:1 | MOVE | 无；tests/confirmation-contract-entry.test.ts 覆盖部分 | 头注释 20 行里大半是 9-13/9-14/10-27 的事故叙述 | 事故背景移入 T-506 文档，代码留"本表只约束外壳、语义校验与执行期比对在别处"三句 | 中 |
| src/lib/confirmation-contract.ts:147 | KEEP | 无 | "原样填入，改写等于换了用户确认的内容"是产品理由 | 保留 | 中 |
| src/lib/confirmation-contract.ts:165 | KEEP | 无 | 解释为何用 JSON 字符串整体传递（裁剪会改写有含义的 null） | 保留 | 中 |
| src/lib/customer-output.ts:126 | KEEP | 无 | 正则边界断言的理由读模式推不出 | 保留 | 中 |
| src/lib/customer-output.ts:129 | 误判 | - | 规则标签 | 无 | 高 |
| src/lib/customer-output.ts:131 | 误判 | - | 规则标签 | 无 | 高 |
| src/lib/load-env.ts:3 | TEST | 未找到等价测试 | "NODE_ENV=test 不加载 .env"是可测的隔离约束 | 补一条测试：test 环境下 import load-env 不读 .env；注释缩成一句 | 中 |
| src/lib/logger.ts:12 | 误判 | - | 解释空 catch | 无 | 中 |
| src/lib/logger.ts:15 | LINT | 无，且已被违反：src 下 logger.ts 之外有 17 处 console.*（project-registry、user-identity、sandbox-context、invest-agent-service-tools 及 scripts） | "所有出口共用同一序列化"可静态查 | 落规则 R10 | 高 |
| src/lib/logger.ts:47 | 误判 | - | 解释空 catch | 无 | 中 |
| src/lib/mastra-portfolio-backend.ts:1 | KEEP | 无 | 解释为何投影保留完整载荷 | 保留；删掉已过期的"while the migration branch converges" | 中 |
| src/lib/method-change-backend.ts:69 | 误判 | - | 参数说明 | 无 | 高 |
| src/lib/method-change-backend.ts:73 | 误判 | - | 段落标签 | 无 | 高 |
| src/lib/method-change-backend.ts:160 | DEL-CODE | 无 | 161-214 行的 workspaceInitialized / MethodChangeYamlRecord / toYaml / fromYaml 在文件内外零引用 | 删除 160-214 行 | 高 |
| src/lib/method-change-backend.ts:313 | DEL-CODE | 无 | data-backend.ts:13-19 把 BackendKind 固定为 "mastra"，selectBackend 恒返回 mastra | `methodChangeBackend = mastraMethodChangeBackend`，删 selectBackend 与 __reset…WorkspaceInitCache | 高 |
| src/lib/review-viewpoint-backend.ts:160 | DEL-CODE | 无 | 注释位于 sqliteReviewViewpointBackend.resolve 内，该对象（132-235）在 src/tests/scripts 零引用 | 删除 sqliteReviewViewpointBackend | 中 |
| src/lib/review-viewpoint-backend.ts:236 | DEL-CODE | 无 | 237-293 行的 workspaceInitialized / ReviewViewpointYamlRecord / compositeKey / fromYaml 零引用 | 删除 236-293 行 | 高 |
| src/lib/sandbox-confirmation.ts:16 | 误判 | - | 复述函数名 | 无 | 中 |
| src/lib/sandbox-confirmation.ts:39 | TEST | tests/confirmation-rejection-ledger.test.ts | 账本失败不阻塞是可测语义 | 确认测试含"写入抛错仍 resolve"；注释可删 | 中 |
| src/lib/sqlite-portfolio-backend.ts:1 | DEL-CODE | 无 | src/tests/scripts 中零 importer；"工作包 4 切换后可作回退"的前提已被 data-backend.ts:4 推翻 | 删除整个文件 | 高 |
| src/lib/trace-payload.ts:3 | TEST | tests/t-459-trace-observability.test.ts（未核实头尾比例） | "超限保留头 75% + 尾 25% 且标记 truncated"是可测契约 | 确认测试断言 truncated=true 与头尾都在；删"反作弊条款" | 中 |
| src/lib/user-identity.ts:58 | KEEP | 无 | 改绑归档的产品语义（人的通道 vs 投资档案） | 保留 | 中 |
| src/lib/workspace-store.ts:1 | DEL-COMMENT | 无 | "工作包 3 引入、工作包 4 接入"是过期的计划叙述 | 删后 8 行，留首段 | 高 |
| src/lib/workspace-store.ts:22 | 误判 | - | 段落标签 | 无 | 高 |
| src/lib/workspace.ts:26 | KEEP | 无 | 解释只读检查的存在理由（避免 GET 触发副作用） | 保留 | 中 |
| src/mastra/agent-factory.ts:12 | KEEP | 无 | "无 Mastra Memory，历史由调用方每轮重传"是架构事实 | 保留 | 中 |
| src/mastra/agent-factory.ts:22 | 误判 | - | 函数说明 | 无 | 高 |
| src/mastra/agent-factory.ts:25 | KEEP | 无 | 解释为何 0 也仍然挂载处理器 | 保留，删日期与提交号 | 中 |
| src/mastra/agent-factory.ts:35 | KEEP | 无 | 解释为何无条件挂载 | 保留 | 中 |
| src/mastra/bindings.ts:32 | 误判 | - | 字段说明 | 无 | 高 |
| src/mastra/bindings.ts:67 | 误判 | - | 复述下一行 | 无 | 高 |
| src/mastra/deepseek-reasoning-compat.ts:1 | KEEP | 无 | DeepSeek 对 tools 请求的 reasoning_content 要求是外部 API 行为 | 保留 | 高 |
| src/mastra/deepseek-reasoning-compat.ts:50 | KEEP | 无 | 函数契约（返回 undefined 保持引用相等） | 保留 | 中 |
| src/mastra/external-mcp.ts:17 | KEEP | 无 | 连接韧性的设计取舍与降级语义 | 保留；tests/external-mcp-resilience.test.ts 已覆盖 | 中 |
| src/mastra/external-mcp.ts:104 | 误判 | - | 解释分支 | 无 | 高 |
| src/mastra/external-mcp.ts:119 | 误判 | - | 复述代码 | 无 | 高 |
| src/mastra/external-mcp.ts:190 | KEEP | 无 | @mastra/mcp 返回形态的兼容说明；旧形态是否仍会出现见"需要裁决" | 待裁决后保留或删除 legacy 分支 | 低 |
| src/mastra/external-mcp.ts:229 | KEEP | 无 | "先审计全量再改写"的顺序约束读代码推不出 | 保留 | 中 |
| src/mastra/external-mcp.ts:252 | 误判 | - | 解释空 catch | 无 | 高 |
| src/mastra/external-mcp.ts:258 | KEEP | 无 | Mastra 核心在 execute 前校验，属于框架行为 | 保留 | 中 |
| src/mastra/external-mcp.ts:271 | 误判 | - | 解释空 catch | 无 | 高 |
| src/mastra/lenient-tool-input.ts:6 | KEEP | 无 | 宽容矫正的边界规则与证据 | 保留，删事故流水 | 中 |
| src/mastra/lenient-tool-input.ts:61 | 误判 | - | 解释守卫顺序 | 无 | 高 |
| src/mastra/lenient-tool-input.ts:65 | 误判 | - | 解释分支 | 无 | 高 |
| src/mastra/lenient-tool-input.ts:164 | 误判 | - | 函数说明 | 无 | 高 |
| src/mastra/lenient-tool-input.ts:203 | 误判 | - | 复述代码 | 无 | 高 |
| src/mastra/model-gateway.ts:1 | KEEP | 无 | Mastra model router 丢弃配置级 fetch，属框架行为 | 保留，删提交号 | 高 |
| src/mastra/model-gateway.ts:93 | DEL-COMMENT | 无 | 与文件头注释重复，再讲一遍提交号 | 删除 | 高 |
| src/mastra/model-gateway.ts:130 | KEEP | 无 | owner 裁决与环境变量覆盖 | 保留 | 高 |
| src/mastra/model-gateway.ts:144 | KEEP | 无 | GLM 官方档位与 owner 裁决 | 保留 | 高 |
| src/mastra/run-turn.ts:28 | 误判 | - | 字段说明 | 无 | 高 |
| src/mastra/run-turn.ts:34 | KEEP | 无 | 解释失败路径也要带载荷 | 保留，删日期与运行号 | 中 |
| src/mastra/run-turn.ts:72 | KEEP | 无 | 强制收尾错误的根因与职责划分 | 保留，删日期 | 中 |
| src/mastra/run-turn.ts:126 | 误判 | - | 参数说明 | 无 | 高 |
| src/mastra/run-turn.ts:136 | 误判 | - | 参数说明 | 无 | 高 |
| src/mastra/run-turn.ts:383 | KEEP | 无 | 解释采集是旁路、落库由调用方决定 | 保留 | 中 |
| src/mastra/run-turn.ts:488 | TEST | tests/mastra-facade.test.ts 涉及 reasoning/partialText（未核实断言） | "思考流不得进文本缓冲"是可测的安全语义 | 确认有"reasoning chunk 不进 partialText"断言；注释缩成一句 | 中 |
| src/mastra/run-turn.ts:508 | 误判 | - | 复述代码 | 无 | 高 |
| src/mastra/run-turn.ts:518 | DEL-COMMENT | 无 | 与 488 行注释重复 | 删除 | 中 |
| src/mastra/run-turn.ts:526 | TEST | tests/mastra-facade.test.ts 涉及 tool-error（未核实） | "tool-error 不算流级失败"是可测语义 | 确认测试断言单次 tool-error 后轮次继续；删事故叙述 | 中 |
| src/mastra/run-turn.ts:539 | 误判 | - | 解释映射 | 无 | 中 |
| src/mastra/run-turn.ts:546 | 误判 | - | 复述代码 | 无 | 高 |
| src/mastra/run-turn.ts:548 | 误判 | - | 复述代码 | 无 | 高 |
| src/mastra/run-turn.ts:565 | 误判 | - | 解释去重 | 无 | 高 |
| src/mastra/run-turn.ts:590 | 误判 | - | 类型说明 | 无 | 高 |
| src/mastra/run-turn.ts:608 | KEEP | 无 | 解释为何优先 fullStream | 保留 | 中 |
| src/mastra/run-turn.ts:642 | KEEP | 无 | 上限 50 与自动化预算 30 的关系 | 保留；tests/agent-execution-budget.test.ts 已存在 | 中 |
| src/mastra/run-turn.ts:682 | TEST | 未核实 | seq 递增、回调异常不影响轮次是可测的 | 补断言；删注释 | 中 |
| src/mastra/run-turn.ts:689 | 误判 | - | 解释空 catch | 无 | 高 |
| src/mastra/run-turn.ts:705 | 误判 | - | 复述代码 | 无 | 高 |
| src/mastra/run-turn.ts:708 | 误判 | - | 解释变量 | 无 | 高 |
| src/mastra/run-turn.ts:787 | DEL-COMMENT | 无 | 与 model-gateway.ts:130/144 的注释重复 | 删除 | 高 |
| src/mastra/run-turn.ts:810 | 误判 | - | 复述代码 | 无 | 高 |
| src/mastra/run-turn.ts:827 | KEEP | 无 | 解释只解除看门狗而不记首字 | 保留 | 中 |
| src/mastra/run-turn.ts:875 | 误判 | - | 复述代码 | 无 | 高 |
| src/mastra/run-turn.ts:878 | 误判 | - | 复述代码 | 无 | 高 |
| src/mastra/tool-discovery.ts:1 | KEEP | 无 | 两段式发现的设计与回退开关；tests/tool-discovery.test.ts 存在 | 保留 | 中 |
| src/mastra/tool-discovery.ts:36 | KEEP | 无 | 哪些工具常驻是产品裁决 | 保留 | 中 |
| src/mastra/tool-discovery.ts:42 | KEEP | 无 | 记录了把工具埋进目录后的实际后果 | 保留 | 高 |
| src/mastra/tool-discovery.ts:49 | KEEP | 无 | 同上 | 保留 | 高 |
| src/mastra/tool-discovery.ts:54 | KEEP | 无 | 同上 | 保留 | 高 |
| src/mastra/tool-discovery.ts:63 | KEEP | 无 | 同上 | 保留 | 高 |
| src/mastra/tool-discovery.ts:68 | KEEP | 无 | 频次依据 | 保留 | 中 |
| src/mastra/tool-discovery.ts:88 | KEEP | 无 | owner 裁决及实测依据 | 保留 | 高 |
| src/mastra/tool-discovery.ts:96 | KEEP | 无 | 说明合成组不走调度壳 | 保留 | 中 |
| src/mastra/tool-discovery.ts:114 | KEEP | 无 | 开关的适用范围 | 保留 | 中 |
| src/mastra/tool-discovery.ts:252 | LINT | 无 | "输入必须已是 observer 包装后的 toolsets"是调用顺序约束，错了审计静默丢失 | 落规则 R11 | 中 |
| src/mastra/tool-discovery.ts:283 | 误判 | - | 解释分支 | 无 | 高 |
| src/mastra/tool-discovery.ts:287 | KEEP | 无 | 解释合成组特例 | 保留 | 中 |
| src/mastra/tool-result-budget.ts:1 | KEEP | 无 | Mastra 序列化器只认 typed output，属框架行为 | 保留，删两次事故流水；tests/tool-result-budget.test.ts 已存在 | 中 |
| src/mastra/tool-result-budget.ts:104 | KEEP | 无 | 同上，紧邻改写点 | 保留 | 中 |
| src/mastra/tool-result-budget.ts:117 | TEST | tests/tool-result-budget.test.ts（未核实） | 形态异常一律透传是可测的 | 确认有非数组 prompt 的断言；删注释 | 中 |
| src/mastra/tool-result-budget.ts:128 | KEEP | 无 | 框架形态说明 | 保留 | 中 |
| src/mastra/tool-result-offload.ts:1 | TEST | 代码 70-71 行有 scope 校验，但未找到跨会话测试；且任一侧 conversationId 为空即放行 | "跨会话不可读是安全边界"是安全语义 | 补跨 user/instance/conversation 读取被拒的测试；注释写明空 conversationId 的放行条件 | 中 |
| src/mastra/tool-result-offload.ts:174 | 误判 | - | 函数说明 | 无 | 高 |
| src/mastra/tool-result-offload.ts:213 | KEEP | 无 | MCP execute 返回形态 | 保留 | 中 |
| src/mastra/tool-result-offload.ts:227 | KEEP | 无 | structuredContent 形态及程序化消费方 | 保留 | 中 |
| src/mastra/tools/index.ts:27 | KEEP | 无 | 解释 lenientZodObject 的目的与边界 | 保留，删日期 | 中 |
| src/mastra/tools/index.ts:39 | KEEP | 无 | 解释为何直接传 context | 保留 | 中 |
| src/mastra/tools/registry.ts:1 | LINT | 无 | TOOL_SPECS 用 filter 生成（119-120），暴露集合里写错的 id 会被静默丢弃 | 落规则 R12 | 中 |
| src/mastra/tools/registry.ts:15 | LINT | 无 | 同上 | 并入规则 R12 | 中 |
| src/mastra/tools/registry.ts:48 | KEEP | 无 | 哪些工具对 Agent 可见是产品裁决 | 保留 | 中 |
| src/mastra/tools/registry.ts:74 | KEEP | 无 | 同上 | 保留 | 中 |
| src/mastra/tools/registry.ts:82 | LINT | 无（当前集合里没有 approve） | "approve 永不暴露"可静态查 | 落规则 R13 | 中 |
| src/mastra/tools/registry.ts:85 | KEEP | 无 | 暴露裁决 | 保留 | 中 |
| src/mastra/tools/registry.ts:87 | KEEP | 无 | 暴露裁决 | 保留 | 中 |
| src/mastra/tools/registry.ts:94 | KEEP | 无 | 暴露裁决 | 保留 | 中 |
| src/mastra/tools/registry.ts:101 | KEEP | 无 | 暴露裁决 | 保留 | 中 |
| src/mastra/tools/registry.ts:109 | KEEP | 无 | 暴露裁决 | 保留 | 中 |

### 可落成 lint 规则的约束

前提：仓库没有 ESLint。以下规则都需要先引入 lint 基座，或写成 `scripts/` 下的确定性检查脚本并入 `npm run typecheck`/测试。

- **R1 色值只在设计令牌里定义**：`src/admin/platform-ui/` 下除 `tokens.ts` 外，源码中禁止出现 hex 颜色字面量。覆盖 platform-ui 全部 .ts。依据：tokens.ts:1、owner-css.ts:1。当前已有 8 处以上违规。
- **R2 CSS 类名与 JS 引用一致**：owner-css.ts 的类名被各视图的 JS 字符串按字面引用，TS 查不到。可做成脚本：提取视图 JS 字符串里的 `class="…"`，与 CSS 里定义的选择器比对，报告只被引用未定义的类。依据：owner-css.ts:1。
- **R3 Partner 视图不输出明文身份**：`src/admin/platform-ui/partner/**` 以及任何 `IS_PARTNER` 分支内，禁止出现 `instanceId`、`owner.id`、`userId` 的渲染表达式。依据：view-cost.ts:1、:16、:107；unified-app.ts:268。服务端脱敏在 src/routes/platform.ts:1848，规则只是防止前端绕过。
- **R4 运行诊断只用显式 ID 关联**：`src/services/run-diagnostic.ts` 的 SQL 片段禁止出现 `julianday(`、`datetime(`、`ABS(` 与时间列比较。依据：view-diagnostic.ts:1。
- **R5 微信错误分类单一出口**：`src/channels/` 内只有 weixin-message-bridge.ts 可以 `new WeixinPushError`；只有 weixin-shared.ts 可以对错误文本做 `ret=`/`errcode=` 子串匹配。依据：weixin-shared.ts:1。已知例外：src/db/index.ts:2444 的 SQL `LIKE '%ret=-2%'`，需要显式豁免或改成按 reason code 列过滤。
- **R6 受限表的写入点白名单**：`INSERT INTO attention_items`（及 Drizzle `insert(attentionItems)`）只允许出现在 `src/services/attention-items.ts`；`insert(automationToolPayloads)` 只允许出现在 `src/runtime/trace.ts` 且外层有 runId 判断；`insert(confirmationRejections)` 只允许出现在 `src/lib/sandbox-confirmation.ts`。依据：db/index.ts:2363、schema.ts:472、:608、:672。
- **R7 启动顺序的必需调用**：`src/index.ts` 的 `main` 中必须出现 `registerDataQualityAlertSink()`、`applyMcpServerOverridesOnStartup()`，且位于 `await startServer()` 之前。依据：data-quality-report.ts:92、index.ts:92、:96。
- **R8 信号处理器先于第一个 await**：`src/index.ts` 的 `main` 函数体内，`process.on("SIGINT"|"SIGTERM")` 的行号必须小于第一个 `await`。依据：index.ts:37。
- **R9 按天统计走北京日表达式**：`src/` 内 SQL 字符串禁止 `substr(<col>_at, 1, 10)`、`date(<col>_at)`、`strftime("%Y-%m-%d", <col>_at)`，只能用 `CREATED_AT_BEIJING_DAY_SQL` 或 `beijingDayOf`。依据：beijing-day.ts:1、:5。
- **R10 日志出口单一**：`src/`（`src/scripts/` 可豁免）除 `src/lib/logger.ts` 外禁止 `console.(log|error|warn|info|debug)`。依据：logger.ts:15。当前 17 处违规，其中 src/lib/user-identity.ts、src/platform/project-registry.ts、src/mcp/invest-agent-service-tools.ts、src/lib/sandbox-context.ts 在运行时路径上。
- **R11 两段式发现的输入必须经过 observer 包装**：`applyInteractiveExternalToolDiscovery` 的实参只能来自 `resolveExternalMastraToolsets` 的返回值。依据：tool-discovery.ts:252。
- **R12 暴露集合的 id 必须存在**：`MASTRA_EXPOSED_TOOL_IDS` 的每个元素必须等于 `ALL_SERVICE_TOOL_SPECS` 中某个 `spec.id`；`EXTERNAL_CORE_TOOLS` 的外部工具名无法用这条查，保持现状。依据：registry.ts:1、:15。（`INTERACTIVE_CORE_SERVICE_TOOLS ⊆ TOOL_SPECS` 已由 tests/tool-discovery.test.ts:34 覆盖。）
- **R13 纠错审批不进对话工具面**：`MASTRA_EXPOSED_TOOL_IDS` 与 `INTERACTIVE_CORE_SERVICE_TOOLS` 禁止包含 `state.candidate.approve`。依据：registry.ts:82。
- **R14 Drizzle schema 与运行时 DDL 一致**（由 db/index.ts、schema.ts 的多块注释引出的结构问题，不对应单块）：表结构有两份真身（schema.ts 的 Drizzle 定义与 db/index.ts 的手写 `CREATE TABLE`/`ensureColumn`），没有任何检查保证两者一致；`db:generate` 脚本存在但迁移是手写的。建议写成测试：对 `getTableConfig` 的每张表，比较 `PRAGMA table_info` 的列名集合。现有测试只对个别表查了 `table_info`。

### 可删除的代码

1. **src/admin/platform-ui/unified-app.ts:257-260 `trimmedCoreJs`**
   - 范围：函数及注释。
   - 证据：`grep -rn trimmedCoreJs src tests` 只有定义行。
   - 风险：无。它还硬编码 `portalPublicUrl: "http://localhost:3100"`。
2. **src/admin/platform-ui/unified-app.ts:321-325 `renderPartnerPlatformPage`，以及 src/admin/partner-platform-page.ts、src/admin/platform-page.ts 两个文件**
   - 范围：两个 4 行的 re-export 文件和委托函数；src/routes/platform.ts:8-9 改为直接 import `../admin/platform-ui/unified-app.js`，无参调用改 `renderLoginShell()`。
   - 证据：两个文件的符号在 src/tests/scripts 中只有 routes/platform.ts 引用；`authenticated` 选项从未被传入。
   - 风险：低，纯 import 路径调整。
3. **src/lib/method-change-backend.ts:160-214（Workspace 实现）与 315-323（选择器）**
   - 范围：`workspaceInitialized`、`MethodChangeYamlRecord`、`toYaml`、`fromYaml`；`selectBackend`、`__resetMethodChangeBackendWorkspaceInitCache`。
   - 证据：这些符号在文件内除定义与 reset 外零引用；`src/lib/data-backend.ts:13-19` 把 `BackendKind` 固定为 `"mastra"`、`ACTIVE_BACKEND` 常量、`isWorkspaceBackend()` 恒 false，文件头注释写明"WORKSPACE_BACKEND 环境变量不再影响运行时行为"。
   - 风险：低。`tests/method-change-backend.test.ts` 仍直接测 `sqliteMethodChangeBackend`，不要动它（mastra 后端在 126 行也用它）。
4. **src/lib/review-viewpoint-backend.ts:132-235 `sqliteReviewViewpointBackend` 与 236-293（Workspace 实现）**
   - 范围：`sqliteReviewViewpointBackend`、`workspaceInitialized`、`ReviewViewpointYamlRecord`、`compositeKey`、`fromYaml`、`__resetReviewViewpointBackendWorkspaceInitCache`、`selectBackend`。
   - 证据：这些符号在 src、tests、scripts 中零外部引用（对比 method-change 的 sqlite 后端有测试引用，这里没有）。
   - 风险：中低。删除前再跑一次 typecheck 确认没有被同名动态访问；这是本次唯一没有测试兜底的删除项。
5. **src/lib/sqlite-portfolio-backend.ts 整个文件**
   - 范围：整文件。
   - 证据：`grep -rn "sqlite-portfolio-backend\|SqlitePortfolioBackend" src tests scripts` 零结果；文件头给出的存在理由（"工作包 4 切换后可作回退"）已被 data-backend.ts:4 的"回滚后端已拆除"推翻。
   - 风险：低。
6. **src/handlers/review.ts:232-234 `reviewQuoteResult` 与 380-385 的 else 分支**
   - 范围：恒返回 `{ items: [], warnings: [...] }` 的函数，以及唯一调用它的分支。
   - 证据：函数体是常量返回；注释自己也写"恒为空"。
   - 风险：中。该分支还会写一条 `missing_quote` 的 source quality 记录，删除时要保留这条记录（直接 `collectSourceQuality(..., undefined, "service_market_data_retired")`），否则日报的数据源质量统计会变。

### 误判

以下块只是段落标签、函数/列/参数说明或空 catch 说明，两类都不是：

- src/admin/platform-ui/icons.ts:1、:4、:11
- src/admin/platform-ui/owner/view-audit.ts:182
- src/admin/platform-ui/owner/view-cost.ts:16、:107
- src/admin/platform-ui/owner/view-diagnostic.ts:70、:81、:94、:103、:112、:121、:133、:142、:154、:191
- src/admin/platform-ui/owner/view-rules.ts:1
- src/admin/platform-ui/partner/view-customers.ts:24
- src/admin/platform-ui/partner/view-overview.ts:6、:12、:21
- src/admin/platform-ui/partner/view-quality.ts:20
- src/admin/platform-ui/partner/view-runtime.ts:22
- src/admin/platform-ui/primitives.ts:5
- src/admin/platform-ui/shell.ts:5、:42
- src/admin/platform-ui/tokens.ts:5
- src/admin/platform-ui/unified-app.ts:224、:237、:266、:270、:292、:300
- src/channels/weixin-listener-worker.ts:45、:88
- src/channels/weixin-mobile.ts:502
- src/db/index.ts:1218、:1300、:1542、:2337、:2349、:2351、:2356、:2358、:2416、:2456
- src/db/schema.ts:575、:1214、:1475、:1490、:1521、:1551
- src/handlers/review.ts:844、:1100、:1126、:1136、:1300、:1311、:1384
- src/index.ts:77、:83、:92、:99、:107
- src/lib/config.ts:78
- src/lib/customer-output.ts:129、:131
- src/lib/logger.ts:12、:47
- src/lib/method-change-backend.ts:69、:73
- src/lib/sandbox-confirmation.ts:16
- src/lib/workspace-store.ts:22
- src/mastra/agent-factory.ts:22
- src/mastra/bindings.ts:32、:67
- src/mastra/external-mcp.ts:104、:119、:252、:271
- src/mastra/lenient-tool-input.ts:61、:65、:164、:203
- src/mastra/run-turn.ts:28、:126、:136、:508、:539、:546、:548、:565、:590、:689、:705、:708、:810、:875、:878
- src/mastra/tool-discovery.ts:283
- src/mastra/tool-result-offload.ts:174

### 需要用户裁决

1. **平台后台的视图 JS 是否迁出模板字符串？** 目前 `src/admin/platform-ui/**` 的客户端逻辑全是 TS 字符串里的 JS，TYPE 无法触达，多处注释（view-audit.ts:45、view-cost.ts:1、shell.ts:1、primitives.ts:1）都在替类型系统描述约定。推荐：迁成真实 .ts 模块打包注入；这是一次性投入，但之后这类注释都可以删。若不做，这些块保持现状。
2. **src/mastra/external-mcp.ts:190 的 `{ tools: {...} }` 旧形态还要不要兼容？** 我没有核实当前 @mastra/mcp 的 `listToolsets()` 是否还会返回旧形态。推荐：查当前依赖版本的实际返回类型；不再返回就删掉 legacy 分支和注释。
3. **src/mastra/tool-result-offload.ts 的 scope 校验允许任一侧 conversationId 为空时放行（70-71 行）。** 这与注释"跨会话不可读"不完全一致。推荐：明确规则——若空 conversationId 只出现在自动化等无会话场景，就在注释里写出来并补测试；否则改成严格相等。
4. **src/lib/review-viewpoint-backend.ts 的 sqlite 后端删除前是否需要补一个引用核查？** 它没有测试引用（method-change 的同名后端有）。推荐：按 typecheck 结果决定，通过即删。
5. **src/db 的双份表结构（schema.ts 与 db/index.ts）是否收敛到 drizzle-kit 迁移？** 注释里的"运行时 DDL 见 src/db/index.ts"（schema.ts:672）是这两份真身互相指路。推荐：至少先加 R14 的一致性测试；是否迁移到 `db:migrate` 属于生产数据操作，需单独裁决。
6. **平台后台 Partner 视图头注释引用的"设计方案 §5.2 / 待确认项①"是否仍是有效待办？** 对应文档只在 docs/archive/。推荐：若"全量拉取性能"仍要做，写进当前任务台账；否则删除引用。


## 第 3 份

## 注释审计 out-3（输入：chunk3.md，278 块）

说明

- 输入文件实际名是 `chunk3.md`（任务里写的 `chunk-3.md` 不存在）；块头格式是 `文件:止-起`，下表第一列原样照抄输入块头，便于逐块对账。
- 文件名缩写：tool-specs=`src/mastra/tools/tool-specs.ts`；types=`src/mastra/types.ts`；ws-registry=`src/mastra/workspace-registry.ts`；ext-mcp=`src/mcp/external-mcp-registrations.ts`；svc-srv=`src/mcp/invest-agent-service-tools.ts`；mcp-reg=`src/mcp/mcp-registry.ts`；stc=`src/mcp/service-tool-classification.ts`；core=`src/mcp/service-tools-core.ts`；proj-reg=`src/platform/project-registry.ts`；conn=`src/portal/connector.ts`；usage=`src/portal/usage-range.ts`；plat=`src/routes/platform.ts`；prt=`src/routes/portal.ts`；sbx=`src/routes/sandbox.ts`；asc=`src/runtime/agent-space-context.ts`；agent=`src/runtime/agent.ts`。
- 「强制」列里写「未确认」的，表示我只确认了附近代码、没有逐一核对对应测试文件里的断言。全程只读，未跑任何测试。
- 仓库现状：没有 ESLint；现有静态门禁只有 `scripts/check-agent-context.mjs`（文档链接/路径/npm script/工具清单）和 `scripts/mcp-registry-check.ts`（未纳入 `npm run verify`）。

### 逐块处置

| 文件:块头 | 处置 | 现在由什么强制 | 依据（一句） | 具体动作（一句） | 置信度 |
|---|---|---|---|---|---|
| tool-specs:1-109 | MOVE | 测试（tests/service-tool-specs.test.ts：子集、MCP 面=specs 减桥接对、写工具非 readOnly）+ check-agent-context 清单 | 前半是测试已强制的架构描述，后半是 2026-09-01 收敛裁决的变更叙述，且 T-451 在现行 docs 零命中 | 保留两行架构说明，T-451 段落迁入 docs/service-tools-mcp.md（当前无此内容） | 中 |
| tool-specs:802-12 | 误判 | — | 分组标题 | 去掉日期即可 | 高 |
| tool-specs:849-802 | 误判 | — | 分组标题 | 同上 | 高 |
| types:11-849 | KEEP | 类型（MastraToolPayload 可选字段） | 「只在自动化 run 侧落库」是跨模块事实，类型上读不出；`src/lib/trace-payload.ts` 存在 | 不动 | 中 |
| ws-registry:34-13 | LINT | 无（仅靠 import 列表里碰巧没有） | 「不调用 legacy ensureWorkspace」是边界约束，现在没有任何检查拦 | 加规则：`src/mastra/workspace-registry.ts` 禁止导入 `src/lib/workspace.ts` | 中 |
| ws-registry:57-37 | DEL-COMMENT | 类型（`migrationSource: "none"` 字面量类型） | 「importing user files remains a later migration phase」是路线图叙述，代码无对应物 | 删第二句，保留第一句或整段删 | 中 |
| ws-registry:88-61 | TEST（缺） | 代码（`if (createdManifest)` + `seedSystemSkills` 逐文件 `lstat` 不覆盖）；未找到等价测试 | 「模板只初始化新项目、绝不覆盖用户已有技能」是 AGENTS.md 红线级语义 | 加测试：已存在 skills/ 下同名文件时 bootstrap/seedSystemSkills 不改字节 | 中 |
| ws-registry:166-89 | KEEP | 测试（tests/mastra-scoped-workspace.test.ts「autoLoadSkills: false builds a Workspace with no skills auto-mount」） | 技能可见性只走注册表是产品裁决，代码只看到一个布尔参数 | 保留；是否连 legacy 默认值一起删见「需要用户裁决」d | 中 |
| ws-registry:174-172 | KEEP | 测试（同上文件，fileWrites 用例） | 「我的文件」权威面是资产库，属产品裁决 | 保留 | 中 |
| ws-registry:197-180 | KEEP | 运行时行为（Mastra 库） | 描述的是 Mastra 对空 skills 配置的处理，属于外部库行为 | 不动 | 高 |
| ws-registry:205-198 | 误判 | — | 导出函数的一句话用途说明，调用方（automation-runner、generic-automation-runner）确实用它取 staging 根 | 不动 | 高 |
| ws-registry:235-205 | KEEP | 代码字面量（`requireApproval:false`、destructive 工具 `enabled:false`） | 为什么关掉 tool-level approval（运行时没有交互面）读代码推不出；但引用的 `docs/mastra-workspace-exit-mapping.md §8.1` 不存在 | 删掉失效的文档引用，压缩成两句 | 中 |
| ext-mcp:1-242 | MOVE | 部分：测试（serviceOnly 隐藏）+ 运行时（FORBIDDEN 检查） | 设计要点混着已消失的 ACP/manifest 语境 | 迁入 docs/mcp-registry-and-agent-tooling-refactor-plan.md，删除 ACP、manifest 表述 | 中 |
| ext-mcp:20-16 | TEST（缺） | 无直接测试（`evaluateActivation`/`env-any-of` 在 tests 零命中）；scripts/mcp-registry-check.ts 只查「是否声明」 | 「未声明规则一律 false」「`=== "true"` 精确比较」是 fail-closed 语义 | 加单测：无规则→false；`"TRUE"`/`"1"`→false；任一 ref 为 "true"→true | 中 |
| ext-mcp:56-27 | DEL-COMMENT | 代码（`activateIf.refs` 字面量） | 复述下一行的 refs；legacy 别名是否仍需要见裁决 f | 删注释；别名另行裁决 | 中 |
| ext-mcp:64-56 | KEEP | 代码（`sessionKinds` 字面量） | qsse-qlib 不进常规定时任务是为避免占用回测并发，属容量与产品裁决 | 保留 | 高 |
| ext-mcp:82-67 | DEL-COMMENT | 代码（`activateIf` 字面量） | 「声明式激活 (T-243): dedicated 开关」纯复述 | 删 | 高 |
| ext-mcp:84-82 | TEST（已有） | 测试（tests/backtest-tools.test.ts:97「QSSE backtest tools are service-only」）+ `hideServiceOnlyTools` | 约束已被测试拦住 | 压成一句，去掉日期和 T 号 | 高 |
| ext-mcp:93-85 | DEL-COMMENT | 代码（函数体一行） | 变更叙述，且引用的 `mcp-session-manifest` 在 src 不存在 | 删 | 高 |
| svc-srv:26-99 | TEST（已有） | 测试（tests/service-tool-specs.test.ts:28「MCP face = shared specs minus the spreadsheet bridge pair」）+ check-agent-context | 排除集在 `src` 与 `scripts/check-agent-context.mjs:75` 各写了一份字面量 | 把 `MCP_EXCLUDED_TOOLS` 从 tool-specs 导出，两处共用 | 中 |
| svc-srv:39-28 | DEL-COMMENT | — | 墓碑注释，下面没有任何代码 | 连同 core:309 的分支一起删 | 高 |
| mcp-reg:1-40 | MOVE | 无 | 头注释描述的是 ACP 时代：`buildInvestAgentMcpServers` 在 src 不存在，「`mcp_capabilities.http=true` 才装配、缺失 fail closed」在 src 零实现 | 整段迁文档并删除三条失效要点；http 装配门见裁决 a | 高 |
| mcp-reg:27-18 | KEEP | 运行时（`validateRegistration`）+ 测试（tests/mcp-control-plane.test.ts）+ scripts/mcp-registry-check.ts | `<env:NAME>` 模板与 requiredEnvRefs 语义是声明格式契约，写给写注册项的人看 | 不动 | 中 |
| mcp-reg:67-39 | TEST（缺） | 同 ext-mcp:20（无直接测试） | fail-closed 与精确比较语义 | 与 ext-mcp:20 共用一条单测 | 中 |
| mcp-reg:97-73 | DEL-COMMENT | — | 悬空文档：讲的是另一个模块的 `evaluateActivation`，却挂在 `SERVICE_SCOPE_ENV_REFS` 上，且与 ext-mcp:20 重复 | 删 | 高 |
| mcp-reg:105-103 | KEEP | 运行时（`validateRegistration` + 两个 resolver 的 FORBIDDEN 过滤）+ 测试 | scope refs 与 passthrough refs 的区分、以及「external 永远拿不到」的原因，读列表推不出 | 保留 | 中 |
| mcp-reg:115-113 | 误判 | — | 列表分组标签 | 不动 | 高 |
| mcp-reg:123-115 | 误判 | — | 列表分组标签 | 不动 | 高 |
| mcp-reg:131-123 | 误判 | — | 列表分组标签 | 不动 | 高 |
| mcp-reg:141-131 | TEST | 运行时（注册校验 + `resolveExternalHttpServer` 再查）；但真实会话路径 `src/mastra/external-mcp.ts:42 listActivatedExternalMcps` 不经过注册表、不做 FORBIDDEN 检查；`mcp:check` 不在 `verify` 里 | 安全边界只在「走注册表的调用」上成立 | 加断言：`listActivatedExternalMcps()` 输出的 url/headers 不含 SERVICE_SCOPE_ENV_REFS 的值；把 `mcp:check` 加进 `verify` | 中 |
| mcp-reg:144-141 | DEL-COMMENT | — | 与 27-18 的类型文档重复 | 删 | 中 |
| mcp-reg:150-147 | KEEP | 代码 | 解释为什么需要第二个近似重复的正则 | 不动 | 中 |
| mcp-reg:208-150 | 误判 | — | 校验步骤标签，复述下方 if | 精简 | 高 |
| mcp-reg:222-207 | 误判 | — | 同上 | 精简 | 高 |
| mcp-reg:227-222 | 误判 | — | 同上 | 精简 | 高 |
| mcp-reg:230-227 | 误判 | — | 同上 | 精简 | 高 |
| mcp-reg:238-230 | 误判 | — | 同上 | 精简 | 高 |
| mcp-reg:251-238 | 误判 | — | 同上（原文「呻」是错字） | 精简并修错字 | 高 |
| mcp-reg:284-251 | 误判 | — | 步骤标签；约束本身见 141-131 | 精简 | 高 |
| mcp-reg:307-284 | DEL-COMMENT | 无 | 「command/dist 路径在 resolve 时解析」：唯一的解析器 `resolveRuntimePlaceholders` 零调用方 | 删注释；内建注册项的去留见裁决 c | 中 |
| mcp-reg:323-313 | DEL-COMMENT | 无 | 同上，占位符实际从未被替换 | 删 | 中 |
| mcp-reg:325-323 | DEL-COMMENT | 无 | 同上 | 删 | 中 |
| mcp-reg:400-325 | DEL-COMMENT | — | 「延迟导入避免循环依赖」下面没有 import；`mcp-registry.ts:22` 已是静态导入 | 随函数一起删 | 高 |
| mcp-reg:403-399 | DEL-CODE | 无 | `registerExternalMcpServers`（391-408）在 src 无生产调用方：`listActivatedExternalMcps` 直接用 env 判定 | 删除函数，见「可删除的代码」2 | 高 |
| mcp-reg:419-403 | DEL-CODE | 无 | `resolveRuntimePlaceholders`（419-444）全仓零调用 | 删除，见「可删除的代码」3 | 高 |
| mcp-reg:446-425 | DEL-CODE | 无 | stdio readiness/resolve 整节（446-532）零外部调用方，且两个外部注册项都是 http | 删除，见「可删除的代码」4 | 高 |
| mcp-reg:486-449 | DEL-CODE | 无 | 位于待删函数 `checkExternalStdioReadiness` 内 | 随函数删 | 高 |
| mcp-reg:492-486 | DEL-CODE | 无 | 同上 | 随函数删 | 高 |
| stc:1-492 | KEEP | 测试（tests/service-tool-grant.test.ts「classification table covers all registered tools」、tests/mastra-tools.test.ts:71） | 三类分类的业务语义（尤其 final-action）定义，读表推不出 | 不动 | 高 |
| stc:51-14 | TEST（已有） | 测试（tests/service-tool-grant.test.ts:76、tests/watch-rules-mutation-tools.test.ts） | 定时授权不含 watch_rules.update 已被断言 | 压缩 | 高 |
| stc:55-52 | 误判 | — | 分组标签 | 不动 | 高 |
| stc:59-55 | KEEP | 代码（值为 "read"）+ tests/spreadsheet-transform.test.ts | 把一个会写文件的工具归为 read 是有意的例外，理由读不出 | 保留 | 中 |
| stc:62-60 | TEST（已有） | 测试（tests/service-tool-grant.test.ts:104） | 已断言 scheduled grant 不含工作副本读取 | 压缩 | 高 |
| stc:83-67 | TEST（已有） | 测试（grant 表覆盖） | 已断言 | 压缩 | 中 |
| stc:87-85 | 误判 | — | 分组标签（写「10」但下面只有 4 项） | 修数字或删 | 中 |
| stc:92-87 | TEST（已有） | 测试（tests/agent-space-state-candidates.test.ts「scheduled grants never include candidate tools」「proposing without conversation/task context is refused」） | 已断言 | 压缩 | 高 |
| stc:97-94 | TEST（已有） | 测试（tests/mcp-skill-tools.test.ts「skill tools are classified」） | 已断言分类 | 压缩 | 中 |
| stc:100-98 | TEST（已有） | 同上 | 同上 | 压缩 | 中 |
| stc:108-102 | TEST（已有） | 测试（grant 表覆盖） | 分类已被表覆盖测试锁住 | 压缩 | 中 |
| stc:116-110 | TEST（已有） | 测试（grant 表覆盖） | 同上 | 压缩 | 中 |
| stc:124-119 | TEST（已有） | 测试（tests/backtest-tools.test.ts:80、736） | 回测写工具不进 scheduled grant 已断言 | 压缩 | 高 |
| stc:136-128 | TEST（已有） | 测试（grant 表覆盖；tests/review-method.test.ts） | 同上 | 压缩 | 中 |
| stc:188-138 | TEST（已有） | 测试（grant 测试的只读兜底用例） | 函数文档复述实现 | 压成一句 | 中 |
| stc:196-192 | 误判 | — | 复述上一行条件 | 删 | 高 |
| stc:202-196 | TEST（已有） | 测试（grant 测试） | 前缀级 fail-closed 已断言 | 压缩 | 中 |
| core:157-207 | TEST（已有） | 测试（tests/backtest-tools.test.ts:352、548） | 「不采信模型自报 provenance」已断言 | 压缩 | 高 |
| core:231-158 | KEEP | 代码 | 解释为什么把错误码拼进 message（模型与日志可见，`error.code` 不可见） | 不动 | 中 |
| core:276-231 | DEL-COMMENT | 代码（调用参数） | 复述下一行调用里显式传入的 userId/instanceId | 删 | 中 |
| core:309-276 | DEL-CODE | 无调用方 | 工具 id 已不在 tool-specs，MCP server 只按 specs 注册，tests/mastra-tools.test.ts:106 断言它不被注册 | 删 case，见「可删除的代码」1 | 高 |
| core:587-311 | DEL-COMMENT | 测试（tests/watch-rules-mutation-tools.test.ts「watch_rules.update … through bound confirmation」） | 变更叙述，行为由测试名和代码本身说明 | 删 | 中 |
| core:607-588 | KEEP | 测试（同上，批量删除用例） | 「一次草案覆盖整批」的原因是逐条确认会撞轮次上限，读代码推不出 | 保留，去日期 | 中 |
| core:630-608 | TEST（已有） | 测试（tests/agent-space-state-candidates.test.ts） | owner 强制派生已断言 | 压缩 | 高 |
| core:714-631 | TEST | 测试（tests/mcp-skill-tools.test.ts，未确认有「无会话拒绝」用例） | 「只允许交互会话」是运行时语义 | 确认/补一条无 conversation 上下文时拒绝的用例 | 中 |
| core:772-716 | TEST | 未确认 | 「frameworks 不计入 strategies」是产品裁决 | 加断言：framework 类方法不进 strategies 计数 | 中 |
| core:888-773 | 误判 | — | 分组标题 | 去日期 | 高 |
| core:899-888 | 误判 | — | 分组标题 | 去日期 | 高 |
| core:1295-899 | KEEP | 测试（tests/mcp-skill-tools.test.ts、tests/agent-space-portal-actions.test.ts） | 解释为什么每次操作新建 ctx（幂等键唯一），读 `Date.now()+random` 推不出后果 | 保留 | 中 |
| core:1305-1296 | TEST（已有） | 测试（tests/mcp-skill-tools.test.ts「system-domain skills are rejected with structured errors」） | 结构化拒绝已断言 | 压缩 | 高 |
| core:1327-1307 | TEST（已有） | 测试（同上「skill tools reject cross-scope skills」） | 跨 scope 拒绝已断言 | 压缩 | 高 |
| core:1368-1328 | DEL-COMMENT | 代码（`latestDraftSkillVersionId(...) ?? current_private_version_id`） | 复述表达式 | 删 | 中 |
| core:1422-1369 | TEST（已有） | 测试（tests/mcp-skill-tools.test.ts「set_enabled false requires confirmation; true does not」） | 已断言 | 压缩 | 高 |
| core:1436-1422 | TEST（已有） | 同上 | 同上 | 压缩 | 高 |
| core:1455-1436 | TEST（已有） | 测试（同上「skill.uninstall requires confirmation…」） | 确认流已断言；`taskBindingCount>0` 拒绝未确认 | 压缩，保留 taskBindingCount 那句 | 中 |
| core:1582-1457 | KEEP | 分类（assets.conversation.save 为 other-write，不进 scheduled grant）+ scope guard | 解释服务端为何硬编码 `confirmedByUser:true`：权限即确认，信任边界在授权层 | 保留 | 中 |
| core:1591-1583 | KEEP | 测试（tests/mcp-skill-tools.test.ts 结构化拒绝） | 「执行代理把裸异常误判为工具不可用」是观察到的模型行为 | 与 1305、2856、2905 合并成一处统一说明 | 中 |
| core:1634-1593 | KEEP | 同 1582 | 同 1582 | 保留 | 中 |
| core:1811-1635 | KEEP | 未找到 organize 行为测试（`conversation.organize` 在 tests 零命中） | 会话元数据住在 Portal 镜像库、经反向通道写入，是跨进程架构事实 | 保留；补行为测试 | 中 |
| core:1831-1816 | TEST（缺） | 无（未找到） | 「无有效 confirmationId 无法执行」是安全语义 | 加用例：模型自带 `confirm=true`、无 confirmationId 时 conversation.delete 被拒 | 中 |
| core:1849-1832 | TEST（缺） | 无 | 「全部失败时不消费确认」是可测语义 | 加用例 | 中 |
| core:1890-1849 | TEST（已有） | 测试（tests/confirmation-reuse-recovery.test.ts） | actionHint 复用路径已覆盖 | 压缩 | 中 |
| core:1930-1892 | KEEP | 无 | 跨模块职责说明（合并逻辑在 services/onboarding.ts） | 不动 | 中 |
| core:2090-1931 | 误判 | — | 函数文档 | 不动 | 高 |
| core:2662-2091 | TEST（已有） | 测试（tests/reviews-save-workspace-mirror.test.ts、tests/periodic-review-controlled-save.test.ts） | 「宽松模式但传入即校验」已由 validateReviewHtmlReport 的测试覆盖 | 压缩 | 中 |
| core:2673-2665 | 误判 | — | 复述下方 if | 删 | 高 |
| core:2706-2673 | TEST | 未确认 | 「重跑不产生重复/残留行」是不变量 | 加用例：同资源二次保存后旧记录清空 | 中 |
| core:2822-2709 | TEST（已有） | 测试（tests/conversation-artifacts.test.ts、tests/portal-turn-receipts.test.ts） | existingFileRequest 放行通道已覆盖 | 压缩 | 中 |
| core:2856-2823 | KEEP | 无 | 模型行为观察（裸异常导致放弃交付）读代码推不出 | 与 1591 合并 | 中 |
| core:2905-2857 | KEEP | 无 | 同上 | 与 1591 合并 | 中 |
| core:2971-2906 | KEEP | 无 | 微信端话术与 Portal 侧栏折叠行为是产品/外部事实 | 不动 | 高 |
| core:2988-2974 | DEL-COMMENT | — | 复述空 catch 的效果 | 删 | 高 |
| core:3030-2988 | TYPE | 无（`ServiceToolContext.taskType?: string`，core:144） | 注释说 `scheduled-automation` 是 legacy marker，但它仍由 `src/services/automation-runner.ts:118` 与 `conversation-log.ts:1189` 当前代码产生 | 把 taskType 收成联合类型并写明两个合法值；是否统一见裁决 k | 中 |
| core:3057-3031 | KEEP | 分类 + 测试 | 「对话内表格只是聊天交付物」是用户文件库治理契约 | 保留，去 G22 代号 | 中 |
| core:3082-3060 | KEEP | 无 | 渠道话术分叉的产品原因 | 不动 | 中 |
| core:3128-3083 | TEST（已有） | 测试（tests/user-assets-mcp.test.ts 涉及 isReportRelativePath，未逐条核对） | reports/ 归组是行为 | 压缩 | 中 |
| core:3232-3129 | TEST（已有） | 测试（tests/portfolio-draft-completeness.test.ts 等） | 缺省绑定当前版本的行为已覆盖 | 压缩，保留「乐观并发语义不变」 | 中 |
| core:3381-3236 | DEL-COMMENT | — | E8 变更叙述 | 删 | 高 |
| core:3392-3382 | DEL-CODE | 无 | `const artifact = undefined` 传给 `portfolioChangeResult` 的可选参数；另一个调用（3370）根本不传 | 删常量与参数，见「可删除的代码」6 | 高 |
| core:3433-3392 | KEEP | 无 | 解释回读明细和「null 即未录入」话术的由来 | 保留，去日期 | 中 |
| core:3471-3434 | TEST（已有） | 测试（tests/confirmation-portfolio-payload-regression.test.ts、tests/mastra-service-owned-read-adapter.test.ts） | 别名归一与未知键打回已覆盖 | 压缩 | 中 |
| core:3563-3473 | 误判 | — | 分组标题 | 去掉 T 号 | 高 |
| core:3611-3563 | KEEP | 代码（`.catch(() => null)`） | 引擎不可达时有意放行草案，是有意的 fail-open | 不动 | 中 |
| core:3622-3611 | 误判 | — | 函数文档 | 不动 | 高 |
| core:3656-3622 | TEST（已有） | 测试（tests/backtest-tools.test.ts:167） | 已断言 | 压缩 | 高 |
| core:3688-3658 | TEST（已有） | 测试（tests/backtest-tools.test.ts:115、167） | 服务端登记草案已断言 | 压缩 | 高 |
| core:3737-3692 | TEST（已有） | 测试（tests/backtest-tools.test.ts:203） | next 指路已断言 | 压缩 | 中 |
| core:3753-3737 | TEST | 未确认（tests/backtest-tools.test.ts:259 可能覆盖） | `"null"/"undefined"` 字符串归一 | 确认或补用例 | 中 |
| core:3822-3753 | TEST（已有） | 测试（tests/backtest-tools.test.ts:220） | 带冻结确认的启动不被拒已断言 | 压缩 | 高 |
| core:3851-3827 | 误判 | — | 复述 `?? protocolFrozenBy(...)` | 删 | 高 |
| core:3859-3851 | TEST（已有） | 测试（tests/backtest-tools.test.ts:203） | id 防呆已断言 | 压缩 | 高 |
| core:3875-3860 | 误判 | — | 复述下方流程 | 压成一行 | 高 |
| core:3883-3875 | TEST（已有） | 测试（tests/backtest-tools.test.ts:479） | 已断言 | 压缩 | 高 |
| core:3908-3886 | TEST（已有） | 测试（tests/backtest-tools.test.ts:599） | 近似许可复用已断言 | 压缩 | 高 |
| core:3925-3909 | TEST（已有） | 测试（tests/backtest-tools.test.ts:368） | 已断言 | 压缩 | 高 |
| core:3987-3925 | 误判 | — | 复述下方 if 条件 | 删 | 高 |
| core:4025-3987 | 误判 | — | 复述 | 删 | 高 |
| core:4036-4025 | TEST | 未确认 | 重复发布幂等 | 加用例：二次 publish 返回同一 artifactId 且 duplicated=true | 中 |
| core:4047-4036 | KEEP | 代码 | 固定幂等键会命中软删记录，是不显然的陷阱 | 保留 | 中 |
| core:4051-4048 | 误判 | — | 复述 | 删 | 高 |
| core:4084-4051 | 误判 | — | 复述 if | 删 | 高 |
| core:4088-4084 | TEST | 未确认 | 未带确认但用户已确认时按草案保存 | 确认或补用例 | 中 |
| core:4099-4090 | TEST | 未确认 | 未带确认即登记草案 | 确认或补用例 | 中 |
| core:4155-4101 | 误判 | — | Set 成员说明 | 去掉 T 号 | 高 |
| core:4175-4155 | 误判 | — | 同上 | 同上 | 高 |
| core:4182-4176 | 误判 | — | 分组标题 | 同上 | 高 |
| core:4298-4182 | TEST（已有） | 测试（tests/review-method.test.ts「结果的周期键以被复盘的日期为准…」） | 已断言 | 压缩 | 高 |
| core:4304-4298 | 误判 | — | 复述 catch 的意图 | 不动 | 中 |
| core:4364-4304 | TEST（已有） | 测试（tests/confirmation-reuse-recovery.test.ts） | 三段摩擦修复史 + 一条不变量（可执行草案的定位先于 payload 校验） | 只留不变量，历史迁任务台账 | 中 |
| core:4385-4379 | TEST（已有） | 测试（tests/confirmation-contract-entry.test.ts） | 登记端契约校验已断言 | 压缩 | 高 |
| core:4415-4388 | TEST（已有） | 测试（tests/confirmation-reuse-recovery.test.ts，未逐条核对） | 新草案注册 + warning 指路 | 压缩 | 中 |
| core:4465-4416 | TEST（缺） | 无（`recordConfirmationRejection` 在 tests 零命中） | 「拒绝进结构化账本、按原因码计数」是运行时语义 | 加用例：登记端契约错误后账本多一条且 reasonCode 正确 | 中 |
| core:4487-4466 | TEST（已有） | 测试（tests/confirmation-reuse-recovery.test.ts，未逐条核对） | 注册晚于确认时的 warning | 压缩 | 中 |
| core:4575-4489 | DEL-COMMENT | — | 写「三个契约操作」，实际函数里有 7 个 `if (operation === …)` 分支，数字已过期 | 删，或改为不带数字的一句 | 高 |
| core:4595-4576 | KEEP | 代码 | 「已存在条目不拒整批，只在全部已存在时打回」是有意的语义 | 保留 | 中 |
| core:4642-4596 | 误判 | — | 复述 `.catch(() => null)` | 删 | 中 |
| core:4651-4643 | 误判 | — | 复述 | 删 | 高 |
| core:4744-4651 | KEEP | 测试（确认复用相关） | 语义形态比对的设计理由（严格 JSON 相等造成死循环）读代码推不出 | 保留 | 高 |
| core:4766-4748 | TEST（已有） | 测试（tests/backtest-tools.test.ts:453「null … stays no-limit」） | 已断言 | 压缩 | 高 |
| core:4800-4768 | TEST（已有） | 测试（tests/watch-rules-mutation-tools.test.ts「order/format-insensitively」） | 已断言 | 压缩 | 高 |
| core:4831-4801 | TEST（已有） | 测试（tests/watch-rules-mutation-tools.test.ts「confirmationId-only execution」） | 已断言 | 压缩 | 高 |
| core:4852-4833 | TEST（缺） | 无（同 4465） | 执行端拒绝账本 | 与 4465 一并补用例 | 中 |
| core:4984-4852 | TEST（已有） | 测试（tests/reviews-save-workspace-mirror.test.ts） | 「镜像但不覆盖」已覆盖 | 压缩，去 T-325 | 中 |
| proj-reg:321-4987 | KEEP | 代码（NOT EXISTS 子查询） | 解释为什么 session 行要等消息清完才删（历史外部会话 ID 可能跨 scope 共享），数据层陷阱 | 不动 | 中 |
| conn:216-322 | 误判 | — | 类型成员分组注释；但它称「read-only」而列表里含 `review.preset.adopt`（写） | 改掉 read-only 字样 | 中 |
| conn:225-217 | 误判 | — | 分组注释 | 不动 | 高 |
| conn:380-225 | TEST（缺） | 无（`progressForwarders` 在 tests 零命中） | 进度转发 best-effort 是运行时语义 | 加用例：socket 为 null 或 send 抛错时聊天轮不受影响 | 中 |
| conn:384-383 | KEEP | 代码（按 assistantId 的 Map） | 解释为什么不能全局单例 | 保留 | 中 |
| conn:401-385 | 误判 | — | 复述空 catch | 删 | 高 |
| conn:513-401 | TYPE | 无（`payload: any`） | 「逐字段白名单、越界值回退默认」靠手写 switch，类型上 payload 可以是任意形状 | 改为按 ruleType 区分的联合类型入参 | 中 |
| conn:650-513 | 误判 | — | 分组标题 | 不动 | 高 |
| conn:690-650 | 误判 | — | 函数文档 | 不动 | 高 |
| conn:742-690 | 误判 | — | 复述 | 删 | 高 |
| conn:792-742 | KEEP | 代码（conn:800-803 的 INVALID_REQUEST 分支） | comment 三态语义（缺省/清除/覆盖）是 API 契约 | 保留 | 中 |
| conn:833-793 | TEST（缺） | 无 | 「回放不含 prompt/reply 正文」是防泄漏语义 | 加用例：响应对象不含 promptText/replyText* 键 | 中 |
| conn:903-833 | KEEP | 代码（`timeTiered.peak`） | 展示口径是产品裁决 | 保留 | 中 |
| conn:978-903 | DEL-COMMENT | 无 | 称「保留旧版巡检页推断」，但唯一发送方 `apps/portal/src/app/api/patrol/rules/[id]/route.ts:16-34` 从不转发 ruleType，推断分支就是现役主路径 | 改注释；修法见裁决 e | 高 |
| conn:1288-979 | KEEP | 无 | 解释保存后为何要回写绑定（否则卡片永远未保存态） | 保留 | 中 |
| conn:1368-1289 | KEEP | 代码（`getReportAssetMappingForRead(automationScope(scope), …)`） | 「越权与不存在不可区分」是有意的安全语义 | 保留 | 中 |
| conn:1409-1369 | KEEP | 无 | open/success 事件归 Portal 客户端，跨仓库边界，本文件读不出 | 保留，改成现在时 | 中 |
| conn:1420-1413 | KEEP | 代码（仅 xlsx 才反查） | 说明只对 xlsx 做一次索引查询的原因 | 保留 | 中 |
| conn:1455-1421 | TEST | 测试（tests/conversation-artifacts.test.ts 涉及 artifact.library，未核对「多余字段被拒」） | 白名单拒绝是运行时语义 | 确认/补用例：带 `path` 字段的请求返回 INVALID_REQUEST | 中 |
| conn:1517-1458 | TEST（缺） | 无 | 「先校验归属再接受事件」是防伪造语义 | 加用例：不存在的 artifactId 发事件被拒 | 中 |
| conn:1540-1519 | TEST（已有） | scripts/portal-attachment-smoke.mjs（boundary）+ 代码 | scope 绑定读取已有 smoke | 不动 | 中 |
| conn:1553-1543 | 误判 | — | 复述 `status !== "active"` 分支 | 删 | 高 |
| conn:1584-1554 | 误判 | — | 分组标题 | 不动 | 高 |
| conn:1593-1584 | KEEP | 代码 | 返回形状的来源（StrategyCard）读不出 | 保留，去日期 | 低 |
| conn:1614-1594 | KEEP | 代码 | 「不存在是正常回落，用 exists:false」是 API 契约 | 保留 | 低 |
| conn:1670-1614 | KEEP | 服务层 createStrategy | 「创建即采用」是产品裁决 | 保留，去日期 | 低 |
| conn:1689-1671 | KEEP | 服务层 editStrategy | 同上 | 保留，去日期 | 低 |
| conn:1825-1690 | 误判 | — | 分组标题 | 不动 | 高 |
| conn:1838-1825 | DEL-COMMENT | 无 | Portal 与 runtime 同仓同脚本发布，不存在「older Portal clients」；`openCount` 在 apps/portal/src 只出现在类型里 | 删注释；`openCount` 字段可一并评估删除 | 中 |
| conn:1909-1838 | 误判 | — | 分组标题 | 不动 | 高 |
| conn:1937-1909 | 误判 | — | 分组标题 | 不动 | 高 |
| conn:1941-1937 | 误判 | — | 复述 try/catch | 删 | 高 |
| conn:1974-1941 | 误判 | — | 分组标题 | 不动 | 高 |
| conn:1982-1974 | KEEP | 代码 | 数据来源（result_json 缓存 + QSSE 不可变目录）与 Portal 回落约定是跨系统事实 | 保留 | 高 |
| conn:1999-1985 | 误判 | — | 复述 | 删 | 高 |
| conn:2007-1999 | 误判 | — | 复述 catch | 删 | 高 |
| conn:2015-2007 | 误判 | — | 分组标题 | 不动 | 高 |
| conn:2137-2015 | 误判 | — | 复述空 catch | 删 | 高 |
| conn:2169-2137 | 误判 | — | 复述 | 删 | 高 |
| conn:2208-2169 | KEEP | 代码（if 顺序） | 响应必须先于 REGISTER/HEARTBEAT 处理的顺序约束 | 保留 | 中 |
| conn:2309-2208 | KEEP | 外部库行为 | 握手失败的 socket close 可能抛错 | 不动 | 高 |
| conn:2369-2309 | KEEP | 代码（空回调的 setInterval） | 空定时器的作用（保活 standalone 进程）完全读不出，`portal:connector` 脚本仍在用 | 不动 | 高 |
| usage:12-2370 | KEEP | 代码 | 裸日期按北京日历日换算 UTC 的口径是数据契约 | 不动 | 高 |
| plat:244-14 | KEEP | 无 | 解释为什么必须 SQL 级过滤（客户端只能筛当前页） | 保留 | 中 |
| plat:252-244 | TEST | 无（枚举字面量手抄） | 异常枚举需与 push-queue 一致 | 加用例或改为共享常量 | 中 |
| plat:258-252 | TEST | 无 | 成功态口径 | 加用例 | 中 |
| plat:262-258 | KEEP | 代码 | 规则告警页与总览的职责划分是产品范围 | 保留 | 中 |
| plat:447-263 | 误判 | — | 函数说明 | 不动 | 高 |
| plat:524-447 | KEEP | 代码（`beijingDayOf`） | scheduledFor 两种历史格式是数据陷阱 | 不动 | 高 |
| plat:559-524 | KEEP | 无 | 时间邻近关联是否还有数据需要，代码判不了 | 见裁决 g | 中 |
| plat:578-561 | 误判 | — | 复述 | 删 | 高 |
| plat:606-578 | TYPE | 部分类型（内联字符串联合） | 字段取值含义写在对象字面量旁，且 conn 同类写法出现 `trace ? "none" : "none"` 这种无意义表达式（conn:582） | 抽成命名类型并把含义写在类型上 | 低 |
| plat:640-608 | KEEP | 无 | 同 559 | 见裁决 g | 中 |
| plat:911-642 | TEST（缺） | 无（tests 零命中） | 「不披露项目根路径」是信息边界 | 加用例：/platform 响应 JSON 不含项目根路径 | 中 |
| plat:1075-911 | TEST | 未确认 | context_expired 与 session_expired 处置不同 | 确认 weixinErrorCode 分类用例 | 中 |
| plat:1088-1077 | KEEP | 代码 | 解释 30s 共享 TTL 的原因（两个轮询页重复聚合） | 保留 | 中 |
| plat:1142-1091 | MOVE | 代码 | 括号里是「旧实现每客户取 300+300+100 行」的变更叙述 | 只留第一句的理由，历史迁文档 | 中 |
| plat:1701-1146 | TEST（缺） | 无（`authEnabled` 在 tests 零命中；默认 true） | 「关闭时绝不渲染持久化账号页」无测试 | 补用例；该回滚开关是否保留见裁决 h | 中 |
| plat:1848-1703 | TEST | scripts/platform-partner-auth-smoke.mjs（boundary，未核对脱敏断言） | Partner 脱敏边界 | 确认 smoke 断言响应里无明文 instanceId | 中 |
| plat:1887-1849 | 误判 | — | 路由说明 | 去掉 WP3 代号 | 高 |
| plat:1911-1887 | DEL-COMMENT | — | 变更叙述（「此前该表零读取」） | 删 | 高 |
| plat:1918-1912 | TEST（缺） | 无：`listActivatedExternalMcps`（src/mastra/external-mcp.ts:42）只看 env，不读 McpRegistry 与 DB 覆盖，启停对真实会话不生效 | 注释描述的「DB 覆盖是运行时层」没有落到执行路径 | 见裁决 b | 高 |
| prt:12-1922 | 误判 | — | 能力列表里的说明 | 不动 | 高 |
| sbx:943-12 | DEL-COMMENT | 代码（`dailyPlanBackend.listInRange`） | WP 代号 + 复述 | 删 | 高 |
| sbx:952-943 | DEL-COMMENT | 代码（`maxAgeDays: 7`） | 复述参数 | 删 | 中 |
| sbx:977-953 | DEL-COMMENT | 代码（`methodChangeRows.length`） | 复述 | 删 | 高 |
| sbx:1048-977 | KEEP | 无 | 跨模块职责说明 | 不动 | 中 |
| sbx:1058-1049 | DEL-COMMENT | — | E8 变更叙述 | 删 | 高 |
| sbx:1278-1058 | DEL-COMMENT | 代码（handler 读 `readMastraTradingStrategies`） | 标题写的 `workspace/config/trading_strategies.yaml` 与实现不符 | 改成不带路径的标题 | 中 |
| asc:54-1278 | TEST（已有） | 测试（tests/agent-space-assembly-lock.test.ts） | 生产锁定已断言 | 压缩 | 高 |
| asc:129-56 | KEEP | 无 | 生产没有注册钩子，所以冷启动自愈，环境事实 | 保留，去日期 | 中 |
| asc:136-131 | KEEP | 无 | 111 的技能是历史 seed 脚本装的，环境事实 | 保留，去日期 | 中 |
| asc:167-138 | KEEP | 代码（空 catch） | 「失败不阻断且不重试」是有意的取舍 | 不动 | 中 |
| asc:204-167 | TYPE | 无（`promptText?: string`） | 两个生产调用方（agent.ts:564、scheduled-tasks.ts:411）都传 promptText，「legacy callers」只剩测试 | 把 promptText 设为必填 | 中 |
| asc:258-204 | TEST（已有） | 测试（tests/agent-space-domain.test.ts 的 R6 用例） | 阻断模型调用已断言 | 压缩 | 中 |
| asc:301-262 | KEEP | 代码 | 非主策略不常驻是产品裁决 | 保留 | 中 |
| asc:330-302 | TEST | 测试（tests/agent-space-domain.test.ts 的 degraded 用例，未逐条核对） | 任务轮 fail-closed、会话轮降级 | 确认两条路径各有用例 | 中 |
| asc:355-334 | 误判 | — | 复述 | 删 | 高 |
| asc:362-355 | 误判 | — | 分组标签 | 去掉 W5 代号 | 高 |
| asc:377-362 | 误判 | — | 分组标签 | 去掉 R5 代号 | 高 |
| asc:385-378 | TYPE | 无（`toolAllowlist: string[] \| null`） | 「空数组=零授权、null=无清单」靠约定 | 改成判别联合 `{kind:"allowlist",tools:[]} \| {kind:"service-grant"}` | 中 |
| agent:110-386 | KEEP | 部分：`validatePortalRuntimeTimeouts` 有测试；回退分支无测试 | 是否还有生产环境配置相等超时，代码判不了 | 见裁决 i | 中 |
| agent:150-114 | TYPE | 无（两个文件各自 `const 30`） | 「必须同步调整」是手工人肉约束 | 从 generic-automation-runner 导出一个常量共用 | 中 |
| agent:153-151 | KEEP | 测试（tests/automation-empty-response-repair.test.ts、tests/mastra-facade.test.ts 涉及 forceFinal） | 3 这个值来自生产实证数据 | 保留 | 中 |
| agent:157-155 | KEEP | 测试（同上，未核对 heavy 路径） | 32 的由来 | 保留，去日期 | 中 |
| agent:160-158 | 误判 | — | 常量说明 | 不动 | 高 |
| agent:162-160 | TEST | 测试（tests/agent-execution-budget.test.ts 断言 maxSteps=30/50，未见断言 840+300+30 ≤ 租约） | 算术关系是硬约束，历史是叙述 | 加一条算术断言；480→570→840 的历史迁文档 | 中 |
| agent:171-168 | KEEP | 测试（tests/agent-execution-budget.test.ts 的 unlimited 用例） | 「不进任何生产 .env」是运维约定 | 保留 | 中 |
| agent:252-173 | TEST | 未确认 | 生产禁用模型必须回落自动链 | 确认/补用例 | 中 |
| agent:265-252 | KEEP | 代码 | 解释为什么把声明提到 try 外（catch 里取不到） | 保留 | 中 |
| agent:267-265 | KEEP | 代码 | 同上 | 保留 | 中 |
| agent:269-267 | TEST（已有） | 测试（tests/model-feedback-attribution.test.ts） | 坏证据去重已断言 | 压缩 | 高 |
| agent:298-271 | TEST | 未确认 | T-396 修复后「automation 只认 runner hint」 | 加用例；修复史迁文档 | 中 |
| agent:316-307 | KEEP | 代码 | 称 max 已裁撤，但 `src/services/thinking-depth-router.ts:122` 仍产出 "max"，降档逻辑仍在用 | 改写为「router 仍可能给出 max，统一降档」 | 低 |
| agent:326-316 | KEEP | 代码 | 微信不是 onboarding 渠道是产品裁决 | 保留 | 中 |
| agent:337-327 | 误判 | — | 复述空 catch | 删 | 高 |
| agent:348-337 | 误判 | — | 复述 | 删 | 高 |
| agent:375-350 | KEEP | 代码（role: "user"） | 用户可控文本不得升为 system 指令，是安全理由 | 保留 | 高 |
| agent:379-376 | TEST（已有） | 测试（tests/backtest-tools.test.ts:352） | provenance 注入已断言 | 压缩 | 高 |
| agent:384-380 | 误判 | — | 复述 | 删 | 高 |
| agent:396-385 | KEEP | 代码（env 开关） | 回退开关与两段式策略是运维知识，指向现存文档 | 保留 | 中 |
| agent:405-401 | KEEP | 代码（env 开关） | 同上 | 保留 | 中 |
| agent:414-409 | DEL-COMMENT | 测试（tests/agent-space-assembly-lock.test.ts） | 「legacy scope 保持 skills 挂载」在生产不成立：生产被锁定为全量装配 | 删掉 legacy 那句；见裁决 d | 中 |
| agent:418-416 | 误判 | — | 复述函数语义 | 删 | 高 |
| agent:424-419 | TEST（已有） | 测试（tests/mastra-scoped-workspace.test.ts） | 装配模式关闭路径写入已断言 | 压缩 | 中 |
| agent:436-425 | KEEP | 代码 | 分片读取工具与观察者的绑定关系读不出 | 保留 | 中 |
| agent:451-438 | 误判 | — | 复述 | 压成一行 | 高 |
| agent:476-453 | 误判 | — | 复述 catch | 删 | 高 |
| agent:482-477 | KEEP | 代码（语句顺序） | 「壳必须在 observer 之后重组」是顺序约束，挪动就坏 | 保留 | 中 |
| agent:489-484 | TEST（已有） | 测试（tests/agent-execution-budget.test.ts） | 预算提示被钳制已断言 | 压缩 | 高 |
| agent:500-491 | KEEP | 测试（同上，未核对 heavy） | 32 的由来 | 压缩，去日期 | 中 |
| agent:517-503 | KEEP | 无 | 900s 的由来与 relay 预算余量 | 压缩，去日期 | 中 |
| agent:542-519 | TEST（已有） | 测试（tests/automation-empty-response-repair.test.ts） | 强制收尾已断言 | 压缩 | 高 |
| agent:549-545 | DEL-COMMENT | 测试（生产锁定） | 「默认关闭，按 scope 显式启用」与生产锁定矛盾 | 删；else 分支去留见裁决 d | 中 |
| agent:554-551 | 误判 | — | 复述三元表达式 | 删 | 高 |
| agent:574-554 | DEL-COMMENT | 代码（agent.ts:424-426） | 说装配模式靠工作区写 reports/ 出卡片，但同文件 424 行已在装配模式关闭全部写工具，两处互相矛盾 | 删；见裁决 j | 中 |
| agent:583-578 | 误判 | — | 复述 | 压成一行 | 高 |
| agent:600-585 | KEEP | 代码 | 「有工具调用后不换模型」的原因读不出 | 保留 | 中 |
| agent:607-601 | 误判 | — | 复述 | 删 | 高 |
| agent:639-607 | TEST（已有） | 测试（tests/model-feedback-attribution.test.ts） | 归因过滤已断言 | 压缩 | 高 |
| agent:707-641 | KEEP | 代码 | 错误码保留的原因（conversation 层据此分流） | 保留，去 T 号 | 中 |
| agent:740-710 | 误判 | — | 复述 | 删 | 高 |
| agent:744-741 | 误判 | — | 复述 | 删 | 高 |
| agent:748-744 | 误判 | — | 复述 | 删 | 高 |
| agent:754-748 | TEST（已有） | 测试（tests/automation-empty-response-repair.test.ts；`__test__.isPartialTextUsableReply`） | 占比判定与 automation 豁免已断言 | 只留判定规则，事故史迁文档 | 高 |
| agent:795-762 | TEST | 未确认 | 空响应时把工具调用计数带给 conversation 层 | 确认/补用例 | 中 |
| agent:921-796 | KEEP | 测试（同上） | automation 不许返回 partial 的原因（下游是结构化验证器）读不出 | 保留，去 T 号 | 高 |

### 可落成 lint 规则的约束

1. **`src/mastra/workspace-registry.ts` 禁止从 `src/lib/workspace.ts` 导入任何符号**（ensureWorkspace、resolveWorkspacePath、workspaceExists）。依据：ws-registry:34-13。当前无任何检查。
2. **注释与文档里出现的仓库路径必须可解析**：把 `scripts/check-agent-context.mjs` 的路径检查从「反引号包裹」扩展到 `docs/[A-Za-z0-9_./-]+\.md`（含 `Per docs/x.md §n` 写法），扫描范围加入 `src/**/*.ts`。依据：ws-registry:235-205 引用的 `docs/mastra-workspace-exit-mapping.md` 不存在，现有脚本查不到。同一条规则可顺带查注释里反引号包裹的 `src/…` 文件名（mcp-reg:1-40 提到的 `mcp-session-manifest` 已不存在）。
3. **external-readonly 注册项不得引用 service scope env**（静态版）：`src/mcp/external-mcp-registrations.ts` 里 `trustClass: "external-readonly"` 的对象的 `requiredEnvRefs`/`envRefs`/`headers[].envRef`/`activateIf.refs` 不得出现在 `SERVICE_SCOPE_ENV_REFS`。现由运行时 `validateRegistration` 与 `scripts/mcp-registry-check.ts` 覆盖，但后者不在 `npm run verify`；最小动作是把 `mcp:check` 加进 `verify`。依据：mcp-reg:141-131、mcp-reg:105-103。
4. **`callServiceTool` 的 switch 不得保留 tool-specs 里已不存在的工具 id**：解析 `src/mastra/tools/tool-specs.ts` 的 id 集合，与 `src/mcp/service-tools-core.ts` 中 `case "x.y":` 字面量比对，多出的即报错。依据：core:309-276、svc-srv:39-28、stc:20（同一摘除事件留下三处墓碑）。
5. **MCP 暴露排除集单一来源**：`scripts/check-agent-context.mjs:75` 与 `src/mcp/invest-agent-service-tools.ts:30` 的排除集必须引用同一个从 tool-specs 导出的常量（改完后这条 lint 自然消失）。依据：svc-srv:26-99。
6. **跨文件手工同步的数值约束**（脚本直接读源码常量或改为共享导出后消除）：`INTERNAL_AUTOMATION_MAX_STEPS ≥ GENERIC_AUTOMATION_MAX_TOOL_CALLS`；`INTERNAL_AUTOMATION_ATTEMPT_TIMEOUT_MS + INTERNAL_AUTOMATION_FALLBACK_RESERVE_MS + 30_000 ≤ DEFAULT_AUTOMATION_RUN_LEASE_MS`；`INTERACTIVE_HEAVY_MAX_STEPS ≤ 50`（run-turn 硬顶）；`INTERACTIVE_HEAVY_TURN_TIMEOUT_MS` 小于 relay 预算。依据：agent:150-114、agent:162-160、agent:500-491、agent:517-503。
7. **注释里的任务号必须能在现行文档中找到**：`src/**/*.ts` 注释中的 `T-\d+` 需在 `docs/`（不含 archive）至少命中一次。依据：T-451、T-325、T-328、T-199、T-243 在现行 docs 零命中，注释成了这些任务的唯一记录。
8. **无引用导出**：对 `src/mcp/mcp-registry.ts` 先行清理（本次已确认 5 个零调用方的导出），通用化后可用 knip/ts-prune 类工具全仓开启。依据：见「可删除的代码」。

### 可删除的代码

1. `src/mcp/service-tools-core.ts:308-313`：`case "market_watch.snapshot"` 整个分支。证据：`ALL_SERVICE_TOOL_SPECS` 无此 id；MCP server 与 Mastra 工具面都只按 specs 注册；tests/mastra-tools.test.ts:106 断言它不被注册；全仓 grep `market_watch.snapshot` 在 src 只命中此分支与两条注释（svc-srv:39、generic-automation-runner.ts:144），tests 里只作为假工具名出现在采集测试中。风险：极低，直接调 `callServiceTool("market_watch.snapshot")` 的调用方会从「专用错误」变成 unknown tool。
2. `src/mcp/mcp-registry.ts:391-408`：`registerExternalMcpServers`。证据：src/scripts/tests 全仓 grep，调用方只有 tests/mcp-control-plane.test.ts；真实会话由 `src/mastra/external-mcp.ts:42` 直接按 env 求值。风险：低，测试需同步调整。
3. `src/mcp/mcp-registry.ts:419-444`：`resolveRuntimePlaceholders`。证据：零调用方。风险：无。
4. `src/mcp/mcp-registry.ts:446-532`：`ExternalStdioReadiness`、`checkExternalStdioReadiness`、`resolveExternalServer`。证据：三者零外部调用方（第一个只被第二个调用）；`buildExternalRegistrations()` 的两项都是 http transport，不存在 stdio 外部注册项。风险：低；若将来接入 stdio 外部 server 需重写，届时由测试驱动重写即可。
5. `src/mcp/mcp-registry.ts:368`（`listEnabledRegistrations`）与 `:410`（`createMcpRegistry`）：零调用方。风险：无。
6. `src/mcp/service-tools-core.ts:3392-3393` 与 `:3424`：`const artifact: ConversationArtifact | undefined = undefined;` 及 `portfolioChangeResult` 的 `artifact?` 参数和使用点。证据：函数只有两个调用，3370 行不传第 6 个参数，3394 行传的永远是 undefined。风险：无。

### 误判

tool-specs:802-12；tool-specs:849-802；ws-registry:205-198；mcp-reg:115-113；mcp-reg:123-115；mcp-reg:131-123；mcp-reg:208-150；mcp-reg:222-207；mcp-reg:227-222；mcp-reg:230-227；mcp-reg:238-230；mcp-reg:251-238；mcp-reg:284-251；stc:55-52；stc:87-85；stc:196-192；core:888-773；core:899-888；core:2090-1931；core:2673-2665；core:3563-3473；core:3622-3611；core:3851-3827；core:3875-3860；core:3987-3925；core:4025-3987；core:4051-4048；core:4084-4051；core:4155-4101；core:4175-4155；core:4182-4176；core:4304-4298；core:4642-4596；core:4651-4643；conn:216-322；conn:225-217；conn:401-385；conn:650-513；conn:690-650；conn:742-690；conn:1553-1543；conn:1584-1554；conn:1825-1690；conn:1909-1838；conn:1937-1909；conn:1941-1937；conn:1974-1941；conn:1999-1985；conn:2007-1999；conn:2015-2007；conn:2137-2015；conn:2169-2137；plat:447-263；plat:578-561；plat:1887-1849；prt:12-1922；asc:355-334；asc:362-355；asc:377-362；agent:160-158；agent:337-327；agent:348-337；agent:384-380；agent:418-416；agent:451-438；agent:476-453；agent:554-551；agent:583-578；agent:607-601；agent:740-710；agent:744-741；agent:748-744

（共 72 块，绝大多数是分组标题或复述紧邻代码的步骤说明。）

### 需要用户裁决

a. **MCP http 装配门是否存在过？** `src/mcp/mcp-registry.ts:16` 称 http transport 只在 ACP 初始化声明 `mcp_capabilities.http=true` 时装配、缺失 fail closed；src 里 `mcp_capabilities` 只出现在这条注释。现在的实际门是 env `activateIf` + `sessionKinds`。推荐：确认 ACP 能力门已随 ACP 退出而废弃，删掉该要点，不补实现。
b. **MCP 启停控制面对真实会话无效。** `src/routes/platform.ts:1918-1922` 描述「env 基线 + DB 覆盖优先」，覆盖写入 `McpRegistry`；但真实会话的工具集来自 `listActivatedExternalMcps`（只读 env），回测客户端同样不查注册表。推荐二选一：让 `listActivatedExternalMcps` 读取有效启停状态并补测试；或删除控制面（路由、`services/mcp-control-plane.ts`、`McpRegistry.setEnabled`），只保留 env 开关。
c. **内建 service-tools 注册项还要不要？** `buildBuiltinServiceToolsRegistration` 的 `<runtime:exec-path>` 占位符只被已死的 `resolveRuntimePlaceholders` 替换，现在它唯一的可见效果是出现在控制面列表里。推荐：随 b 一起决定；若控制面保留，把占位符改成字面说明。
d. **生产已锁定全量装配（T-534），legacy Workspace 运行入口只剩测试在用。** 涉及 `src/runtime/agent.ts:580-581` 的 else 分支、`createRegisteredMastraWorkspace` 的 `autoLoadSkills ?? true`/`fileWrites ?? true` 默认值、`isAgentSpaceAssemblyModeEnabled` 的 off/scope 分支。推荐：保留代码（回退只能走发版是明确裁决），但把注释改成「仅测试与隔离镜像使用」，并考虑用构建期常量让生产包不含 else 分支。
e. **巡检规则更新的参数推断。** `src/portal/connector.ts:978-993` 注释说为旧版 Portal 保留推断，实际唯一发送方（`apps/portal/src/app/api/patrol/rules/[id]/route.ts`）从不转发 ruleType，所以 macd/kdj/rsi 等类型无法从 Portal 更新参数。推荐：Portal 路由转发 ruleType，connector 删除推断分支，改为 `buildPatrolRuleParams` 统一构造。
f. **`INVEST_AGENT_MCP_EXTERNAL_ENABLED` 兼容别名生产还在用吗？** src 里只有 `src/mcp/external-mcp-registrations.ts:52` 引用，`.env.example` 与脚本均无。推荐：确认生产 .env 未设置后删除别名与对应注释。
g. **审计页的时间邻近关联还有数据需要吗？** `src/routes/platform.ts:559-693`（`nearestTrace`/`nearestPush`/`nearestByTime`、`traceLink: "time_proximity"`）注释说只服务 WP3 之前写入的旧行。推荐：在生产库跑一条计数（scheduled_task_runs 与 push_jobs 中无 runId 关联的行）；为零则整段删除。
h. **`PLATFORM_AUTH_ENABLED=false` 的回滚路径（`src/routes/platform.ts:1701-1720`）还要保留吗？** 无测试，默认 true。推荐：账号/Partner 面已上线稳定则删除该分支与开关。
i. **`src/runtime/agent.ts:110-122` 对「相等超时配置」的启动回退还需要吗？** 这是对旧生产环境 .env 的兼容。推荐：核对生产 .env 后决定；若已不相等，删除 catch 回退，让校验直接失败。
j. **装配模式下还挂 scoped workspace 吗？** `src/runtime/agent.ts:574-579` 说装配模式靠它写 reports/ 文件出卡片，但 424 行已在装配模式关闭全部写工具。推荐：确认装配模式的交付是否已全部走 `assets.*`；若是，装配分支不再挂 workspace，注释删除。
k. **`scheduled-automation` 与 `automation-execution` 两个 taskType 是否统一？** `src/mcp/service-tools-core.ts:2932、3032` 同时接受两者，`src/lib/sandbox-context.ts:156` 同样；注释把前者称为 legacy，但当前代码仍在产生它。推荐：统一为 `automation-execution`，`taskType` 改成联合类型。


## 第 4 份

## 注释审计 out-4（chunk4.md，219 块）

审计范围：`chunk4.md`（任务书写作 `chunk-4.md`，实际文件名无连字符）。全程只读；未运行构建/测试。
说明：仓库当前没有任何 linter（无 eslint/biome/dependency-cruiser，`package.json` 只有 `typecheck` 与若干 smoke 脚本），下表 LINT 项均指"应新增规则"。
带「待裁决」的行同时列在末节。

### 1. 逐块处置

| 文件:起始行 | 处置 | 现在由什么强制 | 依据（一句） | 具体动作（一句） | 置信度 |
|---|---|---|---|---|---|
| src/runtime/context-packet.ts:73 | TYPE | 仅靠恒真分支：`ACTIVE_BACKEND` 是字面量 `"mastra"` | `path: ACTIVE_BACKEND === "mastra" ? undefined : …` 恒为 undefined；`packet.workspace` 在 prompt 构建与 Portal 中无读取方 | 从 `ContextPacket` 删除 `workspace` 字段及第 75 行分支、第 137 行 `safeWorkspacePath` 回退和 `resolveWorkspacePath` 导入 | 高 |
| src/runtime/protocol.ts:41 | TEST | 无 | 进度回调是 best-effort 语义，tests 中无任何 `_onProgress`/`onProgress` 用例 | 补一条测试：回调抛错不改变回合结果与最终响应 | 中 |
| src/runtime/scheduled-tasks.ts:38 | DEL-CODE | 测试 `tests/scheduled-orchestration-flag.test.ts` 只断言它恒为 false | `isLegacyReviewOrch()` 直接 `return false`；两个调用点 200、251 行的 `legacy` 分支因此恒不可达 | 删除函数、200-211 与 251-268 的 legacy 分支、仅 legacy 使用的 `writeWorkspaceReview`(570) / `buildScheduledReviewPush`(577)（tests 无引用），并删该测试的源码文本断言 | 高 |
| src/runtime/scheduled-tasks.ts:152 | DEL-COMMENT | 工具授权实际由 `resolveScheduledServiceGrant`（scope-guard）强制 | "不约束工具"是 WP4 历史叙述且与现行授权表不符 | 删注释，保留对 grant 函数的一句指向 | 中 |
| src/runtime/scheduled-tasks.ts:170 | TEST | 已有：`tests/scheduled-market-watch-contract.test.ts`、flag 测试的源码断言 | 代码即 `if (!cleaned \|\| cleaned === "NO_PUSH") return null` | 无需新增 | 高 |
| src/runtime/scheduled-tasks.ts:180 | DEL-COMMENT | 授权表（`service-tool-classification.ts`）与 `tests/service-tool-grant.test.ts` | 注释写 weekly/monthly 仅 reads，但表中三者都含 `reviews.save`，与代码矛盾 | 删注释 | 高 |
| src/runtime/scheduled-tasks.ts:352 | DEL-COMMENT | 无（注释自述无强制） | 只是复述下一行 push 了一行 prompt | 删注释；若要保留偏好裁决写进 `docs/` | 中 |
| src/runtime/trace.ts:62 | TEST | 运行时布尔参数，无测试 | tests 中无 `modelFeedbackRecorded` 用例 | 补测试：轮内兜底已记过的失败，trace 不再调 `recordModelFeedback` | 中 |
| src/runtime/trace.ts:155 | TEST | `isModelAttributableFailure` 有测试（2 个文件），去重部分无 | 归因过滤是代码强制的运行时语义 | 补上一行的去重用例；注释压成一句并指向测试 | 中 |
| src/runtime/trace.ts:163 | TEST | 已有：`tests/t-459-trace-observability.test.ts:72` | 断言有 runId 落库、无 runId 不落 | 无需新增 | 高 |
| src/scheduler/alert-check.ts:48 | KEEP | 代码只查 `listWatchRules` | "market-watch 不是这里的语义"是读代码推不出的模块边界；"legacy alerts"一句描述已不存在的东西 | 保留边界句，删 legacy 句 | 中 |
| src/scheduler/alert-check.ts:62 | DEL-COMMENT | 无需 | 复述下面 6 行的批量预取 | 删 | 高 |
| src/scheduler/automation.ts:91 | TEST | 已有：`tests/automation-scheduler-reliability.test.ts:380-417` 覆盖 queue-expired | 终态化后调 `notifyAutomationRunTerminalQuietly` | 无需新增 | 中 |
| src/scheduler/file-retention.ts:58 | TEST | 部分：`t-459-trace-observability.test.ts:160` 测 purge，不测 kill switch 与 claim | `TRACE_PAYLOAD_RETENTION_ENABLED === "false"` 是运行时开关 | 补一条：开关为 false 时 `ran === false` 且不 claim | 中 |
| src/scheduler/index.ts:221 | TEST | 未见等价测试 | 失败路径补 claim 再 finish error 是运行时语义 | 补测试：评估抛错后 `scheduled_task_runs` 有 error 行且原错误继续上抛 | 中 |
| src/scheduler/index.ts:232 | DEL-COMMENT | 无需 | 复述空 catch（随后重新 throw） | 删 | 中 |
| src/scheduler/review.ts:1 | DEL-COMMENT | 与代码矛盾 | 头注释说每分钟扫 schedules.yaml 触发复盘，实际 `startReviewScheduler` 只做 reconcile 心跳（P4b） | 删前四条，只留"北京时间"与 reconcile 说明 | 高 |
| src/scheduler/review.ts:49 | DEL-COMMENT | 无 | "workspace 不存在时使用"的前提已失效：`hasWorkspace` 在 mastra 下恒 true，回退条件永不成立 | 删"workspace 不存在时使用"；同时评估删 `hasWorkspace` 的非 mastra 分支 | 中 |
| src/server.ts:179 | MOVE（待裁决） | 无 | 仓库内无任何链接指向 `/admin/weixin`，仅 `service-auth.ts` 的 PUBLIC_PATHS | 记录进 `docs/system-overview.md`（那里已记 `/dashboard` 退役），并裁决是否删路由 | 中 |
| src/server.ts:185 | MOVE（待裁决） | 无 | `docs/system-overview.md:161` 已记录该 301 | 删"兼容期结束后移除"这类待办，裁决是否删路由 | 中 |
| src/server.ts:209 | DEL-COMMENT | 无需 | 复述路由 | 删 | 高 |
| src/server.ts:219 | DEL-COMMENT | 无需 | 复述路由 | 删 | 高 |
| src/server.ts:229 | DEL-COMMENT | 无 | 错位：描述的是 345 行的 wizard/complete，却挂在微信绑定代码上方；`presets.ts:108` 已有同一契约 | 删 | 高 |
| src/server.ts:281 | KEEP | 代码只能落盘凭据，腾讯侧行为不可见 | "扫码当场为用户创建专属机器人"是外部系统行为 | 保留 | 高 |
| src/server.ts:313 | KEEP | 无 | 镜像部署 username ≠ runtime userId 是部署事实 | 保留 | 中 |
| src/server.ts:352 | LINT | 无 | 与 320-325 行同一段 `SELECT owner_user_id …` 逐字重复，且路由内直接 `sqlite.prepare` | 抽 `resolveOwnerUserIdByInstance()`；server.ts 路由禁止直接 `sqlite.prepare` | 中 |
| src/server.ts:362 | KEEP | 无 | "截图识别留给模型"是产品边界，代码推不出 | 保留 | 中 |
| src/server.ts:380 | DEL-CODE | 无 | `grep strategyPackId apps/portal/src` 只有代理路由透传（route.ts:53），没有任何 UI 产出该字段；tests 无引用 | 删 body 类型的 `strategyPackId`、`effectiveStyle` 映射和代理透传 | 中 |
| src/server.ts:391 | TEST | 无（tests 无 `wizard/complete` 用例） | 向导逐项应用勾选与时间是 345-445 行的未测逻辑 | 补测试：勾选/未勾选/改时间三种输入对任务状态的影响 | 中 |
| src/server.ts:421 | TEST | `automation-tasks.ts:1049` 修订后置 paused 属实；无向导层测试 | 代码行为正确但无测试锁定 | 并入上一条向导测试：改时间后任务为 active | 中 |
| src/server.ts:431 | DEL-COMMENT | 无对应代码 | 纯变更日志（"不再预置分析方法"） | 删 | 高 |
| src/server.ts:451 | DEL-COMMENT | 无需 | 复述路由 | 删 | 高 |
| src/server.ts:465 | DEL-CODE | 无需 | `workspacePath` 解构后从未使用，`resolvedWorkspacePath` 声明后从未赋值（grep 仅 455/461/477/482 行） | 删 body 的 `workspacePath`、`resolvedWorkspacePath` 及其展开；`security-boundary-smoke.mjs:38` 仍成立 | 高 |
| src/server.ts:550 | DEL-CODE（待裁决） | 无 | `/api/alerts/check` 在 src/tests/scripts/apps 中无调用方 | 裁决后删除路由 | 低 |
| src/services/agent-space/agents.ts:134 | TEST | 已有：`tests/agent-space-domain.test.ts` | 安装状态机由代码强制 | 无需新增 | 中 |
| src/services/agent-space/agents.ts:146 | DEL-COMMENT | 类型：`approvalRef: string` 恒必填 | 注释说"升级时必须提供"，签名对所有安装都要求 | 删 | 高 |
| src/services/agent-space/agents.ts:156 | DEL-COMMENT | 无需 | 复述下面的归属校验 | 删 | 高 |
| src/services/agent-space/agents.ts:161 | TEST | 运行时检查；服务层无墓碑用例 | `grep "deleted-\|tombston" tests` 只命中 review-table/file-retention/mcp-skill-tools | 补服务层测试：墓碑技能 install 被拒 | 中 |
| src/services/agent-space/agents.ts:167 | LINT | 仅靠结构 | `verifyAuthorization` 必须在 `sqlite.transaction` 回调内 | 见规则 R1 | 中 |
| src/services/agent-space/agents.ts:177 | TEST | 已有：9 个测试文件覆盖 replay | 代码 `if (approval.replayed) return …` | 无需新增 | 中 |
| src/services/agent-space/agents.ts:183 | TEST | 部分 | "先消费后校验、失败随事务回滚"无直接用例 | 补测试：校验失败后凭证仍为 active | 中 |
| src/services/agent-space/agents.ts:201 | TEST | 已有：agent-space-domain 跨用户用例 | `assertReleaseInstallableBy` | 无需新增 | 中 |
| src/services/agent-space/agents.ts:265 | TEST | 1 个测试文件命中 `default_manifest_applied` | 一次性冻结由 `default_manifest_applied_at` 实现 | 无需新增 | 中 |
| src/services/agent-space/agents.ts:331 | DEL-COMMENT | 无需 | 复述 UPDATE + 审计 | 删 | 高 |
| src/services/agent-space/agents.ts:355 | TEST | 部分：卸载有测试，墓碑无 | 与 417 行重复 | 保留一句指向测试，删除重复的墓碑细节 | 中 |
| src/services/agent-space/agents.ts:417 | KEEP | 代码 | slug 改名是为了绕开 `(domain,scope,slug)` 唯一约束，非显然 | 保留 | 高 |
| src/services/agent-space/agents.ts:543 | TEST | 已有：`resolveInstalledSkillContent` 有 2 个测试文件 | 状态过滤即代码 | 无需新增 | 中 |
| src/services/agent-space/agents.ts:572 | DEL-COMMENT | 无需 | 复述下方 if | 删 | 高 |
| src/services/agent-space/agents.ts:588 | TEST | 运行时 throw；framework 绑定用例未确认 | 两层裁决由 `method.kind === "framework"` 强制 | 补一条 framework 被拒的用例 | 中 |
| src/services/agent-space/agents.ts:601 | TEST | 代码；审计在事务外 | 换绑在 `supersede` 事务内，但 `recordAgentSpaceAudit` 在事务提交之后才调用 | 补"审计失败不留半成品"测试（当前会红），把审计移入事务 | 中 |
| src/services/agent-space/assembly.ts:1 | DEL-COMMENT | 与代码矛盾 | 头注释称 State Packet 是空桩、W5 待接，实际已调 `resolveStatePacket` | 删返工要点中的 W5 空桩两条，保留装配顺序 | 高 |
| src/services/agent-space/assembly.ts:387 | DEL-COMMENT | 无需 | 复述下方三个 throw | 删 | 高 |
| src/services/agent-space/assembly.ts:407 | TEST | agent-space-assembly-lock 等测试 | run→revision→task 链校验即代码 | 无需新增 | 中 |
| src/services/agent-space/assembly.ts:420 | DEL-COMMENT | 无需 | 复述下方循环 | 删 | 高 |
| src/services/agent-space/assembly.ts:431 | — | — | 分隔线注释 | 见误判 | 高 |
| src/services/agent-space/assembly.ts:441 | DEL-COMMENT | 无需 | 复述 | 删 | 高 |
| src/services/agent-space/assembly.ts:473 | TEST | 部分 | 无依赖返回空装配由代码实现 | 补一条断言 `skipped` 含 reason 的用例 | 中 |
| src/services/agent-space/assembly.ts:504 | DEL-COMMENT | 无需 | 复述 throw | 删 | 高 |
| src/services/agent-space/assembly.ts:531 | DEL-COMMENT | 无需 | 复述对 `resolveMethodVersion` 的调用 | 删 | 高 |
| src/services/agent-space/assembly.ts:541 | DEL-COMMENT | 无需 | 复述展开与 role 赋值 | 删 | 高 |
| src/services/agent-space/assembly.ts:571 | KEEP | 代码 | "读模型容忍单个绑定失败"是与任务入口相反的设计选择 | 保留 | 中 |
| src/services/agent-space/core.ts:56 | DEL-COMMENT | 无需 | 复述 assert | 删 | 高 |
| src/services/agent-space/core.ts:63 | DEL-COMMENT | 无需 | 复述 assert | 删 | 高 |
| src/services/agent-space/core.ts:135 | TEST | 已有：IDEMPOTENCY_CONFLICT 用例 | 函数即比较后 throw | 无需新增 | 中 |
| src/services/agent-space/core.ts:155 | TEST | 已有：registerUserAuthorization 有测试 | role/status/scope 校验即代码 | 无需新增 | 中 |
| src/services/agent-space/core.ts:176 | KEEP | 代码 | 键序进入 SQL 自然键比较这一后果读代码不直观 | 保留 | 低 |
| src/services/agent-space/core.ts:189 | TEST | 部分 | 冒名主体拒绝的专门用例未确认 | 补一条 subjectUser ≠ scope.userId 的用例 | 中 |
| src/services/agent-space/core.ts:222 | LINT | 仅靠结构 | 登记与审计同事务 | 见规则 R1 | 中 |
| src/services/agent-space/core.ts:263 | TYPE | 无：`replayResult?` 可选，调用方全靠 `as` 断言 | `replayed=true` 时结果必然存在，但类型没表达 | 把 `VerifiedAuthorization` 改成判别联合，去掉各调用方的 `as` | 中 |
| src/services/agent-space/core.ts:277 | TEST | 部分 | 完整键集合比较有 IDEMPOTENCY/APPROVAL 用例，子集用例未确认 | 补"缺键被拒"用例 | 中 |
| src/services/agent-space/core.ts:298 | KEEP | 代码（正则只接受两种前缀） | 凭证语法与回放语义的唯一成文规格 | 保留，去掉"验收 R9 第五轮"字样 | 中 |
| src/services/agent-space/core.ts:339 | TYPE | 无：仓库内无任何 `sqlite.inTransaction` 检查 | "必须在事务内"只靠注释 | 让 `verifyAuthorization` 接收事务句柄参数，事务外无法调用 | 中 |
| src/services/agent-space/core.ts:345 | DEL-COMMENT | 无需 | 复述下一行 return | 删 | 高 |
| src/services/agent-space/core.ts:364 | KEEP | 代码 | 系统域以空串三元组与用户域同表存储，非显然 | 保留 | 中 |
| src/services/agent-space/core.ts:394 | DEL-COMMENT | 无需 | 复述 INSERT | 删 | 高 |
| src/services/agent-space/core.ts:416 | LINT | 仅靠结构 | outcome 必须与消耗同事务 | 见规则 R1 | 中 |
| src/services/agent-space/core.ts:436 | TEST | 已有：OWNER_AUTH_REQUIRED 有用例 | 缺令牌 fail-closed 即代码 | 无需新增；另见裁决 3（非常量时间比较） | 中 |
| src/services/agent-space/core.ts:454 | TEST | 无："unexpected fields" 在 tests 中零命中 | 白名单校验是运行时语义 | 补一条多余字段被拒的用例 | 中 |
| src/services/agent-space/method-working-copies.ts:1 | TEST | 已有：`tests/method-working-copies.test.ts`（74、107 行） | 两条边界各有用例 | 无需新增 | 高 |
| src/services/agent-space/methods.ts:1 | LINT | 仅靠结构 | "全部写入与审计同事务"是结构约束 | 见规则 R1 | 中 |
| src/services/agent-space/methods.ts:49 | KEEP | 类型 | framework/strategy 的业务含义推不出 | 保留 | 中 |
| src/services/agent-space/methods.ts:58 | TEST | `verifyContentRef`；用例未逐一确认 | checksum 核对即代码 | 确认有 checksum 不符被拒的用例 | 中 |
| src/services/agent-space/methods.ts:141 | DEL-COMMENT | 无需 | 复述函数 | 删 | 高 |
| src/services/agent-space/methods.ts:264 | TEST | 已有：replay 用例 | R9 事务包裹即代码 | 无需新增 | 中 |
| src/services/agent-space/methods.ts:278 | TEST | 已有 | 同上 | 无需新增 | 中 |
| src/services/agent-space/methods.ts:297 | DEL-COMMENT | 无需 | 复述 `adopt = false` | 删 | 高 |
| src/services/agent-space/methods.ts:377 | DEL-COMMENT | 无需 | 复述函数 | 删 | 高 |
| src/services/agent-space/methods.ts:402 | TEST | 已有：historical-not-default 有 2 个测试文件 | pin 绕过检查即代码 | 无需新增 | 中 |
| src/services/agent-space/methods.ts:420 | DEL-COMMENT | 无需 | 复述函数 | 删 | 高 |
| src/services/agent-space/methods.ts:426 | KEEP | 代码 | "不做 Workspace 式发现、不缓存"是负向设计边界 | 保留 | 低 |
| src/services/agent-space/methods.ts:447 | DEL-COMMENT | 无需 | 复述函数 | 删 | 高 |
| src/services/agent-space/methods.ts:490 | TEST | 部分 | readopt 被阻断依赖同一常量集 | 补一条 readopt 命中 history-only 的用例 | 中 |
| src/services/agent-space/migration.ts:1 | DEL-COMMENT | 与脚本矛盾 | 头注释称"只写隔离 DB、真实迁移属 W7"，但 `w7-import-batch.mjs` 已支持 `--target production` | 删该条，改为指向脚本里 `DB_PATH` 必填的守卫 | 中 |
| src/services/agent-space/migration.ts:410 | DEL-COMMENT | 无需 | 复述函数 | 删 | 高 |
| src/services/agent-space/portal-actions.ts:1 | TEST | 部分：各动作成功用例证明绑定对齐；DTO 字段契约无断言 | 绑定不一致会在 `verifyAuthorization` 处 fail-closed | 补一条读模型返回值不含 scope/checksum/storagePath/approvalRef 的用例 | 中 |
| src/services/agent-space/portal-actions.ts:56 | — | — | 分隔线注释 | 见误判 | 高 |
| src/services/agent-space/portal-actions.ts:72 | TEST | 已有：portal-actions 幂等用例（130 行） | 同 ref 换绑定拒绝即代码 | 无需新增 | 中 |
| src/services/agent-space/portal-actions.ts:144 | — | — | 分隔线注释 | 见误判 | 高 |
| src/services/agent-space/portal-actions.ts:166 | TEST | 部分 | 多 Agent 时要求显式 agentId 即代码 | 补一条多 Agent 无 agentId 被拒的用例 | 中 |
| src/services/agent-space/portal-actions.ts:184 | — | — | 分隔线注释 | 见误判 | 高 |
| src/services/agent-space/portal-actions.ts:275 | DEL-COMMENT | 无需 | 复述函数 | 删 | 高 |
| src/services/agent-space/portal-actions.ts:369 | DEL-COMMENT | 无需 | 复述函数 | 删 | 高 |
| src/services/agent-space/portal-actions.ts:515 | DEL-COMMENT | 无需 | 与 agents.ts:355/417 重复 | 删，指向 agents.ts | 高 |
| src/services/agent-space/portal-actions.ts:558 | — | — | 分隔线注释 | 见误判 | 高 |
| src/services/agent-space/portal-actions.ts:633 | TEST | 无服务层用例 | 墓碑技能不可编辑只有代码 | 补用例 | 中 |
| src/services/agent-space/portal-actions.ts:663 | DEL-COMMENT | 无需 | 复述函数 | 删 | 高 |
| src/services/agent-space/portal-actions.ts:715 | — | — | 分隔线注释 | 见误判 | 高 |
| src/services/agent-space/portal-actions.ts:1218 | TEST | 无服务层用例 | SQL `s.status <> 'deleted'` | 补用例 | 中 |
| src/services/agent-space/portal-actions.ts:1309 | TEST | 无服务层用例 | 同上 | 补用例 | 中 |
| src/services/agent-space/skills.ts:1 | TEST | 部分 | 摘要声称系统域写操作须 owner 令牌，但 `retireSkillRelease` 对 system 域不校验（`ownerToken` 参数未使用） | 补 system 域撤回缺令牌被拒的用例（当前会红） | 中 |
| src/services/agent-space/skills.ts:157 | DEL-COMMENT | 无需 | 复述函数 | 删 | 高 |
| src/services/agent-space/skills.ts:314 | TEST | 无服务层用例 | 墓碑技能不可批准只有代码 | 补用例 | 中 |
| src/services/agent-space/skills.ts:322 | DEL-COMMENT | 无需 | 复述下方 if | 删 | 高 |
| src/services/agent-space/skills.ts:327 | LINT | 仅靠结构 | 同 R1 | 见规则 R1 | 中 |
| src/services/agent-space/skills.ts:334 | TEST | 已有 | replay 即代码 | 无需新增 | 中 |
| src/services/agent-space/skills.ts:401 | TEST | 已有：DB `UNIQUE(skill_id, release_version)` + 冲突用例 | 预检查只是友好报错 | 注释补一句"DB 唯一约束兜底" | 高 |
| src/services/agent-space/skills.ts:441 | TEST | 无：唯一调用用例是 user 域（domain.test.ts:372） | 注释称"发布者 scope 或 owner"，system 域路径不校验任何令牌 | 补 system 域用例；裁决是否为漏洞 | 中 |
| src/services/agent-space/skills.ts:474 | TEST | 已有 | 可见性判定即代码 | 无需新增 | 中 |
| src/services/agent-space/skills.ts:503 | DEL-COMMENT | 无需 | 复述 SQL WHERE | 删 | 高 |
| src/services/agent-space/skills.ts:544 | — | — | 分隔线注释 | 见误判 | 高 |
| src/services/agent-space/skills.ts:560 | DEL-COMMENT | 无需 | 复述 SQL WHERE | 删 | 高 |
| src/services/agent-space/skills.ts:623 | DEL-COMMENT | 无需 | 复述函数行为 | 删 | 高 |
| src/services/agent-space/skills.ts:691 | DEL-COMMENT | 无需 | 复述两个分支 | 删 | 高 |
| src/services/agent-space/skills.ts:708 | KEEP | 代码 | 先读内容寻址存储的原因（模板文件会变）推不出 | 保留 | 中 |
| src/services/agent-space/skills.ts:719 | DEL-CODE（待裁决） | 无 | 兜底分支服务"预返工时代的存量版本"；是否还有未回填的行需查生产库 | 生产只读查询后决定是否删 719-733 行 | 低 |
| src/services/agent-space/skills.ts:738 | — | — | 分隔线注释 | 见误判 | 高 |
| src/services/agent-space/state-portal.ts:9 | TEST | 已有：agent-space-state-candidates | 去重只在读模型上呈现 | 无需新增 | 中 |
| src/services/agent-space/state.ts:1 | TEST | 已有：agent-space-state-candidates | 五条语义均有代码与用例 | 无需新增 | 中 |
| src/services/agent-space/state.ts:31 | — | — | 分隔线注释 | 见误判 | 高 |
| src/services/agent-space/state.ts:43 | TEST | DB：`idx_agent_space_fact_natural` 唯一索引 | 注释说的"索引兜底"属实 | 无需新增 | 高 |
| src/services/agent-space/state.ts:70 | — | — | 分隔线注释 | 见误判 | 高 |
| src/services/agent-space/state.ts:96 | TEST | 部分 | 归属校验即代码 | 补跨 scope owner 被拒的用例 | 中 |
| src/services/agent-space/state.ts:210 | TEST | 已有 | expectedVersionId 校验即代码 | 无需新增 | 中 |
| src/services/agent-space/state.ts:236 | LINT | 仅靠结构 | 同 R1 | 见规则 R1 | 中 |
| src/services/agent-space/state.ts:249 | TEST | 已有 | replay 即代码 | 无需新增 | 中 |
| src/services/agent-space/state.ts:253 | DEL-COMMENT | 无需 | 复述 getStateRow | 删 | 高 |
| src/services/agent-space/state.ts:262 | TEST | 已有 | 乐观并发即代码 | 无需新增 | 中 |
| src/services/agent-space/state.ts:496 | TEST | 无直接用例 | 清点 SQL 按 scope 过滤 | 补一条跨 scope 不可见的用例 | 中 |
| src/services/agent-space/state.ts:559 | TEST | 已有：pageSize/hasMore 用例 | 代码 | 无需新增 | 中 |
| src/services/agent-space/state.ts:586 | DEL-COMMENT | 无需 | 复述 exclusions.push | 删 | 高 |
| src/services/agent-space/state.ts:613 | DEL-COMMENT | 无需 | 复述去重循环 | 删 | 高 |
| src/services/agent-space/state.ts:625 | TEST | 部分 | "超预算条目永远不可达"是跨页不变量 | 补一条多页下同一 entry 不会在后续页出现的用例 | 中 |
| src/services/agent-space/state.ts:637 | TEST | 已有：hasMore 用例 | 代码 | 无需新增 | 中 |
| src/services/agent-space/state.ts:662 | — | — | 分隔线注释 | 见误判 | 高 |
| src/services/agent-space/state.ts:750 | LINT | 仅靠结构 | 同 R1 | 见规则 R1 | 中 |
| src/services/agent-space/state.ts:757 | TEST | 已有 | replay 即代码 | 无需新增 | 中 |
| src/services/agent-space/state.ts:760 | DEL-COMMENT | 无需 | 复述 getCommitmentRow | 删 | 高 |
| src/services/agent-space/state.ts:878 | TEST | 部分 | 版本行寻址即代码 | 确认有"按冻结 versionId 可重现"用例 | 中 |
| src/services/agent-space/strategy-actions.ts:1 | KEEP | 代码 | "策略复用方法域存储、不另起"是产品裁决 | 保留 | 中 |
| src/services/agent-space/strategy-actions.ts:21 | DEL-COMMENT | 与代码矛盾 | 注释说"由调用方保证唯一身份"，函数自己用 `soleActiveAgentId` 解析并在不唯一时抛错 | 删 | 高 |
| src/services/agent-space/tasks.ts:1 | TEST | 部分：依赖登记有 4 个测试文件 | 快照函数 `recordTaskRunSnapshot` 无生产调用方 | 见"可删除的代码" | 中 |
| src/services/agent-space/tasks.ts:55 | DEL-COMMENT | 无需 | 复述函数 | 删 | 高 |
| src/services/agent-space/tasks.ts:72 | TEST | 部分 | agent_state 一律 throw 即代码 | 补一条用例 | 中 |
| src/services/agent-space/tasks.ts:99 | DEL-COMMENT | 无需 | 复述下方两个 if | 删 | 高 |
| src/services/agent-space/tasks.ts:116 | DEL-COMMENT | 无需 | 复述对 `resolveMethodVersion` 的调用 | 删 | 高 |
| src/services/agent-space/tasks.ts:150 | TEST | 部分 | upsert 前 assertRowScope 即代码 | 补一条跨 scope 改写被拒的用例 | 中 |
| src/services/agent-space/tasks.ts:200 | TYPE | 无：注释要求具体版本，类型却是 `string \| null` | 违规写法现在能通过类型检查 | 把已解析条目的 `versionId` 收紧为 `string`，仅 agent_state/none 允许 null | 中 |
| src/services/agent-space/tasks.ts:233 | TEST | 部分 | 盖章与类别校验即代码 | 补 checksum 不符被拒的用例 | 中 |
| src/services/agent-space/tasks.ts:423 | KEEP | 代码 | 为什么叫 `*_claimed` 而不是事实名，原因在 schema 缺关系表 | 保留，去掉"返工 R3/R3-2"字样 | 中 |
| src/services/agent-space/tasks.ts:458 | TEST | 部分 | 幂等键回放即代码 | 确认有异内容冲突用例 | 中 |
| src/services/agent-space/tasks.ts:533 | DEL-COMMENT | 无需 | 复述下一行比较 | 删 | 高 |
| src/services/agent-space/tasks.ts:559 | TEST | 已有：origin_run_id 有 4 个测试文件 | 代码 | 无需新增 | 中 |
| src/services/attention-items.ts:6 | DEL-COMMENT | 与代码矛盾 | 头注释说"resolved 不删除、手动关闭幂等"，实际 `closeAttentionItem` 对非兜底项直接 DELETE；写入方也不止 automation-notify | 重写为三行现状 | 高 |
| src/services/attention-items.ts:275 | TEST | 无：tests 无 UNIQUE/并发用例 | 捕获唯一约束冲突后回读是运行时语义 | 补测试：制造唯一冲突后返回既有行 | 中 |
| src/services/attention-items.ts:310 | KEEP | 代码 | 记录生产 10-08/10-09 两次事故根因 | 保留 | 高 |
| src/services/attention-items.ts:326 | KEEP | 代码 | 微信 24h 主动消息窗口是外部约束 | 保留 | 高 |
| src/services/attention-items.ts:393 | DEL-COMMENT | 无需 | 复述函数 | 删 | 高 |
| src/services/attention-items.ts:414 | DEL-COMMENT | 与代码矛盾 | 说"手动关闭直接删除"，但 `delivery_fallback` 分支是 UPDATE 为 resolved | 改为一句说明两种 kind 的差异 | 高 |
| src/services/attention-items.ts:605 | TEST | 无 | 会话摘要脱敏（不展示错误码/trace）是产品约束 | 补一条断言注入摘要不含 errorCategory 的用例 | 中 |
| src/services/attention-items.ts:647 | KEEP | 代码 | "不在 attention 行冗余长文"的设计理由 | 保留 | 低 |
| src/services/automation-detail.ts:5 | TEST | 部分 | "scope 强制在每个查询上"不成立：push_jobs 查询只按 user_id + task key 过滤 | 补跨 scope 用例；给该查询补 project/instance 条件 | 中 |
| src/services/automation-detail.ts:104 | DEL-CODE | 无 | 过滤 `kind === "artifact" \|\| "output"`，但 `RUN_OUTCOME_KINDS` 只有 `artifact_claimed`，全仓库无人写入这两个 kind，`artifacts` 恒为空 | 改用 `artifact_claimed` 或删除该过滤与 `artifacts` 字段 | 高 |
| src/services/automation-notify.ts:13 | TEST | 已有：`tests/automation-notify.test.ts` | 首条失败/恢复通知决策即代码 | 无需新增 | 中 |
| src/services/automation-notify.ts:247 | TEST | 已有 | 偏好 gate 即代码 | 无需新增 | 中 |
| src/services/automation-notify.ts:292 | TEST | 已有 | 吞异常即代码 | 无需新增 | 中 |
| src/services/automation-spreadsheet.ts:151 | TEST | 部分：automation-spreadsheet 有用例 | 两种 values 形态的归一化是运行时语义 | 确认二维数组形态有断言 | 中 |
| src/services/automation-spreadsheet.ts:361 | TEST | 已有：automation-schema-contract | columnCount 推导与 appendRows guard 共用 | 无需新增 | 中 |
| src/services/automation-spreadsheet.ts:377 | KEEP | 代码 | 枚举匹配规则（括号注释、版本后缀）与"不绑口径"的裁决理由 | 保留 | 中 |
| src/services/automation-spreadsheet.ts:387 | DEL-COMMENT | 无需 | 复述字段名 | 删 | 高 |
| src/services/automation-task-migration.ts:91 | DEL-CODE | 恒真分支 | `workspacePathForScope` 的 `resolveWorkspacePath` 回退不可达（`ACTIVE_BACKEND` 是字面量 `"mastra"`） | 删 automation-tasks.ts:3606 回退与本注释的"legacy Workspace otherwise" | 高 |
| src/services/automation-tasks.ts:28 | TEST | 无：tests 无 `DEFAULT_AUTOMATION_RUN_LEASE_MS` | 租约 ≥ attempt 预算 + 兜底 + 提交是不变量，三处常量分散在两个文件 | 补一条断言 `840_000 + 300_000 + 30_000 ≤ 租约` 的测试 | 中 |
| src/services/automation-tasks.ts:78 | TEST | 已有：rollover 有 3 个测试文件 | 代码 | 无需新增 | 中 |
| src/services/automation-tasks.ts:81 | TEST | 已有：expectedSchema 2 个测试文件 | 代码 | 无需新增 | 中 |
| src/services/automation-tasks.ts:108 | TEST | 已有：automation-delivery-validity | 代码 | 保留事故出处一句即可 | 中 |
| src/services/automation-tasks.ts:251 | KEEP | 类型联合 | 四类来源的业务含义推不出 | 保留 | 中 |
| src/services/automation-tasks.ts:282 | DEL-COMMENT | 类型字段名 | 复述 `editSource` | 删 | 高 |
| src/services/automation-tasks.ts:290 | DEL-COMMENT | 类型字段名 | 同上 | 删 | 高 |
| src/services/automation-tasks.ts:1120 | TEST | 已有 | 继承与不继承规则有用例 | 无需新增 | 中 |
| src/services/automation-tasks.ts:1272 | TEST | 部分 | inspect 失败降级为无契约 | 补一条 inspect 抛错后编辑仍成功的用例 | 中 |
| src/services/automation-tasks.ts:1955 | TEST | 已有：automation-scheduler-reliability 含 recovered_completed | 代码 | 无需新增 | 中 |
| src/services/automation-tasks.ts:1967 | DEL-COMMENT | 无需 | 复述 `isGeneric` 推导 | 删 | 高 |
| src/services/automation-tasks.ts:1976 | KEEP | 代码 | 会话 id `automation-run:<runId>` 是运行时约定、未落库 | 保留 | 中 |
| src/services/automation-tasks.ts:1996 | DEL-COMMENT | 无需 | 复述函数 | 删 | 高 |
| src/services/automation-tasks.ts:2090 | TEST | 已有：`::stale` 有用例 | 代码 | 无需新增 | 中 |
| src/services/automation-tasks.ts:2254 | LINT | 仅靠注释 | dynamic import 仅为打破 automation-tasks → automation-notify → push-queue 的静态环 | 见规则 R2 | 中 |
| src/services/automation-tasks.ts:2387 | LINT | 仅靠注释 | 同上 | 见规则 R2 | 中 |
| src/services/backtest-contract.ts:1 | KEEP | 代码 | 权威定义在另一个仓库、QSSE 拒绝未知字段属外部事实 | 保留 | 高 |
| src/services/backtest-contract.ts:211 | DEL-COMMENT | 无需 | 复述函数 | 删 | 高 |
| src/services/backtest-notify.ts:1 | TEST | 已有：`tests/backtest-notify.test.ts` 6 条 | 代码 | 无需新增 | 中 |
| src/services/backtest-notify.ts:71 | TEST | 已有 | 代码 | 无需新增 | 中 |
| src/services/backtest-notify.ts:85 | TEST | 已有 | 文案数字取自落库结果由用例锁定 | 无需新增 | 中 |
| src/services/backtest-protocols.ts:1 | TEST | 已有：backtest-tools | 代码 | 无需新增 | 中 |
| src/services/backtest-protocols.ts:105 | DEL-COMMENT | 无需 | 复述函数 | 删 | 高 |
| src/services/backtest-protocols.ts:113 | KEEP | 代码 | 提示语存在的原因是观测到的模型行为（2026-11-30 镜像） | 保留 | 高 |
| src/services/backtest-protocols.ts:184 | KEEP | 代码 | 同上 | 保留 | 高 |
| src/services/backtest-qsse-client.ts:1 | TYPE | 注册表 `external-mcp-registrations.ts:86` 手写字符串 | 注释引用的 `QSSE_SERVICE_ONLY_TOOLS` 全仓库零引用 | 注册表改为引用 `QSSE_BACKTEST_TOOLS`，删 `QSSE_SERVICE_ONLY_TOOLS` | 中 |
| src/services/backtest-qsse-client.ts:175 | DEL-COMMENT | 无需 | 复述函数 | 删 | 高 |
| src/services/backtest-report.ts:1 | KEEP | 代码 | exceljs 压缩包条目带时间戳导致字节不稳定，属外部库行为 | 保留 | 中 |
| src/services/backtest-report.ts:170 | KEEP | 代码 | 引擎对空 instruments 的回传方式是外部行为 | 保留 | 低 |
| src/services/backtest-report.ts:199 | — | — | 下一张 sheet 的标题式注释，两类都不是 | 见误判 | 高 |
| src/services/backtest-runner.ts:172 | TEST | 无 | 空 catch 把 `finalize` 的失败也当作"不可达"，且不记日志 | 补一条 finalize 抛错不被静默归入 interrupted 的用例（当前会红） | 中 |
| src/services/backtest-runs.ts:1 | TEST | 已有：backtest-runs.test.ts | 代码 | 无需新增 | 中 |
| src/services/backtest-runs.ts:47 | KEEP | 代码 | 为什么必须带时区（收盘后判断）推不出 | 保留 | 低 |
| src/services/backtest-runs.ts:436 | DEL-COMMENT | 无需 | 复述函数 | 删 | 高 |
| src/services/backtest-runs.ts:677 | DEL-COMMENT | 无需 | 复述下一行调用 | 删 | 高 |
| src/services/chip-distribution.ts:3 | KEEP | 代码 | 算法假设与数据源限制属领域知识 | 保留 | 高 |
| src/services/chip-distribution.ts:124 | KEEP | `indicator-definitions.ts` 已标 `reliability: "experimental"` | 经验系数 0.3 的来历推不出 | 保留 | 中 |
| src/services/composite-indicator-engine.ts:1 | LINT | 无 | "禁止 eval/Function"只是文字；combine 模式说明已在 `docs/composite-indicator-system.md` §7 | 见规则 R3；头注释缩为指向文档 | 中 |
| src/services/composite-indicator-engine.ts:241 | DEL-COMMENT | 无需 | 复述下一行的引号状态机 | 删 | 高 |

### 可落成 lint 规则的约束

| 规则 | 覆盖文件/模块 | 依据的注释位置 |
|---|---|---|
| R1：`verifyAuthorization`、`recordAuthorizationOutcome`、`registerPortalActionAuthorization` 只能出现在 `sqlite.transaction(...)` 的回调函数体内（AST 检查最近的祖先是 transaction 调用的回调） | `src/services/agent-space/**` | core.ts:222/339/416、agents.ts:167、methods.ts:1、skills.ts:327、state.ts:236/750 |
| R2：`src/services/automation-tasks.ts` 对 `automation-notify`、`agent-space/tasks` 只允许 dynamic import；或全局引入 `import/no-cycle`（当前仓库无 linter，需先引入 eslint） | `src/services/**` | automation-tasks.ts:2254/2387 |
| R3：全局禁止 `eval` 与 `new Function`（`no-eval` 规则） | 全仓库 `src/**` | composite-indicator-engine.ts:1 |
| R4：`src/server.ts` 的路由处理器内禁止直接 `sqlite.prepare`，统一经 service 层或抽出的 helper | `src/server.ts` | server.ts:352 |
| R5：`ACTIVE_BACKEND === "mastra"` 为恒真比较：凡出现该比较的 else 分支、以及 `isWorkspaceBackend()` 调用，一律视为死代码（规则：禁止引用这两个符号） | `src/**` | context-packet.ts:73、automation-task-migration.ts:91、review.ts:49 |
| R6：`/** T-xxx 编辑来源审计。 */` 这类与字段名同义的 JSDoc（注释文本去掉任务号后等于标识符或其字面翻译） | 全仓库 | automation-tasks.ts:282/290 |

### 可删除的代码

| 位置 | 删除范围 | 证据 | 风险 |
|---|---|---|---|
| src/runtime/scheduled-tasks.ts | `isLegacyReviewOrch`(37-41)；`runScheduledDailyReview` 200-211 的 legacy 三元与展开；`runScheduledPeriodicReview` 251-268 的 `if (legacy)` 块；`writeWorkspaceReview`(570)、`buildScheduledReviewPush`(577)；两处"flag=true 时走旧编排"的注释 | `grep -rn isLegacyReviewOrch src tests` 仅 3 处（定义 + 2 调用）；函数体 `return false`；`buildScheduledReviewPush`/`writeWorkspaceReview` 在 tests 中零引用。需同步改 `tests/scheduled-orchestration-flag.test.ts`（第 3 条用例断言源码里存在 `buildDailyReviewContext`） | 低；删后 `runStructuredReviewPrompt` 的 `context` 参数恒为 null，可一并去掉 |
| src/runtime/context-packet.ts | `ContextPacket.workspace` 字段、75 行分支、`safeWorkspacePath`(约 130-138)、`resolveWorkspacePath` 导入 | `ACTIVE_BACKEND` 是 `export const … = "mastra"`；`packet.workspace` 在 prompt-context-builder / mobile-prompt / agent.ts 中无读取 | 低 |
| src/server.ts `/api/chat` | body 类型中的 `workspacePath`、`resolvedWorkspacePath` 声明与两处展开（455-484） | 变量声明后从未赋值；`security-boundary-smoke.mjs:38` 只断言请求被拒，不依赖该字段 | 低 |
| src/server.ts wizard/complete | `strategyPackId` 透传与 `effectiveStyle` 的 pack 映射（363、380-382） | `grep strategyPackId apps/portal/src` 仅代理路由透传，无 UI 产出方 | 低；外部手工调用会失去 pack 映射 |
| src/services/automation-detail.ts | 111-122 行的 `artifacts` 过滤（或改 kind） | 写入方只有 `recordRunOutcome`，kind 限定为 `RUN_OUTCOME_KINDS`，不含 `artifact`/`output` | 改比删好：这是展示缺陷，`artifacts` 当前恒空 |
| src/services/automation-tasks.ts:3606 | `workspacePathForScope` 的 `resolveWorkspacePath` 回退 | 同 ACTIVE_BACKEND 恒真 | 低 |
| src/services/agent-space/tasks.ts | `recordTaskRunSnapshot`、`verifyAndStampAssemblyEntry` 及其类型 | 全仓库 grep：只有 `tests/agent-space-domain.test.ts` 调用 `recordTaskRunSnapshot`，src 与 scripts 无生产调用方 | 中；属 W1/W5 契约的一部分，见裁决 2 |
| src/services/agent-space/assembly.ts:498-501 | `dep.kind === "agent_state"` 的 stub 分支 | `upsertTaskDependency` 对 agent_state 一律 throw，无法登记 | 低；但旧脚本 `p0/seed-workspace-objects.mjs` 需确认 |
| src/services/backtest-contract.ts:39 | `QSSE_SERVICE_ONLY_TOOLS` | grep 仅定义与一处注释引用 | 低 |
| src/server.ts:179-187、550 | `/admin/weixin`、`/dashboard` 重定向、`/api/alerts/check` | 仓库内无调用方；外部访问无法从仓库判断 | 待裁决 |

### 误判

- src/services/agent-space/assembly.ts:431
- src/services/agent-space/portal-actions.ts:56
- src/services/agent-space/portal-actions.ts:144
- src/services/agent-space/portal-actions.ts:184
- src/services/agent-space/portal-actions.ts:558
- src/services/agent-space/portal-actions.ts:715
- src/services/agent-space/skills.ts:544
- src/services/agent-space/skills.ts:738
- src/services/agent-space/state.ts:31
- src/services/agent-space/state.ts:70
- src/services/agent-space/state.ts:662
- src/services/backtest-report.ts:199

（共 12 块，均为分隔线或 sheet 标题式注释，表中处置列记为"—"。）

### 需要用户裁决

1. **`/dashboard`、`/admin/weixin` 重定向是否可删**（server.ts:179/185）。仓库内无链接，`docs/system-overview.md` 只记录了 `/dashboard` 退役。推荐：先看访问日志一个周期，无命中即删，并从 `service-auth.ts` PUBLIC_PATHS 移除。
2. **`recordTaskRunSnapshot` 整条快照链路是否保留**（agent-space/tasks.ts）。无生产调用方、只有测试覆盖。推荐：确认 W5 是否仍计划接线；不接线就删代码与对应用例，否则 Agent 会继续照抄一个没人走的"盖章"模式。
3. **`retireSkillRelease` 对 system 域不校验 owner 令牌**（skills.ts:441）。头注释承诺"系统域写操作必须持 owner 令牌"，该函数的 `ownerToken` 参数未使用，且 system 域调用方无需令牌。推荐：按漏洞修，补 `requireOwnerAuthorization` 与用例。顺带：`requireOwnerAuthorization` 用 `!==` 比较令牌，而 `service-auth.ts` 用 `timingSafeEqual`，建议统一。
4. **系统技能内容兜底分支**（skills.ts:719）。是否删取决于生产库有没有未回填的 `system_template` 版本。推荐：跑只读查询 `SELECT COUNT(*) FROM agent_space_skill_versions WHERE content_ref_type='system_template'` 并逐个核对内容寻址文件是否存在，全部存在即删。
5. **测试专用生产路由**：`/api/alerts/check`（server.ts:550，注释自述"测试用"，无调用方）与 `/api/alerts/mock-and-push`（server.ts:188，会向真实微信推一条测试消息）。推荐：两者都移到 sandbox 路由或加 owner 令牌。
6. **`bindMethod` 的审计写在事务外**（agents.ts:601 之后）。`supersede()` 提交后才 `recordAgentSpaceAudit`，审计失败会留下已生效的换绑而无审计，与 methods/skills "写入与审计同事务"的约定不一致。推荐：移入事务并补用例。
7. **agent_state 依赖的状态**（tasks.ts:72 与 assembly.ts:498）。登记处说"等 W5 落地"，装配处说"stub、不阻断"，两处口径不一，而登记根本不可能成功。推荐：删装配处的 stub 分支，登记处的报错文案去掉"W5"。


## 第 5 份

## 注释审计 out-5（chunk5.md，src/services 末段，198 块）

输入文件实际名为 `chunk5.md`（任务里写的 `chunk-5.md` 不存在）。全程只读，未运行测试；"已有测试"均指读到对应 `test(...)` 用例，不代表已验证其当前通过。

### 1. 逐块处置

| 文件:起始行 | 处置 | 现在由什么强制 | 依据（一句） | 具体动作（一句） | 置信度 |
|---|---|---|---|---|---|
| src/services/conversation-artifacts.ts:105 | KEEP | 运行时判定 + 测试 | 同机 mtime 与轮开始时间的毫秒抖动余量，读代码推不出取值原因 | 保留 | 高 |
| src/services/conversation-artifacts.ts:108 | KEEP | 运行时常量 | HTML 在沙箱 iframe 内渲染属外部系统行为，解释了为何比二进制上限更紧 | 保留 | 高 |
| src/services/conversation-artifacts.ts:194 | TEST | 测试（file-retention.test.ts:292/345/398） | "仅凭 workspace 路径不得转永久文件"已由分类测试覆盖 | 文档注释压成一句契约 | 高 |
| src/services/conversation-artifacts.ts:223 | KEEP | 运行时分支 | backfill 只认 curated 目录的取舍无法从布尔式推出 | 保留，去掉"migration-only"误导（backfill 脚本至今仍可运行） | 中 |
| src/services/conversation-artifacts.ts:236 | DEL-COMMENT | 代码 | 复述 else 分支（TRANSIENT_ARTIFACT_RETENTION_MS 常量处已有说明） | 删除 | 高 |
| src/services/conversation-artifacts.ts:345 | TEST | 测试（conversation-artifacts.test.ts:122/689/798/805） | existingFileRequest 放行路径已有正反用例 | 注释压成一句 | 高 |
| src/services/conversation-artifacts.ts:489 | TEST | 测试（同上，ARTIFACT_NOT_FROM_CURRENT_TURN） | 轮内写入不变量已有用例；T-328 在 docs 中零引用 | 压成一句不变量 + 列出排除的 source | 中 |
| src/services/conversation-artifacts.ts:525 | KEEP | 无 | 跨进程读 SQLite 标记的原因读代码推不出；"ACP turn"是旧运行时措辞 | 保留原因，ACP 改为 Mastra 轮 | 中 |
| src/services/conversation-artifacts.ts:557 (输入 570) | KEEP | 代码结构 | 解释"写时算一次、读路径不重算"的设计取舍 | 保留 | 中 |
| src/services/conversation-artifacts.ts:1193 | KEEP | 运行时 | connector.ts:1481 的 ARTIFACT_PUBLISH_LEGACY 仍调用，legacy_path 语义属契约 | 保留 | 高 |
| src/services/conversation-artifacts.ts:1335 | TEST | 测试（conversation-artifacts.test.ts:1462 等 library list 用例） | 7 条准入规则全部由 SQL + 循环实现，长文档与代码重复 | 文档缩为指向 listCuratedArtifactLibrary 测试文件的一句 | 中 |
| src/services/conversation-artifacts.ts:1390 | KEEP | 代码 | 空 catch 的原因（服务自有无 reports 目录）非显然 | 保留 | 高 |
| src/services/conversation-artifacts.ts:1428 | DEL-COMMENT | 代码 | 复述 SQL WHERE 与循环的关系；循环内 1443-1444 的 source/deletedAt 复查与 WHERE 重复 | 删除注释；重复的复查可一并删（见 §3） | 中 |
| src/services/conversation-artifacts.ts:1445 | TEST | 运行时分支（NULL 容忍） | "rollout window"兼容分支；当前所有写入路径都经 classifyArtifactRetention，已无写入 NULL 的代码 | 生产 backfill 确认完成后删除 NULL 容忍（SQL 两处 + 循环两处），见 §5 | 中 |
| src/services/conversation-artifacts.ts:1571 | KEEP | 代码 | "列表只探测 size、不读文件哈希"的取舍读代码推不出 | 保留 | 高 |
| src/services/conversation-artifacts.ts:1594 | DEL-COMMENT | 代码 | 复述上一行三元表达式 | 删除 | 高 |
| src/services/conversation-log.ts:184 | TYPE | 类型（部分） | `comment?: string \| null` 的三态（不动/清除/覆盖）靠注释约定 | 改为显式字段（如 clearComment）或两个方法 | 中 |
| src/services/conversation-log.ts:225 | DEL-CODE | try/catch 兜底 | Portal 与 runtime 同库（apps/portal/src/lib/db/schema.ts:176 对 runtime 表 ensureColumn），列归属写反了 | 把 ensureColumn(conversation_messages.metadata_json) 移入 src/db/index.ts（该文件已有 ensureColumn 机制），删 try/catch | 中 |
| src/services/conversation-log.ts:231 | DEL-COMMENT | 代码 | 复述 catch | 随上一条删除 | 高 |
| src/services/conversation-log.ts:350 | TEST | 无 | 微信渠道滚动标题逻辑没有找到测试 | 新增测试：weixin-mobile 有候选标题则改写；assistant 无候选不重置 | 中 |
| src/services/conversation-log.ts:388 | TEST | 无 | trace_id 回退 request_id 的兼容逻辑无测试 | 新增 rowToMessage 用例 | 中 |
| src/services/conversation-log.ts:412 | TEST | 测试（conversation-log-idempotency-scope.test.ts:56） | 跨 scope 同 key 不回放已有用例 | 保留一句 | 高 |
| src/services/conversation-log.ts:471 | TEST | 无 | "assistant 落库后才释放 queued onboarding commit"没有找到测试 | 新增用例 | 中 |
| src/services/conversation-log.ts:605 | TEST | 无 | listConversations 的 turnActive 无测试 | 新增用例 | 中 |
| src/services/conversation-log.ts:634 | TEST | 无 | getConversation 的 turnActive 无测试 | 新增用例 | 中 |
| src/services/conversation-log.ts:690 | TEST | 测试（portal-empty-response-degradation.test.ts ×4） | 四个分支均有用例 | 注释压成一句 | 高 |
| src/services/conversation-log.ts:731 | TEST | 测试（portal-conversation-regenerate.test.ts） | 重新生成语义已有用例 | 保留 | 高 |
| src/services/conversation-log.ts:736 | DEL-COMMENT | 类型签名 | 复述回调字段用途，T-199 标签无信息 | 删除或只留"尽力而为" | 中 |
| src/services/conversation-log.ts:749 | TEST | 测试（portal-conversation-cancel.test.ts:31/156） | 接受即注册的取消覆盖已有用例 | 压成一句 | 高 |
| src/services/conversation-log.ts:756 | TEST | 测试（portal-conversation-cancel.test.ts:156） | 排队轮发布自己的 controller 已有用例 | 压成一句 | 高 |
| src/services/conversation-log.ts:1073 | DEL-COMMENT | 代码 | 与 731 的接口文档逐句重复 | 删除 | 高 |
| src/services/conversation-log.ts:1152 | TEST | 测试（attachment-retention / file-retention） | 附件表 TTL 已有用例 | 压成一句 | 中 |
| src/services/conversation-log.ts:1172 | TEST | 无 | executionDurationMs 没有找到测试 | 新增用例 | 中 |
| src/services/conversation-log.ts:1198 | TEST | 测试（间接：artifacts 绑定用例） | turn 标记绑定语义由 artifacts 测试间接覆盖 | 压成一句 | 中 |
| src/services/conversation-log.ts:1221 | DEL-COMMENT | 代码 | 与 388 行注释是同一事实的正反两句话 | 删除 | 中 |
| src/services/conversation-log.ts:1233 | TEST | 测试（portal-conversation-busy.test.ts:53） | busy 行不落 failed 已有用例 | 压成一句 | 高 |
| src/services/conversation-log.ts:1310 | TEST | 测试（task-execution.test.ts:69、portal-conversation-busy） | busy 退避已有用例 | 压成一句 | 高 |
| src/services/conversation-log.ts:1319 | TEST | 测试（同上） | 判定已有用例；T-395 在 docs 中零引用 | 注释只留判定一句，事故叙述迁入 docs/bad-cases | 中 |
| src/services/conversation-log.ts:1331 | DEL-COMMENT | 代码 | 复述下一行的 data 字面量 | 删除 | 高 |
| src/services/conversation-turns.ts:3 | KEEP | 无 | "跨进程所以落 SQLite"是模块存在的理由；"ACP"措辞过时 | 保留生命周期，ACP 改 Mastra | 中 |
| src/services/conversation-turns.ts:71 | TEST | 测试（T-328 用例） | 轮开始时间判定已有用例 | 压成一句 | 高 |
| src/services/conversation-working-state-reducer.ts:74 | TEST | 无（且与代码矛盾） | 注释称 refs 由"未来适配器"提供，但主路径 156 行把模型输出的 authoritativeRefs 原样写入 state，prompt 102 与 105 行互相矛盾 | 新增测试：reducer 输出的 authoritativeRefs 恒为空、decision 不得为 authoritative；见 §5 | 中 |
| src/services/external-mcp-observer.ts:174 | DEL-COMMENT | 代码 | "此前 src 内零读取"是变更日志 | 只留函数文档 | 高 |
| src/services/generic-automation-runner.ts:74 | TEST | 测试（automation-generic-tasks:1714、empty-response-repair） | repairContext 三种形态均有用例 | 压成两句 | 高 |
| src/services/generic-automation-runner.ts:111 | TEST | 测试（T-317 用例） | monthlyRollover 语义已有用例 | 保留一句 | 高 |
| src/services/generic-automation-runner.ts:155 | TEST | 测试（automation-generic-tasks:105） | 白名单内容已由用例锁定 | "唯一的额外能力"一句保留 | 高 |
| src/services/generic-automation-runner.ts:190 | TEST | 测试（agent-execution-budget.test.ts:59） | 10→30 与 AUTOMATION_UNLIMITED 已有用例 | 删掉日期流水，留"为何 30"一句 | 中 |
| src/services/generic-automation-runner.ts:197 | TYPE | 无 | attempt 超时在 runtime/agent.ts:169 重复定义，靠注释"同步"维持 | 由 runner 单一导出（runner 已显式下传 _attemptTimeoutMs），agent.ts 删常量；租约不等式加测试 | 高 |
| src/services/generic-automation-runner.ts:203 | DEL-COMMENT | 代码 | 复述常量名 | 删除 | 高 |
| src/services/generic-automation-runner.ts:206 | DEL-COMMENT | 代码 | 复述常量名 | 删除 | 高 |
| src/services/generic-automation-runner.ts:216 | KEEP | 代码 | 解释声明式 appendRows 与 transform 的分工 | 保留 | 中 |
| src/services/generic-automation-runner.ts:220 | KEEP | 测试 | 解释 review.result.save 的取舍 | 保留 | 中 |
| src/services/generic-automation-runner.ts:294 | TEST | 测试（empty-response-repair） | 工作记录回喂已有用例 | 压成一句 | 高 |
| src/services/generic-automation-runner.ts:338 | KEEP | 测试（间接） | 排除正则的原因（结构/格式编辑仍走 transform）读代码推不出 | 保留 | 中 |
| src/services/generic-automation-runner.ts:368 | DEL-CODE | 测试（automation-tasks.test.ts:477/498/522/563 断言恒为 undefined） | `const conversationId = undefined` 与结果字段恒为空，两个 runner（automation-runner.ts:191 同样）都在返回它 | 删除 GenericAutomationRunResult.conversationId 与两处常量；"不进会话历史"已由 listConversations 计数断言强制 | 中 |
| src/services/generic-automation-runner.ts:403 | TEST | 测试（automation-schema-contract:96/192） | fail-fast 与 rollover 跳过已有用例 | 压成一句 | 高 |
| src/services/generic-automation-runner.ts:431 | TEST | 测试（empty-response-repair ×9） | T-595 机制已充分用例化，docs 有 9 处记载 | 注释只留"不重跑工具链，回喂工作记录"一句 | 中 |
| src/services/generic-automation-runner.ts:474 | DEL-COMMENT | 代码 | 复述 `response = repairResponse` | 删除 | 高 |
| src/services/generic-automation-runner.ts:488 | TEST | 测试（T-837 相关用例） | REVIEW_RESULT_NOT_SAVED 门禁 | 压成一句 | 中 |
| src/services/generic-automation-runner.ts:504 | TEST | 测试（automation-generic-tasks:1714） | 自纠重试已有用例 | 保留"只救 INVALID_RESULT、无截止≠拒绝"两句，删 T-376 流水 | 中 |
| src/services/generic-automation-runner.ts:514 | TEST | 测试（automation-generic-tasks:830） | lenient 归一化已有用例；T-376 在 docs 零引用 | 事故叙述迁 bad-case 或删除 | 中 |
| src/services/generic-automation-runner.ts:542 | TEST | 测试（automation-generic-tasks:830） | 重试后 lenient 已有用例 | 压成一句 | 中 |
| src/services/generic-automation-runner.ts:554 | TEST | 测试（automation-generic-tasks:1401） | drift heal 已有用例 | 压成一句 | 高 |
| src/services/generic-automation-runner.ts:585 | TEST | 无 | "用户可见文案不读 errorMessage"无测试 | 新增用例：attention 类目映射不解析 errorMessage；注释去掉 2026-10-10 流水 | 中 |
| src/services/generic-automation-runner.ts:608 | TEST | 测试（empty-response-repair:182/227） | 落稿补偿投递已有正反用例 | 压成两句 | 高 |
| src/services/generic-automation-runner.ts:705 | KEEP | 代码 | 解释不把读失败压平成 binding error | 保留 | 中 |
| src/services/generic-automation-runner.ts:724 | TEST | 测试（automation-generic-tasks:1019） | latest 作为 CAS 基线已有用例 | 压成一句 | 高 |
| src/services/generic-automation-runner.ts:738 | TEST | 测试（automation-generic-tasks:1289/1401） | rollover 自愈已有用例 | 压成一句 | 高 |
| src/services/generic-automation-runner.ts:772 | TEST | 测试（empty-response-repair:375） | 修复轮白名单已有用例 | 压成一句 | 高 |
| src/services/generic-automation-runner.ts:778 | TEST | 测试（automation-generic-tasks:1696，仅源码字符串断言） | 模型钉死只有 source-grep 式断言 | 注释保留一句；测试改为行为断言（设置 env 后 context.model 等于钉死值） | 中 |
| src/services/generic-automation-runner.ts:783 | DEL-COMMENT | 测试（automation-generic-tasks:1724，同样只 grep "确定性守卫"） | 注释称"过渡机制，T-396 根治后移除"，docs/model-routing-and-context-governance-roadmap.md:32 已裁决"转正为确定性层，无移除条件" | 改写为一句"契约输出任务确定性 low（分层确定性）"，删过渡叙述 | 高 |
| src/services/generic-automation-runner.ts:801 | TEST | 测试（automation-generic-tasks:1731） | 持仓宇宙注入已有用例 | 压成一句 | 高 |
| src/services/generic-automation-runner.ts:805 | TEST | 测试（screen-scheme.test.ts:59/69、screening-preparation） | 选股事实注入已有用例 | 压成一句 | 中 |
| src/services/generic-automation-runner.ts:810 | TEST | 无直接用例 | 复盘方法事实注入未见断言 | 新增用例 | 中 |
| src/services/generic-automation-runner.ts:818 | TEST | 无直接用例 | 格式偏好注入运行上下文未见断言 | 新增用例 | 中 |
| src/services/generic-automation-runner.ts:856 | TEST | 测试（empty-response-repair:375 仅部分） | 补交列数要求 prompt 未见专门断言 | 新增 prompt 断言 | 中 |
| src/services/generic-automation-runner.ts:883 | KEEP | 测试（automation-notify:123） | 解释 summary 为何要按通知正文写 | 保留 | 中 |
| src/services/generic-automation-runner.ts:893 | TEST | 无 | channel="automation" 不进会话审计范围未见断言 | 新增用例 | 中 |
| src/services/generic-automation-runner.ts:896 | TEST | 测试（t-459-trace-observability:178） | context.runId/taskId 接线已有用例 | 压成一句 | 高 |
| src/services/generic-automation-runner.ts:906 | KEEP | 代码 | 解释为何用一个不注册的 taskType 常量绕开 scope guard | 保留 | 中 |
| src/services/generic-automation-runner.ts:910 | KEEP | 测试（agent-space W4 用例） | 跨模块标注的来源 | 保留一句 | 中 |
| src/services/generic-automation-runner.ts:960 | TEST | 测试（automation-generic-tasks:1647-1687） | 解析兜底已有 4 个用例 | 压成一句 | 高 |
| src/services/generic-automation-runner.ts:977 | KEEP | 代码 | 空 catch 的原因（下游 fail-closed） | 保留 | 中 |
| src/services/generic-automation-runner.ts:991 | TEST | 测试（automation-generic-tasks:490） | basename 自愈已有用例 | 保留一句 | 高 |
| src/services/generic-automation-runner.ts:1013 | TEST | 测试（间接：450） | 排除 inputs/ 的直接用例未见 | 新增"输出缺失时不复制输入"用例 | 中 |
| src/services/generic-automation-runner.ts:1039 | TYPE | 无 | 靠注释提醒 message 格式，再对 message 做子串匹配 | 给校验错误加结构化 kind（如 kind:"should_notify"），用 code/kind 判断 | 中 |
| src/services/generic-automation-runner.ts:1043 | TEST | 测试（automation-generic-tasks:830） | lenient 规则已有用例 | 压成两句 | 高 |
| src/services/generic-automation-runner.ts:1076 | TEST | 测试（automation-generic-tasks:908） | mode=none 忽略 stagedOutput 已有用例 | 保留一句 | 高 |
| src/services/generic-automation-runner.ts:1087 | TEST | 测试（automation-generic-tasks:1164） | 静默成功修复已有用例 | 保留一句 | 高 |
| src/services/generic-automation-runner.ts:1096 | TEST | 无直接用例 | no_data 按失败登记未见专门断言 | 新增用例；删 9-09/9-10 流水 | 中 |
| src/services/generic-automation-runner.ts:1143 | TEST | 测试（automation-generic-tasks:377/450） | 暂存目录边界已有用例 | 压成两句 | 高 |
| src/services/generic-automation-runner.ts:1158 | TEST | 测试（automation-generic-tasks:490） | 同上 | 压成一句 | 高 |
| src/services/generic-automation-runner.ts:1171 | TEST | 测试（automation-generic-tasks:1494） | rollover 文件名校验已有用例 | 保留一句 | 高 |
| src/services/generic-automation-runner.ts:1180 | TEST | 测试（automation-schema-contract:192） | rollover 结构校验已有用例 | 压成一句 | 高 |
| src/services/generic-automation-runner.ts:1220 | TEST | 测试（automation-generic-tasks:1557） | agent 模式 appendRows 已有用例 | 保留一句 | 高 |
| src/services/generic-automation-runner.ts:1250 | TEST | 测试（automation-schema-contract:233/314） | 列语义校验已有用例 | 保留两句，删日期 | 高 |
| src/services/generic-automation-runner.ts:1365 | TEST | 测试（automation-summary-quality-floor ×5；bad-case 文档已存在） | 质量下限已用例化 | 注释缩为指向 docs/bad-cases/BC-20260904-001 | 高 |
| src/services/generic-automation-runner.ts:1403 | TEST | 测试（automation-generic-tasks:1763/1818） | pushBrief 优先已有正反用例 | 压成一句 | 高 |
| src/services/generic-automation-runner.ts:1406 (输入 1421) | TEST | 测试（同上）+ 代码 | 到点必推已用例化；"delivery 曾被置 none"的事故根因至今仍在 presets.ts（见 presets.ts:190） | 注释压成一句；修复 presets.ts | 高 |
| src/services/generic-automation-runner.ts:1449 | TEST | 测试（automation-delivery-validity ×4） | validityMinutes 已有用例 | 压成一句 | 高 |
| src/services/indicator-acknowledgement.ts:1 | TEST | 无（生产零调用） | validateAcknowledgement 在 src 内零引用，仅 smoke 脚本；真实门禁只有 composite-indicator-engine.ts:379 往 notes 里加一句话；引用的 SKILL.md 不存在 | 新增测试"未签告知协议的 experimental 指标不得进入主链路"并接线，或删除模块；见 §5 | 高 |
| src/services/mcp-control-plane.ts:1 | TEST | 测试（mcp-control-plane.test.ts:66 仅覆盖未注册拒绝） | "覆盖不影响 trustClass/安全边界"无测试 | 新增用例；设计部分保留 | 中 |
| src/services/mcp-control-plane.ts:48 | TEST | 测试（mcp-control-plane.test.ts:66） | 返回 false 语义已有用例 | 压成一句 | 高 |
| src/services/mcp-control-plane.ts:72 | DEL-COMMENT | 代码 | 复述下一行 | 删除 | 高 |
| src/services/mineru-parse.ts:1 | KEEP | 运行时 | 数据上云的用户确认、不走 MCP 注册表的取舍属外部事实 | 保留 | 高 |
| src/services/mineru-parse.ts:150 | DEL-COMMENT | 代码 | 复述 find 兜底 | 删除 | 高 |
| src/services/model-health.ts:4 | MOVE | 部分：测试（model-health-routing、mastra-model-selection） | 40 行是模型链位变更流水，且含已失效陈述（glm 在链内、doubao 末位兜底实为 DISABLED） | 迁入 docs/model-routing-and-context-governance-roadmap.md（已有同类条目），代码只留当前链位 | 高 |
| src/services/model-health.ts:63 | DEL-CODE | 无 | imageTier 全仓库无任何 entry 使用，只有 358 行过滤器读它 | 删除字段并简化 358 行过滤 | 中 |
| src/services/model-health.ts:65 | DEL-CODE | 无 | textOnly 同上 | 删除字段 | 中 |
| src/services/model-health.ts:69 | TEST | 运行时（360 行过滤、agent.ts:253）+ 测试（model-health-routing:176） | 禁用模型不得进入路由已有用例 | 保留一句 | 高 |
| src/services/model-health.ts:74 | DEL-COMMENT | 代码 | 复述集合元素 | 删除 | 高 |
| src/services/model-health.ts:77 | DEL-COMMENT | 代码 | 复述集合元素 | 删除 | 高 |
| src/services/model-health.ts:91 | LINT | 运行时过滤（兜底） | 注释叙述链位历史，而链内仍列着 DISABLED 的 doubao | 加"自动链与 DISABLED_MODELS 不得相交"规则；删除链内死条目 | 高 |
| src/services/model-health.ts:101 | LINT | 无 | "不在此列的模型不进入选择器"只是声明 | 加"两条自动链的模型必须都在 MODEL_DESCRIPTIONS 与 MODEL_PRICING 中"规则 | 高 |
| src/services/model-health.ts:115 | KEEP | 运行时常量 | 1h 探针配 2h 有效期的原因读代码推不出 | 保留 | 中 |
| src/services/model-health.ts:119 | KEEP | 测试（间接） | owner 裁决的差异阈值；glm 停用期间休眠 | 保留 | 中 |
| src/services/model-health.ts:178 | DEL-COMMENT | 代码 | 复述 filter | 删除 | 高 |
| src/services/model-pricing.ts:1 | KEEP | 测试（mastra-model-pricing） | 价格来源属外部事实；但头部"USD→CNY 6.75""terra $2/$12"与代码（GATEWAY_USD_RELAY_RATE 0.4、terra 2.5/15）矛盾 | 保留来源，删过期的汇率与牌价行；见 §5 | 中 |
| src/services/model-pricing.ts:98 | KEEP | 测试（间接） | 官方牌价来源与日期 | 保留 | 高 |
| src/services/model-pricing.ts:103 | KEEP | 测试（mastra-model-pricing） | 峰谷窗口属外部规则 | 保留，删"同日二次裁决"流水 | 中 |
| src/services/model-pricing.ts:118 | KEEP | 无 | 已下线模型的条目，仅为历史 trace 计费 | 是否保留取决于库内是否还有该模型行，见 §5 | 低 |
| src/services/model-pricing.ts:121 | KEEP | 无 | 同上（qwen3.8 现已 DISABLED） | 同上 | 低 |
| src/services/model-pricing.ts:127 | KEEP | 无 | 1/10 折算依据来自 owner | 保留 | 中 |
| src/services/model-pricing.ts:131 | KEEP | 无 | lite 条目未入链，价格是占位 | 保留 | 低 |
| src/services/model-pricing.ts:142 | KEEP | 测试（别名解析） | 旧 ID 并轨计价属 owner 裁决 | 保留；是否清理见 §5 | 低 |
| src/services/model-pricing.ts:154 | KEEP | 测试（thinking-depth-router.test.ts:88） | max 别名有测试锁定 | 保留 | 中 |
| src/services/onboarding-bootstrap.ts:1 | KEEP | 测试（mastra-onboarding-confirm-write） | 产品裁决与"不预置四件套"的原因 | 保留，删"此前…是播种设计错误"的历史句 | 中 |
| src/services/onboarding-bootstrap.ts:95 | DEL-CODE | 无 | frameworksSeeded 在 src/apps/tests/scripts 全仓库只有定义与 `return { frameworksSeeded: 0 }` 两处，零消费者 | 删除字段 | 高 |
| src/services/operation-records.ts:1 | TEST | 测试（operation-records.test.ts ×6） | 三条原则均有对应用例 | 压成一句指向测试 | 高 |
| src/services/presets.ts:175 | TEST | 测试（mastra-preset-apply 仅单 scope） | 第二用户撞 ID 的场景无用例 | 新增双 scope 用例 | 中 |
| src/services/presets.ts:190 | TEST | 无（且与契约矛盾） | 注释称复盘任务 delivery 保持 "none"，但 deliverResult 见 none 即 not_requested，这正是 2026-09-11 复盘推送断供的根因（docs/release-record-20260911）；新用户向导仍走这条路 | 改为 wechat_summary + validityMinutes，新增用例"预置复盘任务 delivery != none" | 高 |
| src/services/presets.ts:195 | TEST | 测试（间接） | 撞全局唯一按幂等跳过 | 新增用例 | 中 |
| src/services/push-queue.ts:44 | TEST | 测试（qq-automation-delivery:124） | 分片续发已有用例 | 保留一句 | 高 |
| src/services/push-queue.ts:58 | TEST | 测试（qq-automation-delivery:229） | QQ 不走 awaiting_user 已有用例 | 保留一句 | 高 |
| src/services/push-queue.ts:61 | TEST | 测试（push-queue-concurrency:171、delivery-validity） | 默认有效期已有用例 | 保留一句 | 高 |
| src/services/push-queue.ts:68 | TEST | 测试（qq-automation-delivery:45/169） | 通道选择已有用例 | 压成一句 | 高 |
| src/services/push-queue.ts:161 | TEST | 测试（push-queue-concurrency:24） | 租约互斥已有用例 | 压成一句 | 高 |
| src/services/push-queue.ts:229 | TEST | 测试（push-delivery-fallback ×3） | 兜底事项已有用例；T-584 在 docs 零引用 | 保留两句 | 中 |
| src/services/push-queue.ts:415 | TEST | 无 | delivery outcome 事实未见断言 | 新增用例 | 中 |
| src/services/push-queue.ts:420 | TEST | 测试（push-delivery-fallback:104） | 自动收口已有用例 | 保留一句 | 高 |
| src/services/review-contract.ts:1 | KEEP | 测试（review-method） | 三种输出形态的设计约束，指向设计文档 | 保留 | 高 |
| src/services/review-contract.ts:32 | TEST | 测试（review-method.test.ts:72） | hit/miss 必须在 statuses 内已由契约校验覆盖 | 保留一句 | 中 |
| src/services/review-contract.ts:37 | KEEP | 类型 | 字段语义文档 | 保留 | 高 |
| src/services/review-import.ts:1 | KEEP | 测试（review-method:224） | "不猜数值、不补造"的解析原则 | 保留 | 高 |
| src/services/review-import.ts:116 | DEL-COMMENT | 代码 | 注释列举的词少于正则实际内容（漏 未取得/未披露/未跟踪/无） | 删除或改为指向正则 | 中 |
| src/services/review-methods.ts:1 | KEEP | 测试 | 领域边界声明（数据库唯一事实源） | 保留 | 高 |
| src/services/review-presets.ts:98 | TEST | 测试（review-presets.test.ts） | 采用语义已有用例 | 压成一句 | 高 |
| src/services/review-presets.ts:118 | TEST | 无 | 首轮失败不影响方法未见断言 | 新增用例 | 中 |
| src/services/review-table.ts:5 | KEEP | 测试（review-table ×7） | 读模型原则（宁可留空不猜） | 保留 | 高 |
| src/services/review-table.ts:284 | TEST | 测试（review-table:169/195） | 表头识别已有用例 | 保留一句 | 高 |
| src/services/review-table.ts:576 | TEST | 测试（review-table:271） | 版本缓存失效已有用例 | 保留一句 | 高 |
| src/services/rule-expression.ts:1 | TEST | 无（仅 composite-indicator-smoke 覆盖部分） | 禁 eval/函数调用/字符串/非白名单标识符是安全约束，`npm test` 内无用例 | 新增 parse/evaluate 拒绝用例；另加 eval/Function 的 lint | 高 |
| src/services/rule-expression.ts:76 | DEL-COMMENT | 代码 | "AST 节点"复述 type 声明 | 删除 | 高 |
| src/services/rule-expression.ts:201 | DEL-COMMENT | 代码 | 复述 throw 的错误文案 | 删除 | 高 |
| src/services/rule-expression.ts:209 | DEL-COMMENT | 代码 | 复述 true/false 分支 | 删除 | 高 |
| src/services/rule-expression.ts:237 | TEST | 无 | "whitelist 必须涵盖所有 ident"无测试 | 新增用例 | 中 |
| src/services/rule-price-facts.ts:1 | KEEP | 测试（rule-price-facts） | provider 退役与降级原则；"后续若需恢复…"可删 | 保留前两段 | 中 |
| src/services/rule-price-facts.ts:21 | TYPE | 类型（弱） | usable 与 price/asOf 的耦合靠约定 | 改判别联合（usable:true 时 price 非空） | 中 |
| src/services/rule-price-facts.ts:23 | TYPE | 类型（弱） | 同上 | 同上 | 中 |
| src/services/rule-price-facts.ts:29 | KEEP | 类型 | 字段语义文档 | 保留 | 高 |
| src/services/rule-price-facts.ts:33 | DEL-COMMENT | 代码 | 复述常量名与数值 | 删除 | 高 |
| src/services/rule-price-facts.ts:37 | TYPE | 无 | "输入由调用方保证" | 用品牌类型（CanonicalCode）承担 | 中 |
| src/services/rule-price-facts.ts:47 | DEL-COMMENT | 代码 | 复述缓存命中分支 | 删除 | 高 |
| src/services/rule-price-facts.ts:56 | DEL-COMMENT | 代码 | 复述缓存写入 | 删除 | 高 |
| src/services/rule-price-facts.ts:62 | TEST | 测试（rule-price-facts F4 用例，MCP 失败路径未见） | "绝不抛进巡检循环" | 新增 MCP 抛错用例 | 中 |
| src/services/run-diagnostic.ts:125 | TYPE | 无 | "空集合不得发查询"靠注释提醒 drizzle 行为 | 加 `whereInIds(col, ids)` 辅助函数（空则返回 undefined），全文件禁直接 inArray | 高 |
| src/services/run-diagnostic.ts:208 | DEL-COMMENT | 代码 | 复述下面的对象字面量 | 删除 | 高 |
| src/services/sandbox-runtime.ts:1 | LINT | 无 | "不能 import Node API"只是声明（当前间接依赖 indicators.ts → capabilities/indicators/capability.ts，尚无 node 导入） | 加规则：sandbox-runtime 的传递导入图禁止 node:* 与 node 内置包 | 高 |
| src/services/sandbox-runtime.ts:61 | TEST | smoke 脚本 | "必须返回的结构" | 新增 tests/ 用例 | 中 |
| src/services/scheduled-task-types.ts:30 | TEST | 测试（preferences-apply:164、controlled-save:173/194） | 格式偏好非强制已有用例 | 保留一句 | 高 |
| src/services/screen-scheme.ts:1 | LINT | 无 | 前缀 "选股" 在 src/services 与 apps/portal/src/lib/screen-scheme.ts 各定义一份；注释指向的 automation-templates.ts 已不是定义处，runScheduledAgentTask 已无此名导出 | 加"两处 SCREEN_TASK_NAME_PREFIX 相等"规则；修正注释 | 高 |
| src/services/screen-scheme.ts:27 | TEST | 测试（screen-scheme:30） | 回落 scheduled-read 已有用例 | 保留一句 | 高 |
| src/services/screen-scheme.ts:79 | TEST | 测试（screen-scheme:59） | 空清单禁止补位已有用例 | 保留一句 | 高 |
| src/services/screen-scheme.ts:157 | TEST | 无 | 策略正文注入未见直接断言 | 新增用例 | 中 |
| src/services/script-indicator-engine.ts:158 | KEEP | smoke | IIFE 隔离作用域的原因非显然 | 保留 | 中 |
| src/services/source-telemetry.ts:272 | KEEP | 运行时 | setter 注入是为解循环依赖 | 保留一句 | 中 |
| src/services/task-execution.ts:61 | TEST | 测试（task-execution:69/92） | 退避语义已有用例 | 压成一句 | 高 |
| src/services/task-execution.ts:86 | DEL-COMMENT | 代码 | 复述 throw | 删除 | 高 |
| src/services/thinking-depth-router.ts:3 | MOVE | 测试（thinking-depth-router ×9） | 第一段是"裁判模型+规则集"的设计理由（KEEP），后半段是 max 裁撤流水 | 保留设计理由；max 裁撤迁 docs/model-routing-and-context-governance-roadmap.md（:31 已有） | 高 |
| src/services/thinking-depth-router.ts:56 | DEL-CODE | 代码（runner:791 守卫） | 规则集里"update/create 一律 low"的最高优先级条款不可达：runner 对 update/create 任务不调用裁判 | 删除该条款；T-396 叙述删除 | 中 |
| src/services/trace-payload-retention.ts:3 | TEST | 测试（t-459:160） | 只删载荷已有用例 | 压成一句 | 高 |
| src/services/user-assets.ts:133 | DEL-COMMENT | 代码 | 所有格式上限都是 USER_ASSET_MAX_BYTES，yaml/jsonl 并无特殊之处 | 删除 | 高 |
| src/services/user-assets.ts:146 | LINT | 无 | docx MIME 在 attachment-store.ts、mineru-parse.ts、user-assets.ts、portal attachment-policy.ts 各写一遍 | 抽成共享常量，或加"四处字面量相等"规则 | 高 |
| src/services/user-assets.ts:166 | TEST | 测试（agent-space-portal-actions:179 仅覆盖显式查询） | 默认隐藏 skill/method 内容 | 新增"默认列表不含两类"用例 | 中 |
| src/services/user-assets.ts:186 | KEEP | 代码 | 报告归组是产品裁决 | 保留 | 中 |
| src/services/user-assets.ts:307 | TEST | 测试（user-assets:548/562） | 锁前快路径 + 锁内复查已有并发用例 | 压成一句 | 高 |
| src/services/user-assets.ts:316 | TEST | 测试（user-assets:562） | 同上 | 压成一句 | 高 |
| src/services/user-assets.ts:656 | TEST | 测试（T-317 用例） | fileName 自愈已有用例 | 保留一句 | 高 |
| src/services/user-preferences.ts:71 | TEST | 测试（preferences-apply:164） | 格式枚举语义 | 压成两句 | 高 |
| src/services/user-preferences.ts:120 | TEST | 无 | 不可读回退 html 未见断言 | 新增用例 | 中 |
| src/services/user-preferences.ts:278 | TEST | 测试（preferences-apply:164） | 归一化已有用例 | 保留一句 | 高 |
| src/services/watch-rules.ts:498 | TEST | 测试（rule-price-facts:177） | 6 位代码校验已有用例 | 保留一句 | 高 |
| src/services/watch-rules.ts:516 | TEST | 测试（watch-rules-deprecation:69） | 退役规则禁建已有用例；"彻底删除留 WP8"已过期（WP8 已执行） | 删括号内的 WP8 流水 | 高 |
| src/services/watch-rules.ts:550 | TEST | 测试（rule-price-facts:91-134） | 不可用不触发已有用例 | 保留一句 | 高 |
| src/services/watch-rules.ts:995 | TYPE | 无（且改变语义） | 未知/退役 ruleType 被静默归一为 price_cross，残留行会按价格规则求值；params.ruleType 还能覆盖行上的 indicatorKey | 反序列化返回判别联合（retired 行跳过），不再默认 price_cross；新增残留行用例 | 中 |
| src/services/watch-rules.ts:1099 | DEL-COMMENT | 代码 | 复述 return "P1" | 删除 | 高 |
| src/services/weixin-delivery.ts:19 | TEST | 测试（qq-automation-delivery:124） | 分片续发已有用例 | 与 push-queue.ts:44 合并为一处文档 | 高 |
| src/services/weixin-delivery.ts:97 | TEST | 测试（push-queue-concurrency:121/142） | 仅恢复未过期 job 已有用例；source 列表与 push-queue.ts:60 DEFERABLE_SOURCES 重复 | 保留一句；抽共享常量 | 高 |

### 2. 可落成 lint 规则的约束

仓库没有 ESLint（根目录无 eslint 配置），现有静态门禁是 `npm run check:agent-context`、`test:boundary` 和若干读源码做正则的测试。下列规则建议落成一个统一的源码检查脚本（例如 `scripts/check-source-constraints.mjs`），并入 `npm run verify`。

| # | 规则 | 覆盖文件/模块 | 依据的注释位置 |
|---|---|---|---|
| L1 | `AUTO_MODEL_CHAIN` 与 `IMAGE_AUTO_MODEL_CHAIN` 的 model 不得出现在 `DISABLED_MODELS` | src/services/model-health.ts | model-health.ts:91 |
| L2 | 两条自动链的每个 model 必须同时出现在 `MODEL_DESCRIPTIONS` 与 `MODEL_PRICING`；`MODEL_ALIASES` 的每个 value 必须是 `MODEL_PRICING` 的 model | src/services/model-health.ts、model-pricing.ts | model-health.ts:101、model-pricing.ts:142 |
| L3 | 以 src/services/sandbox-runtime.ts 为根的传递导入图（含 type-only）禁止出现 `node:*`、`fs`、`path`、`process`、`child_process` 等内置模块 | sandbox-runtime.ts 及其依赖 | sandbox-runtime.ts:1 |
| L4 | `src/services/screen-scheme.ts` 与 `apps/portal/src/lib/screen-scheme.ts` 的 `SCREEN_TASK_NAME_PREFIX` 字面量必须相等（或改为共享常量后删除规则） | runtime + portal | screen-scheme.ts:1 |
| L5 | docx 的 MIME 字面量只允许出现一处（附件库、资产库、MinerU、Portal 策略共同引用） | src/lib/attachment-store.ts、src/services/user-assets.ts、src/services/mineru-parse.ts、apps/portal/src/lib/attachment-policy.ts | user-assets.ts:146 |
| L6 | 可挂起来源集合只允许一处定义；`resumeAwaitingWeixinDeliveries` 与 push-queue 必须引用同一常量 | src/services/push-queue.ts、weixin-delivery.ts | weixin-delivery.ts:97、push-queue.ts:58 |
| L7 | `src/services/rule-expression.ts` 及其调用方禁止 `eval(`、`new Function(`、`vm.Script` | rule-expression.ts、composite-indicator-engine.ts | rule-expression.ts:1 |
| L8 | 若不采用类型方案：`GENERIC_AUTOMATION_ATTEMPT_TIMEOUT_MS === INTERNAL_AUTOMATION_ATTEMPT_TIMEOUT_MS`、`GENERIC_AUTOMATION_MAX_TOOL_CALLS === INTERNAL_AUTOMATION_MAX_STEPS`、`attempt + fallback + commit ≤ DEFAULT_AUTOMATION_RUN_LEASE_MS` | generic-automation-runner.ts、runtime/agent.ts、automation-tasks.ts | generic-automation-runner.ts:197 |
| L9 | `src/services/run-diagnostic.ts` 禁止直接调用 `inArray(...)`，只能经 `whereInIds` 辅助函数（若保留类型方案则不需要） | run-diagnostic.ts | run-diagnostic.ts:125 |
| L10 | 测试文件禁止用 `readFileSync` + `includes("…")` 断言源码字符串（现有 automation-generic-tasks.test.ts:134/1699/1728 属此类，它把注释文字变成了测试对象） | tests/ | generic-automation-runner.ts:783、778 |

说明：L8、L9 在表里归为 TYPE（用单一来源或辅助函数签名承担），lint 是次选方案。

### 3. 可删除的代码

| # | 位置 | 删除范围 | 证据 | 风险 |
|---|---|---|---|---|
| D1 | src/services/generic-automation-runner.ts:88-90、365、370、576、636；src/services/automation-runner.ts:35、184、191、210、224 | `GenericAutomationRunResult.conversationId` / `AutomationRunResult.conversationId` 与两处 `const conversationId = undefined` | grep `conversationId` in generic-automation-runner：非 claim 分支恒为 undefined；tests/automation-tasks.test.ts:477/498/522/563 断言恒为 undefined；唯一调用方 automation-runner.ts:157 原样返回；无消费者读取该字段 | 低。`365` 行的 `run.conversationId \|\| undefined` 理论上可返回历史行的值，删字段前确认无人读 |
| D2 | src/services/onboarding-bootstrap.ts:95-96、132 | `frameworksSeeded` 字段 | grep `frameworksSeeded` 于 src、apps/portal/src、tests、scripts：仅定义与赋值两处 | 无 |
| D3 | src/services/model-health.ts:62-66、358 | `AutoChainEntry.imageTier` / `textOnly` 与对应过滤条件 | grep `imageTier\|textOnly` 全仓库：只有 358 行过滤器读取，没有任何 entry 设置 | 无 |
| D4 | src/services/model-health.ts:88、96 | 两条自动链里的 `doubao-seed-2-1-turbo-260628` 条目 | 该模型在 `DISABLED_MODELS`（:73），`resolveAutoModel` :360 过滤禁用模型，条目永不可选；model-health-routing.test.ts 未断言链内包含它 | 低。docs/screen-current-flow.md:25 仍把它写成回落模型，需同步改文档 |
| D5 | src/services/conversation-log.ts:226-232 | `metadata_json` 写入的 try/catch | 前提：把 `ensureColumn(conversation_messages, metadata_json)` 移入 src/db/index.ts（:1223 已有同类 ensureColumn）。Portal 与 runtime 同库（apps/portal/src/lib/db/schema.ts:174-176），列不是"Portal 私有"而是跨进程共享 | 中。移列归属属于 schema 变更，需确认纯 runtime 库（测试库、service-tools 进程）都走 initDb |
| D6 | src/services/thinking-depth-router.ts:66（`THINKING_DEPTH_AUTOMATION_RULES` 的"最高优先级条款"） | prompt 中 update/create 一律 low 的条款 | generic-automation-runner.ts:791 对 update/create 任务直接给 low、不调用裁判；runner 是 `mode:"automation"` 的唯一调用方（grep `classifyThinkingDepth`） | 低。保留也无害，但会让规则集读者误以为裁判还负责契约任务 |
| D7 | src/services/conversation-artifacts.ts:1443-1444 | 循环内 `deletedAt` 与 `source` 复查 | SQL WHERE（:1416-1420）已含 `deleted_at IS NULL` 与 `source IN (...)` | 低。防御性复查，删除后列表行为不变 |
| D8 | src/services/watch-rules.ts `priorityFromSeverity(severity, _ruleType)`、`scheduleForRule(_ruleType)` | 未使用的 `_ruleType` 参数；`scheduleForRule` 恒返回 "intraday" | 函数体内未引用该参数（tsconfig 未开 noUnusedParameters） | 无 |
| D9 | src/runtime/agent.ts:317-321（块外，与 thinking-depth-router 注释相关） | `hint.depth === "max"` 降档分支 | `_thinkingDepthHint` 只由 runner :919 写入，类型是 `"low" \| "high"`，context 不持久化，不存在 max 残值 | 低 |

未列入（证据不足，见 §5）：indicator-acknowledgement.ts 整个模块、`scheduled-screen` 会话种类、conversation_artifacts 的 NULL 列容忍分支、model-pricing 的退役条目与旧 ID 别名。

### 4. 误判

被关键词启发式分进来，但既不是绕行/辩解也不是裁决/禁令，只是普通的字段或模块文档：

- src/services/rule-price-facts.ts:23、:29、:21
- src/services/review-contract.ts:37
- src/services/review-methods.ts:1
- src/services/review-import.ts:1
- src/services/review-table.ts:5
- src/services/push-queue.ts:44
- src/services/weixin-delivery.ts:19
- src/services/mineru-parse.ts:1、:150
- src/services/sandbox-runtime.ts:61
- src/services/conversation-turns.ts:3
- src/services/source-telemetry.ts:272
- src/services/model-pricing.ts:98、:103、:118、:121、:127、:131
- src/services/script-indicator-engine.ts:158

### 5. 需要用户裁决

| # | 问题 | 推荐答案 |
|---|---|---|
| Q1 | **预置复盘任务仍然 delivery=none。** src/services/presets.ts:190 给日/周/月复盘任务写 `delivery: {mode:"none"}`，而 `deliverResult`（generic-automation-runner.ts:1417）见 none 即 not_requested。这正是 2026-09-11 复盘推送断供的根因（docs/release-record-20260911-0824e856.md），当时只用脚本修了存量 8 个任务，创建路径没改；此后每个走向导的新用户都会复现。注释原文"reviews publish through reviews.save, so their task-level delivery stays none"就是当年的错误认知。 | 采纳修复：预置复盘任务改为 `wechat_summary` + validityMinutes（日 780 / 周 2880 / 月 4320，对齐 scheduled-message-policy），加测试。另需查生产库里 2026-09-11 之后创建的复盘任务 delivery_json。我无法读生产库，"新用户会复现"是读代码得出的结论。 |
| Q2 | **L3 告知协议门禁没有接线。** indicator-acknowledgement.ts 的 `validateAcknowledgement` 在 src 内零调用，只有 smoke 脚本；真实路径只有 composite-indicator-engine.ts:379 往 notes 里加"不应被主链路采用"。注释引用的 `.codex/skills/invest-agent-indicator-creation/SKILL.md` 不存在。 | 在加载/求值入口强制：未签告知协议的 experimental 指标直接拒绝求值（抛错），并加测试；若确认不再需要该模块则连同 smoke 脚本删除，docs/composite-indicator-system.md:13 同步。 |
| Q3 | **思考深度裁判在自动化非契约任务上会调用已停用的模型。** runner :793 对 output.mode 为 none/agent 的任务无条件调用 `classifyThinkingDepth`，裁判模型固定为 glm-5.3-flash（已在 DISABLED_MODELS，owner 2026-12-03 余额不足）。交互轮有 `selectedModel === "glm-5.3-flash"` 的门（agent.ts:307），自动化轮没有。model-health.ts 头注"glm 出链后二者休眠"对自动化轮不成立：每次运行都会向停用模型发一次请求，失败后 fail-open low。 | 在 `classifyThinkingDepth` 入口加 `isModelDisabled(THINKING_ROUTER_MODEL)` 短路（直接返回 low），加测试。是否要恢复 glm 另议。 |
| Q4 | **conversation_artifacts 的 NULL 列容忍是否还在服务真实数据。** 列表 SQL 与循环都放行 `retention_class IS NULL / visibility IS NULL`（注释称 rollout window）。当前所有写入路径都分类，`backfillArtifactRetentionClassification` 可补齐存量。 | 生产库跑 `SELECT COUNT(*) FROM conversation_artifacts WHERE retention_class IS NULL OR visibility IS NULL`；为 0 则执行一次 backfill 后删除 4 处 NULL 分支，并给 drizzle schema 加 NOT NULL。非 0 则先查为何 backfill 没跑。 |
| Q5 | **reducer 的 authoritativeRefs 注释与代码矛盾，可能对应一个当前失败的测试。** 注释（reducer:74-75）说 refs 由"未来适配器"提供；但主路径 reducer:156 把模型输出的 refs 原样写入 state；tests/conversation-working-state-store.test.ts:168-207 喂入一个合法的 `fabricated-ref` 并断言落库后 `authoritativeRefs` 为空。按我读到的代码路径，这个断言不成立；我没有运行测试，不能确认。 | 先跑该测试。若失败：确认契约应为"reducer 永不产出权威引用"，把 reducer:156 改为 `authoritativeRefs: []`，删 prompt:105 的"normally empty unless…"；若通过：说明另有清洗点，请指出位置。 |
| Q6 | **退役类型的规则被静默当成 price_cross。** watch-rules.ts:991-996 把任何未知 ruleType 归一为 price_cross，残留的 volume_ratio/near_plan_level 行会按价格规则求值（params 里没有 operator/value）。 | 反序列化返回 `{kind:"retired"}` 并在巡检循环跳过；加残留行用例。是否清库里的残留行由你定。 |
| Q7 | **model-pricing 的退役条目与旧 ID 别名是否还需要。** qwen3.7-flash、qwen3.8-flash（现已停用）、doubao lite（从未入链）、9 个 DeepSeek 旧 ID、glm-5.3-flash-max 都只为"历史 trace 重算"保留。头部注释还说"换内核前的历史成本数据已归档清空"，两者相互矛盾。 | 库里按 model 统计 agent_traces 行数；零行的条目删除。 |
| Q8 | **model-pricing 头部的记账口径哪句是真的。** 头注写"USD→CNY = 6.75，GPT 按美元价 × 汇率换算"、"terra $2/$12"；代码是 `GATEWAY_USD_RELAY_RATE`（默认 0.4，美元数值 1:1 当人民币基数再打折）、terra 为 usd(2.5, 15)。 | 以代码为准重写头注；若 6.75 才是现行口径则是代码错了，需另行处理。 |
| Q9 | **`scheduled-screen` 会话种类在生产路径上是否可达。** screen-scheme.ts 头注说它只对"走 runScheduledAgentTask 的类型化任务"有意义，而该函数唯一的外部入口是 `runScheduledAgentTaskForTest`（仅测试调用）；选股方案是 generic 任务，走 `interactive`。头注自己承认了这一点。 | 若确认选股不需要独立会话种类，删除 `scheduled-screen`、`scheduledExternalSessionKindForTask` 及 mcp 注册项里的对应 sessionKinds（screen-scheme.test.ts:30 需同步）；若近期打算启用，在头注写明"当前仅测试入口可达"。 |
| Q10 | **`metadata_json` 列归属。** runtime 写 Portal 建的列并用 try/catch 兜底（D5）。 | 采纳 D5：列由 runtime schema 负责 ensure，Portal 的 ensureColumn 保留为幂等重复。 |

