import { z } from "zod";

import { getCurrentSession } from "@/lib/auth";
import { badRequest, ok, unauthorized } from "@/lib/http";
import { getUiPreferenceRepository } from "@/lib/ui-preferences";

/** 选股表单上次保存的取值，新建方案时作为默认值。字段与 ScreenSchemeParams 对齐，由页面负责校验形状。 */
// eslint-disable-next-line no-restricted-syntax -- 选股表单默认值的字段由页面负责校验，这里只存取
const screenDefaultsSchema = z.object({}).passthrough();

const patchSchema = z
  .object({
    screenDefaults: screenDefaultsSchema.nullable().optional(),
  })
  .strict();

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return unauthorized();
  return ok({ preferences: getUiPreferenceRepository().read(session.sub) });
}

/** 偏好只影响页面默认值：不改变任务、运行或授权。 */
export async function PUT(request: Request) {
  const session = await getCurrentSession();
  if (!session) return unauthorized();
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return badRequest("请求格式错误");
  }
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) return badRequest("偏好参数错误", { issues: parsed.error.issues });
  return ok({ preferences: getUiPreferenceRepository().update(session.sub, parsed.data as Record<string, unknown>) });
}
