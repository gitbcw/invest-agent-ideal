import { getCurrentSession } from "@/lib/auth";
import { badRequest, ok, fail, unauthorized } from "@/lib/http";
import { PORTAL_TYPES, type ReviewResultView } from "@/lib/protocol";
import { statusForCode } from "@/lib/protocol/error-status";
import { sendConnectorRequest } from "@/lib/relay/server";

const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
const PERIOD_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 某个周期的复盘结果；不带 period 时取最近一个周期。 */
export async function GET(request: Request, { params }: { params: { methodId: string } }) {
  const session = await getCurrentSession();
  if (!session) return unauthorized();
  const methodId = params.methodId;
  if (!ID_RE.test(methodId)) return badRequest("methodId 不合法");
  const period = new URL(request.url).searchParams.get("period") ?? "";
  if (period && !PERIOD_RE.test(period)) return badRequest("period 需要 YYYY-MM-DD");
  const remote = await sendConnectorRequest<ReviewResultView>(session.assistantId, PORTAL_TYPES.REVIEW_RESULT_GET, { methodId, ...(period ? { periodKey: period } : {}) });
  if (!remote.ok) {
    return fail(remote.code, remote.message, { status: statusForCode(remote.code), retryable: remote.retryable, details: remote.details });
  }
  return ok(remote.data);
}
