import { z } from "zod";

const ONBOARDING_WIZARD_PAYLOAD = z.object({
  portfolioText: z.string().optional(),
  style: z.string().optional(),
  customText: z.string().optional(),
  notify: z.record(z.unknown()).optional(),
}).strict();

export type OnboardingWizardPayload = z.infer<typeof ONBOARDING_WIZARD_PAYLOAD>;

/**
 * 解析向导完成请求体。strict：浏览器提交的 userId / projectId / instanceId
 * 等未声明字段一律拒绝——scope 只能来自会话。
 */
export function parseOnboardingWizardPayload(raw: unknown):
  | { ok: true; data: OnboardingWizardPayload }
  | { ok: false } {
  const parsed = ONBOARDING_WIZARD_PAYLOAD.safeParse(raw);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false };
}
