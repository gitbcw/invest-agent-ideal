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

## 第 2 层 类型与静态检查（核心部分已完成，2026-12-09）

起点：lint 基线 366 处 / 82 个文件，其中 `no-explicit-any` 303 处（45 个文件）、`no-unused-vars` 39 处、`react-hooks/exhaustive-deps` 16 处、其他 8 处；按位置分，源码 116 处，测试与脚本 250 处。测试与脚本不在类型检查里；两个 `tsconfig` 已带未使用检查，未开 `noUncheckedIndexedAccess`。

### 先看业界怎么做

查证时间 2026-12-09，以官方文档与仓库现状为准：

- TypeScript 6.0 的 `strict` 不含 `noUncheckedIndexedAccess` 与 `exactOptionalPropertyTypes`，但 `tsc --init` 生成的模板默认打开这两项；6.0 起不再自动引入 `@types/*`，需要显式声明（Microsoft/TypeScript 6.0 发布说明与 `tsc --init` 模板）。
- typescript-eslint 的类型感知规则耗时约等于一次类型检查；它建议开，且没有任何 lint 规则能替代上面两个编译选项（typescript-eslint 文档《Linting with Type Information》与各规则页）。
- ESLint 10 的抑制基线（`eslint-suppressions.json`）按文件、规则计数：基线建一次之后只收紧（`--prune-suppressions`）；`--suppress-all` 会把当前违规全部吸收（ESLint 文档《Bulk Suppressions》）。
- eslint-plugin-react-hooks 的推荐配置包含三条编译器规则（`purity`、`refs`、`set-state-in-effect`），不开 React Compiler 也能用；Next 16 的 React Compiler 默认关闭（eslint-plugin-react-hooks README、Next.js 文档《React Compiler》）。
- 给 Agent 用的检查必须是能返回通过或失败的命令，长时程任务要有外部的客观信号（Anthropic《Claude Code best practices》、OpenAI《Harness engineering》）。

结论：编译选项从严，能开的都开；lint 分两类——存量能清零的开了就零容忍，存量很大的按棘轮方式开（存量入基线、只减不增）。

### 步骤与结果

| 步骤 | 做法 | 结果 | 提交 |
| --- | --- | --- | --- |
| 1. 测试与脚本纳入类型检查 | 新建 `tests/tsconfig.json`（模块解析按 tsx 实际运行的 Bundler 方式，沿用生产的 Node16 会多出 100 多个假错误）；`npm run typecheck` 跑两个配置；根配置显式声明 `"types": ["node"]` | 222 处既有类型错误清零，用例数不变 | 05a6b39、d46bd7f |
| 2. 零成本选项 | `noImplicitOverride`、`noImplicitReturns`、`noFallthroughCasesInSwitch` | 打开即零错误 | 9a4f989 |
| 3. 前端 Hook | 补 16 处依赖；两份相同的弹层 Hook 合并；开 `react-hooks/purity`、`react-hooks/refs` | 基线里 16 处 `exhaustive-deps` 清零 | b048064、decc2f0 |
| 4. “取索引必须判空” | `noUncheckedIndexedAccess`：先前端 134 处，再后端源码、测试与脚本 568 处 | 702 处清零 | 32e5646、82f2ff8 |
| 5. 数据库连接对象 | `sqlite` 由 `any` 改为 `Database` 类型 | 暴露 42 处，清零 | 2a3c190 |
| 6. 生产代码显式 `any` | 94 处按数据的真实来路换成真实类型：HTTP 层用 `FastifyRequest` / `FastifyReply`，连接器负载用 `unknown` 加类型守卫，SQL 结果补行类型 | `src/` 显式 `any` 为 0 | c1bd0db |
| 7. 类型感知规则（零容忍） | 开 `await-thenable`、`no-misused-promises`、`no-redundant-type-constituents`、`restrict-template-expressions`、`unbound-method`；生产代码另开 `no-floating-promises`，测试改查“不等待结果的异步断言” | 存量 51 处逐条处理后清零；全仓 lint 约 20 秒 | cc547f8 |
| 8. 类型感知规则（棘轮） | 开 `no-unsafe-*` 一族、`no-base-to-string`、`react-hooks/set-state-in-effect`，只对生产代码生效 | 存量 436 处记入基线，只减不增 | c516390 |

