# 代码分层治理（第 1–5 层，2026-12-08 起）

业务瘦身（第 0 层）见 [business-slimming-2026-12-08.md](business-slimming-2026-12-08.md)。本文件记录之后各层的做法与结果，按 Lauren Tan《All Code Is Slop》的倒金字塔顺序：代码 → 类型与静态检查 → 验证 → 散文 → 人工评审，精力自上而下递减。

原则：每次纠正尽量落成确定性检查（编译选项、lint 规则、测试），或者直接消除那段代码；一次性脚本用完即删，不留在仓库里。

## 第 1 层 代码

### 步骤 1：清孤儿导出、死声明、未使用变量（已完成）

起点：`src/` 65,726 行，`apps/portal/src/` 30,469 行。

做法：

1. 全仓文本检索每个导出符号的引用。文件内自用、外部零引用的导出去掉 `export`（约 540 处），缩小模块对外面；完全零引用的声明直接删除。
2. 在 `tsconfig.json` 与 `apps/portal/tsconfig.json` 打开 `noUnusedLocals`、`noUnusedParameters`，让编译器持续报告未使用的局部声明、导入和参数，然后按诊断逐条处理：
   - 未使用的导入、函数、类型、常量删除；
   - 未使用但初值是调用的变量，保留调用、去掉绑定（调用可能有校验或副作用）；
   - 未使用的参数改名加 `_` 前缀，保持签名位置。

结果：169 个文件，+482 / −2,415 行；`src/` −1,856 行，`apps/portal/src/` −359 行。两个 tsconfig 从此带未使用检查，lint 基线里 `no-unused-vars` 从 128 处降到 39 处，剩余都在测试与脚本里，归第 2 层。

`apps/portal/tsconfig.json` 去掉了已弃用的 `baseUrl` 和 `ignoreDeprecations`：路径映射 `"@/*": ["./src/*"]` 不依赖 `baseUrl`；根目录的 TypeScript 6 与 Next 自带的 TypeScript 5 对 `ignoreDeprecations` 接受的值不一致，留着会让其中一方的类型检查直接失效。

过程中的一次失误，留作提醒：第 1 步的脚本把 Next 页面的 `export default function XxxPage()` 当作“名字没人引用的导出”，删掉了 24 个页面和布局文件。类型检查发现不了（要 Next 构建才暴露），是 lint 先报出来才恢复的。框架按约定消费的导出不能靠名字检索判断死活。

### 步骤 2：拆大文件（已完成，门槛 2,000 行）

做法：一次性脚本（TypeScript 语法树）给顶层声明建引用图、沿引用求闭包分组；原文件保留为入口并转出原有导出，调用方零改动。拆完核对等价性，脚本即删。

| 原文件 | 原行数 | 拆分后 |
| --- | --- | --- |
| `src/mcp/service-tools-core.ts` | 4,255 | 入口 165 行 + `src/mcp/service-tools/` 19 个模块 |
| `apps/portal/src/components/automation/AutomationWorkspace.tsx` | 3,080 | 入口 101 行 + `workspace/` 15 个模块 |
| `src/services/automation-tasks.ts` | 2,814 | 入口 11 行 + `src/services/automation-tasks/` 11 个模块 |
| `src/portal/connector.ts` | 2,164 | 入口 29 行 + `src/portal/connector/` 16 个模块 |
| `src/routes/platform.ts` | 2,042 | 入口 86 行（鉴权钩子）+ `src/routes/platform/` 10 个模块 |
| `src/db/index.ts` | 1,976 | 入口 158 行（`initDb` 编排）+ `src/db/` 8 个模块（含 `migrations/` 4 个） |

拆分后新模块最大 702 行（`schema-sql.ts` 是一段建表 SQL 字面量，993 行）。每个目录配一条分层测试：模块只能从同层或更底层导入、不得引用入口，入口只做转出或分派。

等价性怎么证明的（各拆分提交的“测试证据”有完整记录）：

- 声明逐条核对：原文件的顶层声明在拆分产物中逐字存在（忽略导入与转出语句）。
- 路由：用语法树抽取拆分前后的路由注册，34 条路由 + 1 个钩子零差异。
- 界面：自动化工作台用浏览器巡检 49 步（自动化接口在网络层喂固定数据），拆分前后 48 份无障碍树逐字节一致、截图无超容忍差异。
- 数据库：新旧代码分别初始化同一份输入库，导出全部表、列、外键、索引、迁移登记与种子数据比对；再对补列、种子、迁移建表做变异，确认测试报得出不一致。
- 每次拆分后 `npm run verify` 与 Portal 的类型检查、测试、构建全部通过。

脚本留下过两类排版瑕疵（`export` 与声明分离、文档注释粘连到上一段代码），已修正并同样用语法树规范化证明只动了空白与 `export` 位置。教训：生成代码的脚本要把“排版不变”当成等价性的一部分，从第一次就验证。

有意不拆：`apps/portal/src/components/chat/ChatShell.tsx`（1,574 行）。它不是多个职责堆在一起，而是一个 1,335 行的组件函数，含 88 处 Hook 调用。拆它要改状态归属，是设计级重构，需要交互式验证，单独立项。

