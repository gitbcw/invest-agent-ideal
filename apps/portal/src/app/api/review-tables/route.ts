import { getCurrentSession } from "@/lib/auth";
import { ok, fail, unauthorized } from "@/lib/http";
import { PORTAL_TYPES, type ReviewTablesListResult } from "@/lib/protocol";
import { statusForCode } from "@/lib/protocol/error-status";
import { sendConnectorRequest } from "@/lib/relay/server";

/** 当前用户可出图的复盘表（不含行数据）。 */
export async function GET() {
  const session = await getCurrentSession();
  if (!session) return unauthorized();
  const remote = await sendConnectorRequest<ReviewTablesListResult>(session.assistantId, PORTAL_TYPES.REVIEW_TABLES_LIST, {});
  if (!remote.ok) {
    return fail(remote.code, remote.message, { status: statusForCode(remote.code), retryable: remote.retryable, details: remote.details });
  }
  return ok(remote.data);
}
