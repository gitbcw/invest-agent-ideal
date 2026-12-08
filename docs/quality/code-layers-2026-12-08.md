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

### 步骤 2：拆大文件（待开始）

### 步骤 3：消重复模式（待开始）

## 第 2 层 类型与静态检查（待开始）

现状：lint 基线 371 处 / 74 个文件，其中 `no-explicit-any` 303 处、`react-hooks/exhaustive-deps` 16 处；`tsconfig` 未开 `noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`。

## 第 3 层 验证（待开始）

## 第 4 层 散文（待开始）

## 第 5 层 人工评审（待开始）
