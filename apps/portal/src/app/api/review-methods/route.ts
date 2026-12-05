import { getCurrentSession } from "@/lib/auth";
import { ok, fail, unauthorized } from "@/lib/http";
import { PORTAL_TYPES, type ReviewMethodsListResult } from "@/lib/protocol";
import { statusForCode } from "@/lib/protocol/error-status";
import { sendConnectorRequest } from "@/lib/relay/server";

/** 当前用户的复盘方法（不含结果数据）。 */
export async function GET() {
  const session = await getCurrentSession();
  if (!session) return unauthorized();
  const remote = await sendConnectorRequest<ReviewMethodsListResult>(session.assistantId, PORTAL_TYPES.REVIEW_METHODS_LIST, {});
  if (!remote.ok) {
    return fail(remote.code, remote.message, { status: statusForCode(remote.code), retryable: remote.retryable, details: remote.details });
  }
  return ok(remote.data);
}
