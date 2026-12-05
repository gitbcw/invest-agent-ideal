/**
 * 回测运行的后台编排：一次性异步，不复用自动化任务、不建 schedule；终态经统一挂点推送。
 *
 *   queued → preflighting → running → succeeded / degraded / blocked / failed
 *
 * 提交给 QSSE 后轮询到终态，把摘要（summary / data_quality / preflight）缓存到本地；
 * 明细分节（订单、成交、净值…）按需从 QSSE 读取，不整份复制进 Invest。
 * 任何一步出错都把运行标 failed（程序异常，不是量化结果）；终态只写一次。
 */
import { QSSE_RUN_TERMINAL_STATUSES, type QsseRunView } from "./backtest-contract.js";
import { BacktestError, isBacktestError } from "./backtest-errors.js";
import { createBacktestQsseClient, type BacktestQsseClient } from "./backtest-qsse-client.js";
import {
  failRun,
  getBacktestRun,
  listUnfinishedBacktestRuns,
  markRunInterrupted,
  qsseRunRequest,
  updateRunFromRunner,
  type BacktestRunResult,
} from "./backtest-runs.js";
import type { BacktestRuntimeContext } from "./backtest-protocols.js";

export type BacktestClientFactory = (context: BacktestRuntimeContext, runId: string) => BacktestQsseClient;

const DEFAULT_POLL_INTERVAL_MS = 1_500;
const DEFAULT_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_RECOVER_TIMEOUT_MS = 20_000;

export function scheduleBacktestRun(options: {
  context: BacktestRuntimeContext;
  runId: string;
  clientFactory?: BacktestClientFactory;
  pollIntervalMs?: number;
  timeoutMs?: number;
}): void {
  const { context } = options;
  void runBacktest(options).catch((error) => {
    // executeBacktestRun 自己处理业务错误；这里兜住编排层自身的异常，绝不让进程因一次回测崩溃
    try {
      failRun(context, options.runId, "BACKTEST_RUNNER_CRASHED", error instanceof Error ? error.message : String(error));
    } catch {
      // 运行不存在或已是终态：无事可做
    }
  });
}

