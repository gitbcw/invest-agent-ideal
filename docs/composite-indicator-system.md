# 指标计算

现役的只有 L1：标准、可复用的确定性指标算子，实现在 `src/services/indicators.ts`（MA、EMA、MACD、KDJ、BOLL、RSI、WR、OBV 等）。

- 使用方：盯盘规则巡检（`src/services/watch-rules.ts`）、指标能力契约（`src/capabilities/indicators/`）。
- 算子接收规范化行情序列并返回确定性结果：明确输入窗口、空值和样本不足语义；输出结构稳定；不在算子内部补造行情；边界输入要有测试。
- 算子和参数的实际支持集合以源码为准，文档不维护第二份清单。
- 验证：`npm run smoke:indicators`、`npm run capability:indicators:test`。

复合指标（YAML 规则树）、脚本指标与告知门已随业务瘦身删除。“客户策略指标化”方向以后重新设计，不基于旧实现。
