import { logger } from "../../lib/logger.js";
import { fetchBacktestSections } from "../../services/backtest-report.js";
import { createBacktestQsseClient } from "../../services/backtest-qsse-client.js";
import { listBacktestRunViews } from "../../services/backtest-run-views.js";
import { findRunByArtifactId, publicBacktestRun, BACKTEST_RESULT_STATUSES } from "../../services/backtest-runs.js";
import type { PortalEnvelope, PortalPayload, PortalResponse } from "./protocol.js";
import { TYPES, ok, fail } from "./protocol.js";
import type { ConnectorScope } from "./scope.js";
import { localPayloadScope, automationScope } from "./scope.js";
import { reviewArgs, workspaceString } from "./payload.js";

export async function handleBacktestCommand(scope: ConnectorScope,  _commandScope: ReturnType<typeof localPayloadScope>,  message: PortalEnvelope<PortalPayload>,  finish: (response: PortalResponse) => PortalResponse): Promise<PortalResponse> {
  switch (message.type) {
    case TYPES.BACKTEST_REPORT_GET: {
      const s = automationScope(scope);
      const args = reviewArgs(message, () => ({
        artifactId: workspaceString(message.payload, "artifactId", { required: true, max: 200 })!,
      }));
      if (args.response) return finish(args.response);
      const run = findRunByArtifactId(s, args.value.artifactId);
      if (!run) {
        return finish(fail(message.type, message.requestId, "BACKTEST_REPORT_NOT_FOUND", "该产物不对应任何回测运行", false));
      }
      const runView = publicBacktestRun(run);
      if (!BACKTEST_RESULT_STATUSES.has(run.status) || !run.qsseRunId) {
        // 未到可发布终态（运行中/被阻断/失败）：给运行状态，不给任何量化数字
        return finish(ok(message.type, message.requestId, { run: runView, sections: null }));
      }
      const client = createBacktestQsseClient({ userId: s.userId, projectId: s.projectId, instanceId: s.instanceId });
      try {
        const sections = await fetchBacktestSections(client, run.qsseRunId);
        return finish(ok(message.type, message.requestId, { run: runView, sections }));
      } catch (error) {
        // QSSE 暂不可达不整个失败：摘要仍来自终态缓存，曲线缺省并带原因，Portal 可重试或先看表格
        const reason = error instanceof Error ? error.message : String(error);
        logger.warn(`portal_backtest_report_sections_error runId=${run.runId} reason=${reason}`);
        return finish(ok(message.type, message.requestId, { run: runView, sections: null, sectionsError: reason }));
      } finally {
        await client.close().catch(() => undefined);
      }
    }
    case TYPES.BACKTEST_RUNS_LIST: {
      return finish(ok(message.type, message.requestId, { items: listBacktestRunViews(automationScope(scope)) }));
    }
    default:
    return finish(fail(message.type, message.requestId, "INVALID_REQUEST", `unsupported command: ${message.type}`));
  }
}