下一档候选（1,400–1,800 行，是否继续由用户决定）：

- `src/services/conversation-artifacts.ts` 1,812 行
- `src/services/agent-space/portal-actions.ts` 1,506 行
- `src/services/generic-automation-runner.ts` 1,466 行
- `src/db/schema.ts` 1,421 行（全是表定义）
- `src/services/conversation-log.ts` 1,389 行

除上面列出的和 `ChatShell.tsx` 外，其余文件都不超过 1,200 行。

### 步骤 3：消重复模式（已完成）

做法：按“同名函数多处定义”和“函数体相同”扫描全仓，逐对判断是同一条规则还是只是长得像。只有行为完全相同的才合并；行为不同的保留并记录。

已合并：

- 后端 `isWithin`（目标路径是否落在某根目录下）6 份 → `src/lib/safe-path.ts`。其中 5 份不含根目录本身、1 份含，按行为分成 `isStrictDescendantPath` 与 `isSelfOrDescendantPath` 两个名字，17 处调用。
- Portal `formatBytes` 3 份、`extensionLabel` 3 份 → `components/chat/media-helpers.ts`。
- Portal `formatTime` 5 份 → `lib/format.ts`。待办页与任务详情面板的 3 份只截取 ISO 串，回测页与选股页的 2 份按浏览器时区换算；合并时先保留各自的行为，随后在“遗留问题处理”里统一为北京时间。
- Portal `withTimeout` 4 份 → `lib/with-timeout.ts`，超时提示语里的名词改为参数，文案不变。

行为不同、不是重复、保留：`AssetLibraryShell` 的 `formatBytes`（数字与单位之间带空格）、`DecisionHome` 的 `formatTime`（只显示时分）、首页与自动化页各自的相对时间（口径不同）、3 份 `readError`（兜底文案各不相同）、Portal 与后端互为镜像的协议类型、mock 夹具、一行工具（`nowIso`、`sleep`）。

成对的相似组件，合并需要界面验证，建议单独立项：`ChangePasswordCard` 与 `ChangePasswordModal`；`QqBindingPanel` 与 `WechatBindingPanel`（及 `api/qq/binding` 与 `api/wechat/binding`）；自动化的“暂停”与“立即运行”两条路由；运行记录与任务两个列表的筛选面板；`ImageLightbox` 与消息气泡里的 `InlineSvgLightbox`。

等价性：Portal 这批改到了 11 个文件，用浏览器做改动前后对比（固定时钟，接口在网络层喂固定数据；暂存改动跑旧代码，恢复后再跑新代码）。聊天（会话、附件、产物卡片与预览）、输入区附件、待办、回测、选股、首页、复盘共 24 步冒烟，21 个检查点无障碍树逐字节一致、截图逐像素一致，其中三个页面走了“请求 15 秒不回”的路径，超时提示语一致；自动化页 49 步巡检 48 个检查点无障碍树全部一致，截图差异与同一份代码跑两遍的抖动同量级。后端部分由 `tests/safe-path.test.ts` 固定两种边界行为。

治理中发现、已处理的存量问题（第 1 层收尾后，提交 35e13da、ac391ba）：

- 待办页与任务详情面板直接截取 UTC 的 ISO 串，显示的是 UTC 时间（巡检里早上 7:33 的运行显示成前一天 23:33）。处理：`lib/format.ts` 定为 Portal 显示时间的统一口径，全部按北京时间换算；待办、任务详情、自动化页、首页、回测、选股都已改用。文件页、策略页、聊天时间线等仍按浏览器时区显示，留给后续界面整理。
- 首页问候语与日期由服务端和客户端各自按时钟算，跨时区或跨时段水合时不一致。处理：与上面同一条口径，按北京时间算。
- `PortalNav` 分组列表缺 `key`。处理：补上。

治理中发现、未修的存量问题：

- `TaskListView`、`RunListView` 共 7 处 `react-hooks/exhaustive-deps`，靠 lint 基线压着；`TaskDetailPanel` 有渲染期间更新其他组件的 React 警告。
- 本地开发的 mock 连接器不支持 automation.*、attention.list、preference.get，请求会挂到超时，页面轮询会占满浏览器连接。
- `npm run verify` 会改动仓库里的 `data/test.db`；`src/db/migrations/legacy.ts` 里重复了基础建表已有的建表语句（幂等，无害）。

第 1 层结束时：`src/` 64,100 行，`apps/portal/src/` 30,520 行；分支 `chore/business-slimming-b`，未合并、未发布。

## 第 2 层 类型与静态检查（待开始）

现状：lint 基线 366 处 / 82 个文件，其中 `no-explicit-any` 303 处（45 个文件）、`no-unused-vars` 39 处、`react-hooks/exhaustive-deps` 16 处、其他 8 处；按位置分，源码 116 处，测试与脚本 250 处。两个 `tsconfig` 已带未使用检查（步骤 1 打开），未开 `noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`。

## 第 3 层 验证（待开始）

## 第 4 层 散文（待开始）

## 第 5 层 人工评审（待开始）