第 7、8 步开规则前都先绕过基线量过全仓命中。生产代码里的 436 处棘轮存量分布：`no-unsafe-assignment` 95、`no-unsafe-member-access` 84、`no-base-to-string` 153、`react-hooks/set-state-in-effect` 45、`no-unsafe-return` 30、`no-unsafe-argument` 24、`no-unsafe-call` 5。

### 结果

- 编译选项：后端、测试、Portal 三处均为 `strict` + `noUncheckedIndexedAccess` + 未使用检查 + `noImplicitOverride` / `noImplicitReturns` / `noFallthroughCasesInSwitch`。
- 取巧手段（后端源码）：显式 `any` 94 → 0，`as any` 20 → 0，`as unknown as` 27 → 26，非空断言 148 → 144；没有新增 `@ts-ignore`、`eslint-disable`。
- lint：零容忍规则在生产代码、脚本上为零；`src/` 在不开任何豁免的情况下为零。基线 640 条 = 生产代码的棘轮存量 436 + 测试代码 204（显式 `any` 201）。
- 棘轮验证过：新增一处 `String(普通对象)`、一处 `JSON.parse` 结果直接取字段、一处 effect 里 `setState`，`npm run lint` 都会失败。

### 顺带修掉的真实缺陷

类型变严之后暴露出来、逐一核实过的：

- 微信号换绑到专属项目时，归档旧会话的逻辑自 10 月引入以来从未成功执行：先把数据库连接对象当函数调用，修掉后又在消息表的外键上失败。现在归档可用，有回归测试（9fda5e1）。
- QQ 网关收到字面量 `null` 的帧、Portal 连接器收到非对象的 JSON 帧，都会让进程退出；Portal 中继的消息监听器在处理出错时同样会让进程退出。现在丢弃或回错误信封（384303d、20d468a、cc547f8）。
- 平台「推送运行」视图从不按运行 ID 关联任务、轨迹与推送，一律落到时间邻近并可能连错；带来源运行 ID 的推送与所属轨迹被拆成两行。现在按契约关联，有回归测试（e6077d0）。
- 持仓变更返回的修订号与落库的修订号是两次取时，跨毫秒时差 1 毫秒，用户下一次变更会被误判为“持仓已被修改”。现在返回落库的那一个（b34d26a）。
- 偏好工具里一段自迁移以来永不执行的分支（及其唯一实现）删除（fa50b50）。
- 清“取索引必须判空”时修掉的：K 线为空时输出 NaN 量比却照常给出结论、把 `status: undefined` 写进结果条目（82f2ff8）；随机密码可能拼进 `undefined`、空策略页面崩溃（32e5646）。

### 发现、未修或待决定

- 微信改绑归档只改了会话表与消息表；其余 14 张带会话 ID 的表（产物、附件、追踪记录等）仍指向旧 ID，归档后的旧会话在网页端可能看不到原来的附件与产物。属于功能设计问题，待决定是否补。
- 上面这段逻辑在生产上存在了两个月，是否真的触发过需要查生产日志。
- 平台合作方概览读告警的时间字段（`createdAt` / `timestamp` / `date`）与唯一写入方写的（`created_at`）不一致，告警数永远为 0、数据质量状态恒为 `unknown`（`src/routes/platform/partner.ts`）。写入方所在的数据源已退役，待决定这段是下线还是改读。
- 审计时间线的时间邻近兜底只按时间关联，没有限定同一用户；它只用于没有运行 ID 的旧行并带 `time_proximity` 标记。
- Portal 连接器：目录描述符没有像资产描述符那样去掉归属字段；消息的 `channel` 由浏览器自报、未校验就落库；列表筛选出错时返回的是批量动作的错误码。
- `conversation-artifacts.ts` 的发布入参缺省标题会把日报标成“月复盘”。
- 根 `tsconfig.json` 没有显式声明 `lib`，默认带 DOM 类型，`src/admin/platform-ui` 与 QQ 网关依赖它；将来显式设 `lib` 而不带 `dom` 会报错。
- 路由入参的类型只是断言（`request.params as {…}`），没有运行时校验。

