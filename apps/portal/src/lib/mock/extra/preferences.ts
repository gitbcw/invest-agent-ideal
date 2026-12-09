/**
 * preference 命令族的模拟数据：提醒投递偏好（设置页“通知”区、任务编辑器的默认投递方式读它）。
 * 偏好只影响提醒怎么投递，不改变事项事实、任务状态或授权；处理函数只做存取与形状校验，状态放在内存里，刷新后仍在。
 * 形状对齐 /api/preferences 的校验（preferencePatchSchema）：quietHours* 是 HH:mm 或 null，categories 是子集或 null。
 */
import type { MockCommandTable } from "./types";

export interface MockPreferences {
  wechatFailureEnabled: boolean;
  wechatRecoveryEnabled: boolean;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
  categories: string[] | null;
  defaultDeliveryMode: "wechat" | "none";
}

const HH_MM = /^[0-2]\d:[0-5]\d$/;
const CATEGORIES = ["failure", "recovery"];

/** 出厂值：失败提醒开、恢复提醒关，只投“失败”一类，免打扰 22:30–07:30，默认走微信。 */
const DEFAULTS: MockPreferences = {
  wechatFailureEnabled: true,
  wechatRecoveryEnabled: false,
  quietHoursStart: "22:30",
  quietHoursEnd: "07:30",
  categories: ["failure"],
  defaultDeliveryMode: "wechat",
};

let current: MockPreferences = { ...DEFAULTS };

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** 校验一个补丁；不合法返回给用户看的原因，合法返回 null。未声明的字段按接口的 strict 口径拒绝。 */
function patchProblem(patch: Record<string, unknown>): string | null {
  for (const [key, value] of Object.entries(patch)) {
    switch (key) {
      case "wechatFailureEnabled":
      case "wechatRecoveryEnabled":
        if (typeof value !== "boolean") return `${key} 需要是开关`;
        break;
      case "quietHoursStart":
      case "quietHoursEnd":
        if (value !== null && !(typeof value === "string" && HH_MM.test(value))) return "时间格式 HH:mm";
        break;
      case "categories":
        if (value !== null && !(Array.isArray(value) && value.every((item) => typeof item === "string" && CATEGORIES.includes(item)))) return "categories 只能是 failure / recovery";
        break;
      case "defaultDeliveryMode":
        if (value !== "wechat" && value !== "none") return "defaultDeliveryMode 只能是 wechat / none";
        break;
      default:
        return `未知的偏好字段：${key}`;
    }
  }
  return null;
}

export const preferencesCommands: MockCommandTable = {
  "preference.get": () => ({ ok: true, data: { ...current } }),

  "preference.set": (payload, ctx) => {
    const patch: Record<string, unknown> = isRecord(payload) ? payload : {};
    const problem = patchProblem(patch);
    if (problem) {
      ctx.log(`preference.set 拒绝：${problem}`);
      return { ok: false, code: "INVALID_REQUEST", message: `偏好参数错误：${problem}` };
    }
    // 校验已保证每个字段的取值与 MockPreferences 一致。
    current = { ...current, ...(patch as unknown as Partial<MockPreferences>) };
    ctx.log(`preference.set 已更新：${Object.keys(patch).join(", ")}`);
    return { ok: true, data: { ...current } };
  },
};
