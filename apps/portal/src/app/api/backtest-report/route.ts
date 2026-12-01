import { getCurrentSession } from "@/lib/auth";
import { badRequest, fail, ok, unauthorized } from "@/lib/http";
import { PORTAL_TYPES, type BacktestReportViewResult } from "@/lib/protocol";
import { statusForCode } from "@/lib/protocol/error-status";
import { sendConnectorRequest } from "@/lib/relay/server";

/**
 * 回测报告视图数据（T-832）：按产物 id 反查回测运行并取终态明细。
 * 只读；scope（userId/instanceId/projectId）由 connector 从注册信息注入，不收跨用户字段。
 */
export async function POST(request: Request) {
  const session = await getCurrentSession();
  if (!session) return unauthorized();
  let body: { artifactId?: unknown };
  try {
    body = await request.json();
  } catch {
    return badRequest("请求体必须是 JSON");
  }
  const artifactId = typeof body?.artifactId === "string" ? body.artifactId.trim() : "";
  if (!artifactId || artifactId.length > 200) return badRequest("缺少 artifactId");

  const remote = await sendConnectorRequest<BacktestReportViewResult>(
    session.assistantId,
    PORTAL_TYPES.BACKTEST_REPORT_GET,
    { artifactId }
  );
  if (!remote.ok) {
    return fail(remote.code, remote.message, {
      status: statusForCode(remote.code),
      retryable: remote.retryable,
      details: remote.details
    });
  }
  return ok(remote.data);
}