### 有意不做

- `noPropertyAccessFromIndexSignature`（约 3,000 处）与 `verbatimModuleSyntax`（约 4,700 处）：纯风格约束，改动量大、查不出缺陷。
- `require-await`（329 处）、`no-unnecessary-type-assertion`（196 处）：风格规则。
- `exactOptionalPropertyTypes`（约 393 处）：更严，但收益主要是约束写法；是否开由用户决定。
- 测试代码里的显式 `any`（201 处）：不影响运行，已有基线锁住不再增长；逐条改要对清每个被测工具的返回形状，留作后续。

把带存量的代码挪到别的文件时，按文件计数的基线会对不上：对目标文件单独跑 `npx eslint <文件> --suppress-all` 再 `--prune-suppressions`，不要对全仓跑 `lint:baseline`。

第 2 层结束时：`src/` 65,065 行，`apps/portal/src/` 30,314 行，`tests/` 32,720 行；分支 `chore/business-slimming-b`，未合并、未发布。

## 第 3 层 验证（核心部分已完成，2026-12-09）

起点：177 个测试文件、932 个用例。`npm test` 共用仓库里持久的 `data/test.db`，多数测试不隔离 Mastra 项目目录。测试有没有真的在断言、有没有顺序依赖和不稳定，都没有量过。

### 先看业界怎么做

查证时间 2026-12-09，以官方文档与仓库现状为准：

- 测试彼此隔离、每次全新环境。Node 的测试运行器默认每个测试文件一个子进程；临时目录与状态随建随删是各测试框架的通行做法。
- 不稳定测试靠重复运行识别。单次全绿说明不了问题，要重复跑，还要逐个文件单独跑。
- 覆盖率看两件事：行与分支覆盖（Node 内置的 `--experimental-test-coverage`，或 c8），以及从未被执行的文件（c8 的 `--all`）。
- 测试有没有真的在断言，用变异验证。StrykerJS 文档把成本控制列为头等问题：`mutate` 限定范围，`coverageAnalysis: perTest`（默认）只跑覆盖到该变异的测试，`disableBail` 关掉提前退出会变慢，`ignoreStatic` 跳过只在加载时生效的变异，`incremental` 复用上次结果。它的报告把杀死率分成两个：全部变异里的，和只算被测试执行到的变异里的——后者才是测试强度的指标。node:test 可以经 `@stryker-mutator/tap-runner` 接入。

结论：隔离、重复运行、逐个运行、覆盖率都落成可重复的命令；变异只对关键模块做一次定向验证，不常态化。

### 步骤与结果

| 步骤 | 做法 | 结果 | 提交 |
| --- | --- | --- | --- |
| 1. 测试隔离 | 运行器给每次运行一套全新的临时根；测试环境不隔离即报错 | 测试不再写仓库的 `data/` 与系统临时目录；换成每次全新的库后全量照样 932/932 | b2f4ea5 |
| 2. 空转通过的测试 | 静态检查对测试代码开启“没有处理的 Promise”，按来源排除 node:test 自身的调用 | 8 处未等待的异步准备代码修掉；探针确认规则生效且不误报 | a12c81b |
| 3. 顺序依赖 | 177 个文件逐个在全新环境里单独运行 | 177/177 通过，用例合计 932，与全量一致 | — |
| 4. 不稳定测试 | 后端全量重复 10 次；Portal 重复 8 次并逐个文件单独运行 | 后端每次 932/932（102–107 秒），Portal 每次 134/134；最慢的用例约 4.1 秒，10 次之间只差 2% | — |
| 5. 没有断言的用例、被跳过的用例 | 语法树扫描 1,062 个用例的测试体 | 测试体里没有断言的 3 个，都是经辅助函数或子进程断言的；显式跳过 0 个 | — |
| 6. 默认范围外的测试 | 运行器递归收集测试文件 | `tests/capabilities/` 下 2 个从未进过默认范围的文件纳入 | 6e8fb83 |
| 7. 覆盖率 | Node 内置的覆盖率统计跑一次全量；另算从测试文件出发的 import 可达性 | 后端行 84.8%、分支 76.3%；16 个文件从未被加载 | — |
| 8. 定向变异 | 33 个关键模块、1,746 处改动 | 补测试之前，被测试发现 472 处（已覆盖变异的 35%） | — |
| 9. 补测试 | 8 个文件、66 个用例，逐个用变异验证 | 9 个关键模块里被发现的变异 224 → 436（41% → 79%） | 1f882d9 |

