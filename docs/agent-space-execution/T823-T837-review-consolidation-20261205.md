# 复盘线任务整合（T-823 / T-837，2026-12-05）

复盘相关的事实、裁决项和候选工作此前散在 `current-state.md`、`screen-current-flow.md`、Portal 契约、发布记录和一个未入库的原型里。本文是唯一的任务总表：只做归并，不新增决定。事实细节仍以各自来源为准。

## 1. 现在的状态

| 项 | 状态 | 来源 |
|---|---|---|
| 复盘读模型与三个只读命令（`review.tables.list / review.table.get / review.row.get`） | 已上线（2026-12-01，随 `f4f8884`） | [user-portal-protocol.md](../user-portal-protocol.md) 的 Review Table Contract |
| `/review` 页：当日排行、行业趋势、行业×日期热度、下钻明细、数据说明 | 已上线，桌面与手机同路由 | [user-portal.md](../user-portal.md) 的 Review View |
| 主导航「复盘」入口 | **生产仍隐藏**。外壳分支已恢复入口（`13c6a8f`，2026-12-04 用户裁决），但分支未合并 `main`、未发布 | `PortalNav.tsx` |
| 页面可调项的持久化 | 没有。任务、范围、指标、日期、选中名称只存在 URL 参数和本地状态 | [screen-current-flow.md](../screen-current-flow.md) §4 |
| T-837 复盘页可定制化设计 | 未开始，只有现状底稿 | 同上 |
| 设计原型「复盘可见层」四层 | 已做，**未入库**：`prototypes/review-visualization/`（`index.html` + 截图） | 原型文件头注释 |

数据范围的事实：有稳定结构、可出图的复盘只有 mg 的行业复盘（交易日 19:30，按月 xlsx）。概念复盘按需生成、列集不定；大盘复盘没有独立产物。

## 2. 待 owner 裁决

实现此前按推荐项默认推进，均可改；没有新裁决前不翻案。

| 编号 | 问题 | 来源 |
|---|---|---|
| D1 | 入口何时放开：外壳发布即放开，还是等 T-837 首版一起 | 2026-12-01「等复盘这件事想清楚再放开」；2026-12-04 外壳裁决恢复入口 |
| D2 | 首版数据范围：只做行业复盘，还是连概念、大盘一起定 | `current-state.md` T-823 |
| D3 | 「落库」用派生读模型还是物化新表 | 同上 |
| D4 | 独立页先行，还是进聊天右栏 | 同上 |
| D5 | 手机适配是否连带修聊天页侧栏 | 同上 |
| D6 | 原型四层里采纳哪些、顺序如何（见 §4） | 本文新增，原型未经过裁决 |

## 3. 设计前要补的事实

| 编号 | 事实 | 为什么需要 |
|---|---|---|
| F1 | 存量复盘工作簿任务的创建来源。Portal 没有建这类任务的入口，schema 也发不出 `rollover` / `expectedSchema` | 决定「建复盘任务」要不要做成产品能力，以及新用户怎么得到第一份工作簿 |
| F2 | 各用户复盘任务的实际表头（各任务版本的 `expectedSchema.header`） | 定制化只能基于真实列集；列约定不是全局常量 |
| F3 | 概念复盘的列集形态与出现频率；大盘复盘如果要可视化，产物是什么 | D2 的输入 |
| F4 | 12-01 上线后 `/review` 的真实访问情况（入口隐藏期间预期为 0） | 放开入口前的基线 |

F1、F2 已登记在 `screen-current-flow.md` §8。

## 4. 候选工作（按依赖排序，未排期）

| 编号 | 工作 | 依赖 | 对应原型层 |
|---|---|---|---|
| R1 | 保存的视图：把筛选、排序、选中的行业存下来，下次一键回到同一个切面。可复用 T-836 新增的 `portal_user_ui_preferences` 表与 `/api/ui-preferences` | D4、D6 | ④ 我的视图 |
| R2 | 自定义日期区间、多指标对比、导出 | D6 | ① 精选看板 |
| R3 | 对话联动：回复内图表卡片、右栏图表 tab、QQ 推送深链进 `/review` | D4 | ③ Agent 编排 |
| R4 | 日 / 周 / 月聚合 | D3 | — |
| R5 | 概念复盘纳入：没有固定列的临时表也能直接看 | F2、F3、D2 | ② 规则基线 |
| R6 | 大盘复盘纳入 | F3、D2 | — |
| R7 | 炒股软件式整体布局、K 线与周期切换 | R1–R4 | — |

T-837「复盘页可定制化设计」的范围等于 R1、R2 加上 D6 的裁决结果。

原型四层（`prototypes/review-visualization/index.html`）：① 精选看板（现有页的形态）② 规则基线（概念复盘，一张没有固定列的临时表）③ Agent 编排（问什么出什么视图，Agent 选视图、不填数字）④ 我的视图。原型是模拟数据的静态示例，不代表已采纳。

## 5. 不做

- 操盘记录可视化：owner 2026-12-01 裁决不做，不列入路线。
- 复盘页不写任何数据、不猜工作簿里没有的数字；布局不一致的行留空并在「数据说明」列明。这条是现有契约，定制化不改变它。

## 6. 仓库里的收尾项

- `prototypes/review-visualization/` 未入库（`index.html`、`shoot.mjs`、`shots/` 15 张截图，约 5 MB）。要留设计依据的话，入库 `index.html` 与 `shoot.mjs`、忽略 `shots/` 即可。
- `prototypes/portal-visual-ai/` 同样未入库，含约 188 MB 视频素材，不属于复盘线，不建议整体入库。

## 7. 来源

- [current-state.md](../current-state.md)：T-823 小节与后续路线
- [screen-current-flow.md](../screen-current-flow.md)：§4 复盘现状、§8 待补事实
- [user-portal.md](../user-portal.md) 的 Review View、[user-portal-protocol.md](../user-portal-protocol.md) 的 Review Table Contract
- [release-record-20261201-f4f8884.md](../release-record-20261201-f4f8884.md)：T-823 上线记录
- `prototypes/review-visualization/index.html`：设计示例
