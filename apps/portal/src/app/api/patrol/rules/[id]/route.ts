import { getCurrentSession } from "@/lib/auth";
import { PORTAL_TYPES } from "@/lib/protocol";
import { badRequest, fail, ok, unauthorized } from "@/lib/http";
import { statusForCode } from "@/lib/protocol/error-status";
import { sendConnectorRequest } from "@/lib/relay/server";
import { buildRuleUpdatePayload } from "../rule-update-payload";

type Params = { params: { id: string } };

export async function PATCH(request: Request, { params }: Params) {
  const session = await getCurrentSession();
  if (!session) return unauthorized();
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return badRequest("规则 id 无效");
  let body: unknown;
  try { body = await request.json(); } catch { return badRequest("请求格式错误"); }
  const built = buildRuleUpdatePayload(body);
  if (!built.ok) return badRequest(built.error);
  const payload = built.payload;
  const remote = await sendConnectorRequest<{ rule: unknown }>(session.assistantId, PORTAL_TYPES.RULE_PATROL_RULES_UPDATE, { id, ...payload });
  if (!remote.ok) return fail(remote.code, remote.message, { status: statusForCode(remote.code), retryable: remote.retryable, details: remote.details });
  return ok(remote.data);
}

export async function DELETE(_request: Request, { params }: Params) {
  const session = await getCurrentSession();
  if (!session) return unauthorized();
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return badRequest("规则 id 无效");
  const remote = await sendConnectorRequest<{ removed: boolean }>(session.assistantId, PORTAL_TYPES.RULE_PATROL_RULES_DELETE, { id });
  if (!remote.ok) return fail(remote.code, remote.message, { status: statusForCode(remote.code), retryable: remote.retryable, details: remote.details });
  return ok(remote.data);
}
