import { getCurrentSession } from "@/lib/auth";
import { fail, ok, unauthorized } from "@/lib/http";
import { PORTAL_TYPES, type BacktestRunListItem } from "@/lib/protocol";
import { statusForCode } from "@/lib/protocol/error-status";
import { sendConnectorRequest } from "@/lib/relay/server";

/** 回测运行列表（「回测」页）：只读；scope 由 connector 从注册信息注入，不收跨用户字段。 */
export async function GET() {
  const session = await getCurrentSession();
  if (!session) return unauthorized();
  const remote = await sendConnectorRequest<{ items: BacktestRunListItem[] }>(
    session.assistantId,
    PORTAL_TYPES.BACKTEST_RUNS_LIST,
    {},
  );
  if (!remote.ok) {
    return fail(remote.code, remote.message, {
      status: statusForCode(remote.code),
      retryable: remote.retryable,
      details: remote.details
    });
  }
  return ok(remote.data);
}