### 覆盖率

后端（`src/` 279 个文件）：

- 263 个文件被测试加载过。行 54,466 / 64,224（84.8%），分支 12,161 / 15,933（76.3%）。
- 16 个文件从未被加载：进程入口与 MCP 标准输入输出入口 3 个（`src/index.ts`、`src/mcp/invest-agent-service-tools.ts`、`src/channels/weixin-listener-worker.ts`）；运维用的 3 个（`src/scripts/` 下 2 个、`src/lib/sqlite-ops.ts`）；界面图标 `src/admin/platform-ui/icons.ts`；只有类型的 3 个（`market-types.ts` 与两个 `contract.ts`）；只有一句转出的兼容入口 3 个（`src/mastra/` 下各 2 行）；`src/lib/console-to-stderr.ts`（把标准输出改到标准错误，供 MCP 入口使用）；以及 `src/services/sandbox-runtime.ts` 和它引用的 `chip-distribution.ts`（见“发现”）。
- 偏低的目录：`src/routes/platform` 45.2%（1,175 行没执行）、`src/scheduler` 44.7%（815 行）、`src/portal/connector` 59.5%（961 行）、`src/handlers` 52.3%（308 行）、`src/server.ts` 52.0%（281 行）。单文件最低的几个：`weixin-mobile.ts` 30.6%、`scheduler/alert-check.ts` 29.0%、`platform/instance-routes.ts` 28.5%、`platform/partner.ts` 28.4%。

Portal（`apps/portal/src` 241 个文件）：

- 52 个文件被单元测试加载过，这些文件的行覆盖 72.1%、分支 78.1%。
- 偏低的：`lib/relay/server.ts` 37.7%（中继服务，448 行没执行）、`lib/protocol/types.ts` 11.6%、`lib/db/conversations.ts` 69.6%、`components/chat/api.ts` 64.7%。
- 64 个组件（15,978 行）与 105 个页面、接口文件没有被单元测试加载，只有浏览器巡检脚本覆盖。

### 测试有没有真的在断言：定向变异

做法：

- 范围：访问控制与范围（平台账号鉴权、服务令牌、平台路由入口与登录路由、连接器服务名单、Agent 工具范围守卫），确认（登记、执行、字段契约），审计，调度，推送与通知，QQ 渠道，平台其余路由。共 33 个模块。
- 7 类改动：相等判断翻转（`===` 与 `!==` 互换）、逻辑运算符互换（`&&` 与 `||`）、边界互换（`<` 与 `<=`、`>` 与 `>=`）、去掉取反 `!`、布尔值翻转、相等判断里的字符串清空（角色名、操作名）、删掉一条校验或审计调用。
- 运行：只在导出的代码副本里改，仓库不动；每处改动只跑执行到它的测试，一变红就停；只有“有用例失败”才算被发现。
- 没有引入 StrykerJS。这次只需要对关键模块做一次定向验证，一次性脚本按同样的思路做（限定范围、只跑相关测试、提前退出），用完即删。

结果（“被发现”指至少一个测试因此失败；“没执行”指所在行没有任何测试执行，不计入发现率）：

| 模块分组 | 改动数 | 被发现 | 仍存活 | 所在行没执行 | 发现率 |
| --- | --- | --- | --- | --- | --- |
| 9 个补了测试的关键模块 | 577 | 436 | 116 | 25 | 79% |
| 平台其余路由（审计、合作方、实例等） | 589 | 30 | 312 | 247 | 9% |
| 调度器 | 204 | 20 | 94 | 90 | 18% |
| 推送与通知 | 184 | 116 | 66 | 2 | 64% |
| QQ 渠道 | 142 | 75 | 66 | 1 | 53% |
| 其他（文件审计等） | 50 | 7 | 20 | 23 | 26% |
| 合计 | 1,746 | 684 | 674 | 388 | 50% |

