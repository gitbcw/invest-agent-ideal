/**
 * 回测运行的 Portal 读视图（2026-12-04「回测」页）：只读列表 + 策略显示名。
 * 数据全部来自 backtest_runs 与 backtest_protocols 的既有记录，不新增任何写入。
 */
import { canonicalProtocolOf, getBacktestProtocol, type BacktestScope } from "./backtest-protocols.js";
import { listBacktestRuns, publicBacktestRun } from "./backtest-runs.js";

export type BacktestRunView = ReturnType<typeof publicBacktestRun> & { strategyName: string };

/**
 * 当前 scope 最近的运行，附策略显示名。名称取协议 definition.name；
 * 没写名字时退回 strategyId，协议已不存在时退回 protocolId，不让整个列表失败。
 */
export function listBacktestRunViews(context: BacktestScope, limit = 50): BacktestRunView[] {
  return listBacktestRuns(context, limit).map((row) => {
    let strategyName = row.protocolId;
    try {
      const protocol = getBacktestProtocol(context, row.protocolId);
      const definition = (canonicalProtocolOf(protocol) as { definition?: { name?: unknown } }).definition;
      strategyName = typeof definition?.name === "string" && definition.name.trim() ? definition.name.trim() : protocol.strategyId;
    } catch {
      // 协议记录缺失：列表项退回 protocolId
    }
    return { ...publicBacktestRun(row), strategyName };
  });
}
