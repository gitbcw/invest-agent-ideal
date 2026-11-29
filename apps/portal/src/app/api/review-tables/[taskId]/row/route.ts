import type { NextRequest } from "next/server";

import { getCurrentSession } from "@/lib/auth";
import { ok, fail, unauthorized, badRequest } from "@/lib/http";
import { PORTAL_TYPES, type ReviewRowDetail } from "@/lib/protocol";
import { statusForCode } from "@/lib/protocol/error-status";
import { sendConnectorRequest } from "@/lib/relay/server";

const TASK_ID_RE = /^[A-Za-z0-9_-]{1,200}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 复盘表某一行的完整内容（文本列 + 布局不一致行的原始单元格）。 */
export async function GET(request: NextRequest, context: { params: { taskId: string } }) {
  const session = await getCurrentSession();
  if (!session) return unauthorized();
  const taskId = context.params.taskId;
  if (!TASK_ID_RE.test(taskId)) return badRequest("taskId 格式不正确");
  const query = request.nextUrl.searchParams;
  const date = query.get("date") ?? "";
  const name = (query.get("name") ?? "").trim();
  if (!DATE_RE.test(date)) return badRequest("date 格式应为 YYYY-MM-DD");
  if (!name || name.length > 100) return badRequest("name 不能为空");
  const remote = await sendConnectorRequest<ReviewRowDetail>(session.assistantId, PORTAL_TYPES.REVIEW_ROW_GET, { taskId, date, name });
  if (!remote.ok) {
    return fail(remote.code, remote.message, { status: statusForCode(remote.code), retryable: remote.retryable, details: remote.details });
  }
  return ok(remote.data);
}
