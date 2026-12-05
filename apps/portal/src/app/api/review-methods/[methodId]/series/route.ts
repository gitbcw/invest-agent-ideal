import { getCurrentSession } from "@/lib/auth";
import { badRequest, ok, fail, unauthorized } from "@/lib/http";
import { PORTAL_TYPES, type ReviewSeries } from "@/lib/protocol";
import { statusForCode } from "@/lib/protocol/error-status";
import { sendConnectorRequest } from "@/lib/relay/server";

const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;

/** 一张表里某个数值列跨周期的走势。entities 用逗号分隔，最多 12 个。 */
export async function GET(request: Request, { params }: { params: { methodId: string } }) {
  const session = await getCurrentSession();
  if (!session) return unauthorized();
  const { methodId } = params;
  const query = new URL(request.url).searchParams;
  const itemId = query.get("itemId") ?? "";
  const metric = query.get("metric") ?? "";
  if (!ID_RE.test(methodId) || !ID_RE.test(itemId) || !ID_RE.test(metric)) return badRequest("methodId、itemId、metric 不合法");
  const entities = (query.get("entities") ?? "").split(",").map((item) => item.trim()).filter(Boolean).slice(0, 12);
  const remote = await sendConnectorRequest<ReviewSeries>(session.assistantId, PORTAL_TYPES.REVIEW_SERIES_GET, {
    methodId, itemId, metric, ...(entities.length ? { entities } : {}),
  });
  if (!remote.ok) {
    return fail(remote.code, remote.message, { status: statusForCode(remote.code), retryable: remote.retryable, details: remote.details });
  }
  return ok(remote.data);
}
