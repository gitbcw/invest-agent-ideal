import { getCurrentSession } from "@/lib/auth";
import { ok, fail, unauthorized } from "@/lib/http";
import { PORTAL_TYPES, type ReviewPresetsListResult } from "@/lib/protocol";
import { statusForCode } from "@/lib/protocol/error-status";
import { sendConnectorRequest } from "@/lib/relay/server";

/** 预置的复盘模板。 */
export async function GET() {
  const session = await getCurrentSession();
  if (!session) return unauthorized();
  const remote = await sendConnectorRequest<ReviewPresetsListResult>(session.assistantId, PORTAL_TYPES.REVIEW_PRESETS_LIST, {});
  if (!remote.ok) {
    return fail(remote.code, remote.message, { status: statusForCode(remote.code), retryable: remote.retryable, details: remote.details });
  }
  return ok(remote.data);
}