补测试前后（9 个关键模块）：

| 模块 | 改动数 | 之前 | 之后 | 仍存活 |
| --- | --- | --- | --- | --- |
| `mastra/tools/scope-guard.ts` | 26 | 19 | 26 | 0 |
| `portal/connector/scope.ts` | 10 | 1 | 10 | 0 |
| `routes/platform.ts` | 24 | 10 | 21 | 1 |
| `routes/platform/auth-routes.ts` | 50 | 6 | 36 | 0（14 处没执行） |
| `lib/platform-auth.ts` | 52 | 19 | 41 | 6（5 处没执行） |
| `lib/service-auth.ts` | 27 | 8 | 26 | 0（1 处没执行） |
| `lib/confirmation-contract.ts` | 128 | 56 | 125 | 3 |
| `lib/sandbox-confirmation.ts` | 51 | 27 | 48 | 3 |
| `mcp/service-tools/confirmation.ts` | 209 | 78 | 103 | 103（3 处没执行） |

补测试之前没有被发现的里面，直接关系红线的几处（都已补上）：

- 平台接口的鉴权钩子：没有身份返回 401、没有权限返回 403、首次登录须改密返回 428、审计写不进去返回 503，以及这些情况下写进审计表的行，此前没有任何测试断言。
- 确认执行：不属于当前用户、项目、实例、会话的草案一律拒绝；登记草案的那一轮不能直接执行；过期的不能执行。此前没有任何测试断言。
- 服务令牌：Basic 认证的用户名必须是 `invest-agent`、长度不同直接判否、生产环境令牌过短或是占位值时拒绝启动。此前没有测试。
- 确认字段契约表：16 个操作里哪个字段必填、哪个可选，此前只有个别操作的测试碰到了一部分。
- Agent 工具范围守卫：上下文残缺、空白用户 ID、空授权清单、非定时任务不套用定时任务的授权，此前没有测试。
- 连接器服务名单（按环境变量包含、排除助手）：此前没有测试。

结果的可信度与局限：

- 抽样校准：从没补测试的模块的存活改动里抽 30 处，跑完全部相关测试，26 处仍存活、4 处被发现。
- 仍存活的 674 处里，有一部分不是缺口：边界互换只在恰好相等时才有区别（过期时间、锁定时间、长度上限）；3 处是空操作（把 `""` 换成 `""`）、2 处改的是类型声明；还有些改动被同一文件里的另一道检查挡住（例：`confirmations.request` 里“操作不可确认”的判断即使改反，后面 `confirmationTarget` 还会再拒一次）。这部分没有逐条分类。
- Node 覆盖率经 tsx 的源码映射之后，个别函数的执行记录落在相邻行甚至注释行上。按行挑测试因此会漏掉真正执行它的测试，没补测试的 24 个模块的“存活”里有一部分其实会被现有测试发现。给新测试做验证时已改成“针对模块一律先跑”，不受此影响。

### 发现、未修或待决定

