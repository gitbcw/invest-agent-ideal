import { DEFAULT_PROJECT_ID } from "../../lib/user-context.js";
import { applyUserPreferenceChange, MastraUserPreferenceStore, type UserPreferenceStore } from "../../services/user-preferences.js";
import type { ServiceToolContext } from "./context.js";
import { userPreferenceChangeInput, audit, stringInput } from "./common.js";
import { artifactPublicationFields } from "./artifact-publication.js";
import { prepareBoundConfirmation } from "./confirmation.js";

async function applyUserPreferences(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const confirmation = await prepareBoundConfirmation(input, context, "preferences.apply");
  const store: UserPreferenceStore = new MastraUserPreferenceStore(context.userId, context.instanceId, context.projectId || DEFAULT_PROJECT_ID);
  const result = await applyUserPreferenceChange(store, userPreferenceChangeInput(confirmation.payload));
  if (store.appendChangeLogOnce) await store.appendChangeLogOnce({
    ts: result.revision,
    source: "mcp",
    type: "user_preferences_applied",
    summary: stringInput(input?.summary) || "用户确认修改偏好配置",
    details: {
      operation_key: `preferences.apply:${confirmation.confirmationId}`,
      changed_paths: result.changedPaths,
      confirmation_id: confirmation.confirmationId,
      previous_revision: result.currentRevision,
      revision: result.revision,
    },
  }, `preferences.apply:${confirmation.confirmationId}`);
  await audit(context, {
    operation: "preferences.apply",
    resourceType: "user_preferences",
    resourceId: context.instanceId,
    requestBody: input,
    resultSummary: `updated ${result.changedPaths.join(",")}`,
  });
  // G17: config file snapshots are not user deliverables; mastra writes via projections.
  const publication = { artifacts: [], failures: [] };
  await confirmation.consume();
  return {
    ok: true,
    userId: context.userId,
    instanceId: context.instanceId,
    revision: result.revision,
    changedPaths: result.changedPaths,
    schedules: result.schedules,
    notification: result.notification,
    ...artifactPublicationFields(publication),
  };
}

export async function dispatchPreferences(name: string, input: Record<string, unknown> | undefined, context: ServiceToolContext): Promise<unknown> {
  switch (name) {
    case "preferences.apply":
      return applyUserPreferences(input, context);
    default:
      throw new Error(`Unknown service tool: ${name}`);
  }
}
