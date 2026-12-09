import { getNotificationPreferences, updateNotificationPreferences } from "../../services/attention-items.js";
import type { PortalEnvelope, PortalPayload, PortalResponse } from "./protocol.js";
import { TYPES, ok, fail } from "./protocol.js";
import type { ConnectorScope } from "./scope.js";
import { localPayloadScope, automationScope } from "./scope.js";

// 显式标注服务层的 patch 类型：收窄出的 defaultDeliveryMode 字面量放进对象字面量会被拓宽成 string。
type PreferencePatch = Parameters<typeof updateNotificationPreferences>[1];

export async function handlePreferenceCommand(scope: ConnectorScope,  _commandScope: ReturnType<typeof localPayloadScope>,  message: PortalEnvelope<PortalPayload>,  finish: (response: PortalResponse) => PortalResponse): Promise<PortalResponse> {
  switch (message.type) {
    case TYPES.PREFERENCE_GET: {
      const s = automationScope(scope);
      return finish(ok(message.type, message.requestId, getNotificationPreferences(s)));
    }
    case TYPES.PREFERENCE_SET: {
      const s = automationScope(scope);
      const booleanOf = (value: unknown): boolean | undefined => (typeof value === "boolean" ? value : undefined);
      const hoursOf = (value: unknown): string | null | undefined => {
        if (value === null) return null;
        if (typeof value !== "string") return undefined;
        return /^[0-2]\d:[0-5]\d$/.test(value) ? value : undefined;
      };
      const patch: PreferencePatch = {
        wechatFailureEnabled: booleanOf(message.payload?.wechatFailureEnabled),
        wechatRecoveryEnabled: booleanOf(message.payload?.wechatRecoveryEnabled),
        quietHoursStart: hoursOf(message.payload?.quietHoursStart),
        quietHoursEnd: hoursOf(message.payload?.quietHoursEnd),
        categories: Array.isArray(message.payload?.categories)
          ? message.payload.categories.filter((value: unknown): value is string => value === "failure" || value === "recovery")
          : undefined,
        defaultDeliveryMode: message.payload?.defaultDeliveryMode === "wechat" || message.payload?.defaultDeliveryMode === "none"
          ? message.payload.defaultDeliveryMode
          : undefined,
      };
      if (patch.wechatFailureEnabled === undefined && patch.wechatRecoveryEnabled === undefined
        && patch.quietHoursStart === undefined && patch.quietHoursEnd === undefined && patch.categories === undefined
        && patch.defaultDeliveryMode === undefined) {
        return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "no preference fields to update"));
      }
      return finish(ok(message.type, message.requestId, updateNotificationPreferences(s, patch)));
    }
    default:
    return finish(fail(message.type, message.requestId, "INVALID_REQUEST", `unsupported command: ${message.type}`));
  }
}