- 显式确认文案的判定过宽（待决定）：`isExplicitConfirmationText` 把“含‘确认’且不超过 20 字”的消息都算作确认。实测“不需要确认”“先别确认”“我还没确认”“确认吗？”都返回真。这关系到两处服务端的门：用户最新一条消息算不算确认（决定能否复用已有草案），以及执行时要求最近一条用户消息是明确确认。收紧规则（排除否定句、疑问句）属于业务口径，没有自行改动；新测试也没有把这类句子固定成“算确认”。
- 确认登记模块还有 103 处存活：登记时逐个操作的可执行性检查（盯盘规则、技能、回测、方法冻结等）、参数裁剪、按操作推导资源 ID，以及复用路径上的审计与拒绝台账写入。这是“草案必须生而可执行”的入口，建议下一步补。
- 平台其余路由几乎没有测试：589 处改动只有 30 处被发现，247 处所在行没有任何测试执行。其中审计视图的聚合逻辑（`buildPushRun`、`traceIsSuccessful`、`loadTraceCoverage`）存活最多，属于后台观测口径是否正确的问题。
- 调度器：204 处改动只有 20 处被发现；`alert-check.ts` 74 处无一被发现（47 处所在行没执行），`review.ts` 35 处只有 2 处。
- 推送与通知、QQ 渠道的存活改动里，有一类值得单独看：删掉一条审计写入没有测试变红，例如 `automation-notify.ts` 恢复运行时写的审计、`automation-tasks/audit.ts` 里取任务行的调用。
- 沙箱指标运行时没有任何自动化测试执行：`src/services/sandbox-runtime.ts`（打包进用户指标脚本的算子库）和它引用的 `chip-distribution.ts`，只有一支需要手动跑的冒烟脚本 `npm run smoke:indicators`。
- 平台审计表的 `request_id` 不是全局唯一的：服务端没有自定义生成规则，Fastify 默认给的是进程内的顺序号（`req-1`、`req-2`…），进程重启后从头计数。按它关联审计行，会把不同运行期的行混在一起。新写的测试按它查行时撞了号才发现（已改为每个请求自带唯一 ID）。影响待评估。
- Portal 的中继服务 `lib/relay/server.ts` 行覆盖 37.7%。
- 沿用第 1、2 层的未修项：mock 连接器不支持 `automation.*`、`attention.list`、`preference.get`；`tests/weixin-artifact-card-binding.test.ts` 文件头声称的断言不存在；`tests/periodic-review-controlled-save.test.ts` 里写死路径的无效清理。

### 有意不做

- 不把变异测试常态化，也不对全部 521 个模块做：按这次的节奏，全仓要几十小时。需要时对改动涉及的模块做一次定向验证即可，是否引入 StrykerJS 做增量变异由用户决定。
- 不追求 100% 的发现率：等价变异与无害变异天然存在，逐条分类的成本高于收益。
- 不设覆盖率的数字门槛：受上面说的行号映射偏移影响，数字在函数粒度上不完全可靠。把“从未被加载的文件清单”保持为零是更硬的指标，但要在每次验证里多跑一遍带覆盖率的全量（约多 25 秒），是否值得由用户决定。
- Portal 的组件不做变异测试：界面行为靠浏览器巡检验证。

第 3 层结束时：`tests/` 34,129 行、187 个测试文件、1000 个用例；Portal 24 个文件、134 个用例。分支 `chore/business-slimming-b` 相对 `main` 48 个提交，未合并、未发布。

## 第 4 层 散文（核心部分已完成，2026-12-09）

### 原则

Lauren Tan 的分层里，散文是倒数第二层：每次纠正 Agent 之后，先问能不能改代码让错误写不出来；不能，再问能不能写成确定性检查（lint、编译选项、测试）；都不行才写进说明，且只写需要判断的部分。写在说明里的警告没有强制力，Agent 还会把小纠正过度套用。

“能不能写成检查”的判定标准：能不能描述成“输入 → 通过或失败”，不需要人判断。带“合理”“适度”“视情况”的，留在说明里。

### 清单

盘点范围：根 `AGENTS.md`、`apps/portal/AGENTS.md`、`docs/agent-context-quickstart.md`、`.codex/skills/` 10 份与 `.zcode/skills/` 1 份，外加前三层过程中我自己被纠正过的地方。`templates/` 下的 `AGENTS.md` 与 Skills 属于用户实例模板，不在范围。

已经是检查或设计（原有）：

| 指令 | 落点 |
| --- | --- |
| 文档里的链接、仓库路径、npm 脚本名必须有效 | `npm run check:agent-context` |
| 服务工具注册的必须可分派、分派的必须已注册；模型链常量一致 | `npm run check:source-constraints` |
| Portal 请求体 schema 必须 `.strict()`，scope 不由浏览器声明；应用内跳转走 router；色值只在 `tokens.ts` | lint 规则 |
| 替换生产数据的恢复脚本不得误触 | `apply-volcano-runtime.sh` 须显式确认口令且目录完全匹配 |
| 增量发布不得带删除 | 预演发现任何删除即拒绝 |

