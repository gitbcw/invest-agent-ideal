# 发布记录：回测协议确认前预检与查找优先，2026-12-01 20:45

owner 在检查 111 最新对话后指出反复确认体验不可接受，并明确要求二次「部署」。本次只修协议确认链，不涉及上一轮的同步等待、数据结构、QSSE 或 Portal 协议。

## 生产问题与根因

111 在 20:06–20:24 的 `web_qxbOZ9F7ZQ4m0gpy` 会话中共确认四次：

1. 首份协议确认并冻结，`run.start` 才暴露表达式不可执行。
2. 第二份仅改表达式写法的协议再次确认、冻结，仍被 `INVALID_EXPRESSION` 拒绝。
3. 第三份重写协议再次确认、冻结。
4. 新协议触发数据近似许可确认，最终完成并发布报告。

这不是近似许可复用失效。主因是新草案只在冻结后的 `run.start` 才做真实引擎校验；模型又没有优先查已有协议，表达式字符串变化产生新协议 ID，确认因此反复。

## 修复

- `backtest.prepare` 对新草案先调用 QSSE preflight，`INVALID_EXPRESSION` 直接拒绝；草案不展示给用户、不登记确认。引擎不可达不阻断草案流程，`run.start` 的完整准入仍是最终边界。
- prepare 工具契约改为必须先只传 strategyId（可选 versionId）查找已确认协议，返回 `protocol_draft_required` 才重新起草。
- 文档、Agent 指令和回归同步更新。预检使用 35 个交易日窗口覆盖表达式预热；其它数据缺口和近似仍留给运行阶段处理。

## 发布树与回滚

- 生产当前副本 + 11 个文件（3 份文档、4 个运行时代码/脚本文件、3 个测试文件，另含 `current-state` 状态回写）；本地周报 WIP、原型及其它未提交内容均未带入。预演 quick-check 为 11 个修改、0 个删除。
- 使用 `scripts/deploy-volcano.sh` 原样副本和既有 8 条额外排除；未走要求全干净的快照包装器。服务器端 TypeScript 与 Portal `next build` 均通过。
- `.deploy/release.json`：`20261201T124400Z-e669c043`，`installedAt=2026-12-01T12:45:37Z`。`e669c043` 是基线 commit，本次及上一批增量均为已验证的未提交覆盖文件。
- 回滚备份：`.deploy/pre-backtest-protocol-precheck-20261201T124359Z-code.tar.gz`；`.env` 一致性证据：`.deploy/pre-backtest-protocol-precheck-20261201T124359Z-env.sha256`。恢复代码后重启 `invest-agent-mastra` 与 `mastra-portal`，无需回滚数据库或 Workspace。

## 验证

发布前：

- 新增回归先红后绿：无效协议不得进入确认流；全量 925 项测试通过，boundary 8/8，构建、`check:agent-context`、`git diff --check` 通过。
- 真实 QSSE/Qlib 21 项冒烟通过，包含未知算子在展示和登记确认前被拒绝。
- 生产上对 111 第二份真实协议直接 preflight，复现 `INVALID_EXPRESSION`，证明新校验覆盖原失败协议。
- 自然表达真实模型回放因上游 429（余额不足）未开始，未把它计作行为验证。

发布后（20:45–20:46 CST）：

- runtime `/health`、Portal `/api/health`、`/login`、哈希静态资源均 200；服务器 `smoke:mcp-service-tools` 通过（tools=81）。
- `.env` SHA256 不变；数据库、Workspace、reviews、`.state` 未改；微信 3 个项目 listener 恢复，重启后 ERROR/ENOENT/scope fallback 为 0。
- 对生产 `backtest.prepare` 提交与 111 同表达式、但未被冻结过的新草案，返回 `BACKTEST_PROTOCOL_INVALID_EXPRESSION`，新增确认草案为 0。
- 另一次提交与历史无效协议完全相同的草案时返回 `reused`，确认了一个边界：历史库中已冻结的无效协议仍会按原记录复用，不经过新草案预检。111 当前最新有效协议 `bproto_dfc8fd98…` 不受影响；历史无效协议的替换策略未在本次扩大处理。
- 未新跑生产回测、未发送测试消息；既有回测通知 retry 原样保留。

## 遗留

- 真实微信通知通道仍返回 `ret=-2 prepare failed`，与本次协议修复无关。
- prepare 的“先查再起草案”已写入工具契约，但自然表达下模型是否稳定执行仍需生产观察；不能把提示词修改等同于模型行为已被证明。
- 历史无效协议的复用/替换边界已明确记录。若之后需要清理，应另定规则，不在本次借机放宽确认边界。