/** 立即执行一次运行（测试与同步调用方使用；工具层用 scheduleBacktestRun）。 */
export async function runBacktest(options: {
  context: BacktestRuntimeContext;
  runId: string;
  clientFactory?: BacktestClientFactory;
  pollIntervalMs?: number;
  timeoutMs?: number;
}): Promise<void> {
  const { context } = options;
  const factory: BacktestClientFactory = options.clientFactory ?? ((runContext) => defaultClientFactory(runContext));
  const runId = options.runId;
  updateRunFromRunner(context, runId, ["queued"], { status: "preflighting" });
  let client: BacktestQsseClient | null = null;
  try {
    client = factory(context, runId);
    const run = getBacktestRun(context, runId);
    const submitted = await client.run(qsseRunRequest(context, run));
    const view = asRunView(submitted.run, run.runId);
    updateRunFromRunner(context, runId, ["preflighting"], {
      status: "running",
      qsseRunId: view.run_id,
      snapshotId: view.snapshot_id ?? null,
      preflight: view.preflight ?? submitted.preflight ?? null,
      startedAt: new Date().toISOString(),
    });
    const final = await pollUntilTerminal(client, view.run_id, options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    await finalize(context, runId, client, final);
  } catch (error) {
    if (isBacktestError(error) && error.code === "BACKTEST_RUN_STATE_CONFLICT") return;
    const code = isBacktestError(error) ? error.code : "BACKTEST_QSSE_UNAVAILABLE";
    failRun(context, runId, code, error instanceof Error ? error.message : String(error));
  } finally {
    await client?.close().catch(() => undefined);
  }
}

function asRunView(value: unknown, fallbackRunId: string): QsseRunView {
  if (!value || typeof value !== "object") {
    throw new BacktestError("BACKTEST_QSSE_RESPONSE_INVALID", "QSSE 提交结果里没有 run 对象");
  }
  const view = value as Partial<QsseRunView>;
  if (typeof view.run_id !== "string" || !view.run_id) {
    throw new BacktestError("BACKTEST_QSSE_RESPONSE_INVALID", `QSSE 提交结果缺少 run_id（Invest run ${fallbackRunId}）`);
  }
  return view as QsseRunView;
}

async function pollUntilTerminal(client: BacktestQsseClient, qsseRunId: string, intervalMs: number, timeoutMs: number): Promise<QsseRunView> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const view = asRunView(await client.status(qsseRunId), qsseRunId);
    if ((QSSE_RUN_TERMINAL_STATUSES as readonly string[]).includes(view.status)) return view;
    if (Date.now() >= deadline) {
      throw new BacktestError("BACKTEST_QSSE_TIMEOUT", `回测在 ${Math.round(timeoutMs / 1000)} 秒内没有结束（QSSE run ${qsseRunId}）`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

/** 用 QSSE 的终态收尾：缓存摘要与财务哈希，状态原样映射（blocked/failed 也是终态）。 */
export async function finalize(
  context: BacktestRuntimeContext,
  runId: string,
  client: BacktestQsseClient,
  view: QsseRunView,
): Promise<void> {
  const result: BacktestRunResult = {
    summary: await sectionData(client, view.run_id, "summary"),
    data_quality: await sectionData(client, view.run_id, "data_quality"),
    preflight: view.preflight ?? await sectionData(client, view.run_id, "preflight"),
    ...(view.replay_check ? { replay_check: view.replay_check } : {}),
  };
  updateRunFromRunner(context, runId, ["queued", "preflighting", "running"], {
    status: view.status,
    qsseRunId: view.run_id,
    snapshotId: view.snapshot_id ?? null,
    result,
    resultHash: view.financial_hash ?? null,
    errorCode: view.error?.code ?? null,
    errorMessage: view.error?.detail ?? null,
    finishedAt: view.finished_at ?? new Date().toISOString(),
  });
}

async function sectionData(client: BacktestQsseClient, qsseRunId: string, section: "summary" | "data_quality" | "preflight"): Promise<Record<string, unknown>> {
  const payload = await client.result(qsseRunId, section);
  const data = payload.data;
  return data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : {};
}

function defaultClientFactory(context: BacktestRuntimeContext): BacktestQsseClient {
  return createBacktestQsseClient({
    userId: context.userId,
    projectId: context.projectId,
    instanceId: context.instanceId,
    conversationId: context.conversationId,
    runId: context.traceId,
  });
}

/**
 * 进程启动时处置遗留的非终态运行。已提交到 QSSE 的先查一次状态：已结束就正常收尾，
 * 仍在跑或查不到的标 interrupted。不重跑、不重复提交——重启不会造成重复成交。
 */
export async function recoverUnfinishedBacktestRuns(options: { clientFactory?: BacktestClientFactory } = {}): Promise<{
  finalized: number; interrupted: number;
}> {
  const counts = { finalized: 0, interrupted: 0 };
  for (const run of listUnfinishedBacktestRuns()) {
    const context = { userId: run.userId, projectId: run.projectId, instanceId: run.instanceId, traceId: run.traceId ?? undefined, conversationId: run.conversationId ?? undefined };
    if (run.qsseRunId) {
      let client: BacktestQsseClient | null = null;
      try {
        client = (options.clientFactory ?? ((runContext) => defaultClientFactory(runContext)))(context, run.runId);
        const view = asRunView(await Promise.race([
          client.status(run.qsseRunId),
          new Promise((resolve) => setTimeout(() => resolve(null), DEFAULT_RECOVER_TIMEOUT_MS)),
        ]), run.runId);
        if ((QSSE_RUN_TERMINAL_STATUSES as readonly string[]).includes(view.status)) {
          await finalize(context, run.runId, client, view);
          counts.finalized += 1;
          continue;
        }
      } catch {
        // QSSE 不可达或运行号已不存在：下面的统一处置
      } finally {
        await client?.close().catch(() => undefined);
      }
    }
    markRunInterrupted(context, run.runId);
    counts.interrupted += 1;
  }
  return counts;
}