本次落成检查：

| 指令（原出处） | 落点 |
| --- | --- |
| Portal 不得引用运行时内部（两份 AGENTS.md） | `check:guardrails` B1：`apps/portal` 下的相对导入解析后必须仍在 `apps/portal` 内 |
| `test-projects/` 不得作为实现来源（两份 AGENTS.md） | `check:guardrails` B2 |
| 不得把 `archive/pre-mastra`、旧 Portal 服务器目录当生产目标（根 AGENTS.md） | `check:guardrails` R1 |
| 普通发布只同步代码，保留 `.env`、数据库、工作区、复盘、状态（根 AGENTS.md、Portal AGENTS.md、volcano-ops） | `check:guardrails` D1–D3：带删除的同步必须带排除清单；清单必须含运行数据；任意深度的排除模式不得命中生产代码 |
| 代码发布不等于授权推送（Portal AGENTS.md） | `check:guardrails` D4：发布脚本不得出现 `git push` |
| lint 基线只减不增（第 2 层文档里的注意事项） | `check:lint-baseline`：工作区的基线总数不得超过 HEAD |

本次改设计：

| 问题 | 做法 |
| --- | --- |
| Portal 放在子目录里的测试不会被执行（根目录的同类问题已在第 3 层修过） | `apps/portal` 的 `npm test` 改为递归匹配 |
| Portal 的 `AGENTS.md` 不在文档检查范围 | `check:agent-context` 覆盖它的脚本名与链接，脚本名按 `apps/portal/package.json` 核对。接入当场就查出它让 Agent 用 `npm run deploy:volcano` 发布，而这个脚本不存在（实际入口是 `scripts/deploy-volcano.sh`），已改正 |

留作散文：

| 指令 | 原因 |
| --- | --- |
| 不经授权不动生产数据；模板资产逐文件确认；保留工作树改动；发布不等于推送 | 授权，检查看不出“有没有授权” |
| 安全保证由服务层强制；不替用户决定投资口径 | 架构与产品判断 |
| Portal 的产品契约（外壳、自动打开产物、复盘页只读、回测报告取数） | 产品口径；行为由 Portal 测试与浏览器巡检验证 |
| 固定 IP 的 HTTP 页面必须可用，不依赖 HTTPS | 剪贴板等接口有降级写法，lint 会误报；由 `acceptance:pwa-browser` 巡检 |
| 现行文档可以引用归档 | 现有 28 处引用，是否算“明确引用”要逐条判断 |
| 不手写 `eslint-disable` 掩盖新违规 | 存量 5 处都带原因，全部禁止会误报 |
| Skills 里的发布流程、诊断方法、按精确 ID 清理实例 | 操作规程与判断 |
| 框架约定消费的导出不能按名字检索；生成代码的脚本要验证排版不变 | 第 1 层的两条教训，工具是一次性的，已删 |

没有逐项核对的一条：Portal AGENTS.md 的“不暴露连接器令牌、绝对路径、工作区根目录、跨用户字段”。它逐个接口才判得清，留给第 4 层的其余部分。

### 验证

两条新命令都接进了 `npm run verify`（`verify.yml` 在 CI 里跑它）。每条规则都把对应文件改坏过一次，确认检查报错、文件名与行号正确：

- B1：Portal 测试里加一条指向仓库根 `src/` 的导入，静态与动态各一次。引用 Portal 自己的 `../src/` 不报。
- B2、R1：各加一条违规引用。
- D1：发布脚本去掉排除清单参数；增量发布的预演改用别的清单。
- D2：从排除清单删掉 `.env`、`/artifacts`。
- D3：排除清单加一行裸 `lib`（命中 `apps/portal/src/lib`）；写成 `/lib` 不报。
- D4：发布脚本加一句 `git push`。
- 基线：给任意一条基线计数加 3。
- Portal 的 `AGENTS.md` 里写一个不存在的脚本名。

