import type { NextRequest } from "next/server";

import { getCurrentSession } from "@/lib/auth";
import { ok, fail, unauthorized, badRequest } from "@/lib/http";
import { PORTAL_TYPES, type ReviewTableSlice } from "@/lib/protocol";
import { statusForCode } from "@/lib/protocol/error-status";
import { sendConnectorRequest } from "@/lib/relay/server";

const TASK_ID_RE = /^[A-Za-z0-9_-]{1,200}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 某张复盘表在日期范围内的行（只带数值列）。 */
export async function GET(_request: NextRequest, context: { params: { taskId: string } }) {
  const session = await getCurrentSession();
  if (!session) return unauthorized();
  const taskId = context.params.taskId;
  if (!TASK_ID_RE.test(taskId)) return badRequest("taskId 格式不正确");
  const query = _request.nextUrl.searchParams;
  const from = query.get("from");
  const to = query.get("to");
  if ((from !== null && !DATE_RE.test(from)) || (to !== null && !DATE_RE.test(to))) return badRequest("日期格式应为 YYYY-MM-DD");
  const remote = await sendConnectorRequest<ReviewTableSlice>(session.assistantId, PORTAL_TYPES.REVIEW_TABLE_GET, {
    taskId,
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  });
  if (!remote.ok) {
    return fail(remote.code, remote.message, { status: statusForCode(remote.code), retryable: remote.retryable, details: remote.details });
  }
  return ok(remote.data);
}
