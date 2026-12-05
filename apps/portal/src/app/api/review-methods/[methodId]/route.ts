import { getCurrentSession } from "@/lib/auth";
import { badRequest, ok, fail, unauthorized } from "@/lib/http";
import { PORTAL_TYPES, type ReviewMethodGetResult } from "@/lib/protocol";
import { statusForCode } from "@/lib/protocol/error-status";
import { sendConnectorRequest } from "@/lib/relay/server";

const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;

/** 一个复盘方法的契约与已有结果的周期。 */
export async function GET(_request: Request, { params }: { params: { methodId: string } }) {
  const session = await getCurrentSession();
  if (!session) return unauthorized();
  const methodId = params.methodId;
  if (!ID_RE.test(methodId)) return badRequest("methodId 不合法");
  const remote = await sendConnectorRequest<ReviewMethodGetResult>(session.assistantId, PORTAL_TYPES.REVIEW_METHOD_GET, { methodId });
  if (!remote.ok) {
    return fail(remote.code, remote.message, { status: statusForCode(remote.code), retryable: remote.retryable, details: remote.details });
  }
  return ok(remote.data);
}