过程中的一次返工，留作提醒：边界规则最先写成 lint 的正则（“若干个 `../` 后接 `src/`”），80 处报错全是 Portal 的测试和脚本在引用自己的代码——它们在 `apps/portal/src` 之外，自己的代码也要经 `../src/`。按正则分不清，改成解析导入路径后才对。规则上线前先跑一遍全仓，报错数量不对预期就先怀疑规则。

同类教训第二条：把 Portal 的 `AGENTS.md` 接进脚本名检查时，第一版把判断写在了错误的条件分支里，改坏文件试跑显示通过。检查本身也要有“能变红”的证据，看到全绿先确认它真的在跑。

### 其余散文：按被读得最多的顺序

土豆姐对这一层的说法：只留给需要判断的内容；注释最容易过期；替捷径辩解的注释等于给 Agent 留后门。这里的做法是逐条对照代码核实事实、把执行记录移出常驻说明，而不是按比例删。

| 对象 | 发现 | 处理 |
| --- | --- | --- |
| `apps/portal/AGENTS.md` | 12 行产品契约里混着任务编号、日期和被取代的裁决；导航标签写了 12 个，实际 10 个；引用了 Portal 目录下不存在的 `user-portal-protocol.md` | 重写：只留现行契约与规则，历史归档的条目移到文末一句 |
| `docs/agent-context-quickstart.md` | 更新时间停在 10 月；“当前策略模拟方向”整节是转向过程记录 | 压成三条现行事实 |
| 11 份 Skill（含 `references/`） | 6 份里 29 处仍按旧内核（ACP）办事：查不再写入的 `codex_acp_traces`、做已删除的人工验收项；`local-runtime-restart` 整份描述的是旧仓库路径、旧进程名和已不存在的 PM2 托管方式；`db-migration` 把一份已归档的“被取代设计”列为必读 | 现行追踪表是 `agent_traces`，逐处改正；重启 Skill 按现在的启动方式重写；归档文档的引用换成 `volcano-ops` |
| `scripts/volcano-acceptance.mjs` 头注释与部署参考 | 头注释还在说“第 9 项 ACP 人工验收”；参考文档漏了退出码 2 | 按脚本实际行为改正 |
| 被引用的核心文档 15 份 | 9 处用现在时描述已退役的东西：`service-tools-mcp.md` 说 MCP 服务挂在 ACP 会话上，`23-multi-user-sandbox-design.md` 说 `/api/sandbox/*` 还在，`system-overview.md` 还列着方法变更提报，`user-portal.md`、`user-portal-protocol.md`、测试体系评审同类 | 逐处改成现状；标明是历史的句子不动 |
| 代码注释 | `src/` 约 4,000 行（占代码 7%），Portal 1,050 行，脚本 456 行，测试 1,506 行。随机抽 20 条单行注释，19 条在解释“为什么”；借口类（“暂时”“先这样”“以后再改”）实际 0 条；TODO 0 条 | 不做批量删改。带日期和任务号的注释是约束的来由，任务号还能对上 `current-state.md` 的台账 |
| 其余约 100 份现行文档 | 未逐份核实 | 没做，见下 |

### 试过之后放弃的两条检查

- **常驻说明的行数只减不增**：行数不是关键，用户否决。
- **注释里点名的标识符必须还存在**：原型扫了 814 个文件，注释里用反引号点名的只有 108 处，报出的 3 处全是误报（表名在 SQL 模板串里、Node 自带函数名），没有一条真过期。已有的“注释里的仓库路径必须可解析”覆盖了主要情形，这条不加。

### 没做

- 其余约 100 份现行文档没有逐份核实。这次只查了被 `AGENTS.md`、快速入口和 Skill 引用的 15 份，用的是“已退役能力的提法”关键词扫描加人工判读。
- `ai-application-diagnosis`（779 行）、`optimize-project-context`、`ops-weekly-report` 三份 Skill 没有通读，只过了链接、路径、脚本名的检查。
- Skill 里没有发现值得改成脚本的纯机械步骤：发布与验收已经是脚本，其余步骤都需要判断。

第 4 层核心部分结束时：分支 `chore/business-slimming-b` 相对 `main` 50 个提交，未合并、未发布。

## 第 5 层 人工评审（待开始）
