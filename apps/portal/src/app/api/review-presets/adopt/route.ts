import { getCurrentSession } from "@/lib/auth";
import { badRequest, ok, fail, unauthorized } from "@/lib/http";
import { PORTAL_TYPES, type ReviewPresetAdoptResult } from "@/lib/protocol";
import { statusForCode } from "@/lib/protocol/error-status";
import { sendConnectorRequest } from "@/lib/relay/server";

const ID_RE = /^[a-z0-9_-]{1,40}$/;

/** 采用一个复盘模板：创建方法、启用定时并立即跑第一次。用户在页面上点了按钮才会到这里。 */
export async function POST(request: Request) {
  const session = await getCurrentSession();
  if (!session) return unauthorized();
  const body = (await request.json().catch(() => null)) as { presetId?: unknown } | null;
  const presetId = typeof body?.presetId === "string" ? body.presetId : "";
  if (!ID_RE.test(presetId)) return badRequest("presetId 不合法");
  const remote = await sendConnectorRequest<ReviewPresetAdoptResult>(session.assistantId, PORTAL_TYPES.REVIEW_PRESET_ADOPT, { presetId });
  if (!remote.ok) {
    return fail(remote.code, remote.message, { status: statusForCode(remote.code), retryable: remote.retryable, details: remote.details });
  }
  return ok(remote.data);
}
