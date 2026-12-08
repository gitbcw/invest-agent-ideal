import { getNotificationPreferences } from "../attention-items.js";
import { logger } from "../../lib/logger.js";
import { snapshotWorkbookSchema } from "../automation-spreadsheet.js";
import { getUserAsset, readUserAssetVersion, UserAssetError } from "../user-assets.js";
import type { AutomationTaskAssetBinding, AutomationTaskOutputPolicy, AutomationTaskDeliveryPolicy, AutomationScope } from "./types.js";
import { MAX_DESCRIPTION_LENGTH, AutomationTaskError } from "./types.js";
import { normalizeAssetBinding, normalizeOutputPolicy, normalizeDeliveryPolicy } from "./rows.js";

export 
/**
 * T-459 编辑来源审计：任务 revision 的编辑者类别。portal=网页端，
 * agent=Agent 工具链，script=运维/迁移脚本，system=服务层自动行为
 * （如月度 rollover 换绑）；无法判定时显式 unknown，不许默认伪装。
 */
 type AutomationTaskEditSource = "portal" | "agent" | "script" | "system" | "unknown";
export 

function normalizeEditSource(value: unknown): AutomationTaskEditSource {
  return value === "portal" || value === "agent" || value === "script" || value === "system" ? value : "unknown";
}
export 

function normalizeEditSourceRef(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  return value.trim().slice(0, 300);
}
export 

type NormalizedGenericDefinition = {
  instruction: string;
  inputs: AutomationTaskAssetBinding[];
  output: AutomationTaskOutputPolicy;
  delivery: AutomationTaskDeliveryPolicy;
};
export 

async function normalizeGenericDefinition(scope: AutomationScope, input: {
  instruction?: string;
  inputs?: AutomationTaskAssetBinding[];
  output?: AutomationTaskOutputPolicy | Record<string, unknown>;
  delivery?: AutomationTaskDeliveryPolicy | Record<string, unknown>;
}): Promise<NormalizedGenericDefinition> {
  const instruction = String(input.instruction ?? "").trim();
  if (!instruction || instruction.length > MAX_DESCRIPTION_LENGTH) throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", "instruction must be 1..12000 characters");
  const rawInputs = input.inputs ?? [];
  if (!Array.isArray(rawInputs) || rawInputs.length > 8) throw new AutomationTaskError("AUTOMATION_ASSET_BINDING_INVALID", "inputs must contain 0..8 bindings");
  const inputs: AutomationTaskAssetBinding[] = [];
  for (const raw of rawInputs) {
    if (!raw || typeof raw !== "object") throw new AutomationTaskError("AUTOMATION_ASSET_BINDING_INVALID", "invalid input binding");
    const binding = normalizeAssetBinding(raw as unknown as Record<string, unknown>);
    const asset = await getUserAsset({ ...scope, assetId: binding.assetId });
    if (!asset) throw new AutomationTaskError("AUTOMATION_ASSET_BINDING_INVALID", binding.assetId);
    if (asset.status !== "active" || !asset.currentVersion) throw new AutomationTaskError("AUTOMATION_ASSET_BINDING_INVALID", "asset must be active");
    if (binding.versionPolicy === "fixed") {
      try {
        await readUserAssetVersion({ ...scope, assetId: binding.assetId, versionId: binding.versionId! });
      } catch (error) {
        if (error instanceof UserAssetError) throw new AutomationTaskError("AUTOMATION_ASSET_BINDING_INVALID", binding.assetId);
        throw error;
      }
    }
    inputs.push(binding);
  }
  const normalizedOutput = normalizeOutputPolicy(input.output);
  for (const binding of inputs) {
    if (binding.role !== "update_target") continue;
    if (normalizedOutput.mode === "update" && binding.assetId === normalizedOutput.assetId && binding.versionPolicy === "latest") continue;
    if (normalizedOutput.mode === "agent" && binding.versionPolicy === "latest") continue;
    throw new AutomationTaskError("AUTOMATION_ASSET_BINDING_INVALID", "update_target must be writable by the task output mode");
  }
  const output = await validateOutputPolicy(scope, normalizedOutput);
  const delivery = normalizeDeliveryPolicy(
    input.delivery === undefined
      ? (getNotificationPreferences(scope).defaultDeliveryMode === "wechat" ? { mode: "wechat_summary" } : { mode: "none" })
      : input.delivery,
  );
  return { instruction, inputs, output, delivery };
}
export 
/** An edit replaces the whole output policy, but callers re-send
 * {mode:'update',…} without knowing about rollover — without inheritance
 * every such edit silently strips a configured monthly rollover (the
 * 2026-08-24 industry-review regression). Undefined rollover inherits the
 * previous policy's; an explicit null clears it. T-480: expectedSchema is
 * deliberately NOT inherited — undefined re-snapshots the bound asset's
 * current schema (an edit accepting the asset as-is is exactly the known
 * upgrade path); supply it explicitly or null to pin/clear. */

function inheritRolloverPolicy(
  incoming: AutomationTaskOutputPolicy | Record<string, unknown> | undefined,
  previous: AutomationTaskOutputPolicy,
): AutomationTaskOutputPolicy | Record<string, unknown> | undefined {
  if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) return incoming;
  const record = incoming as Record<string, unknown>;
  if (record.mode !== "update" || record.rollover !== undefined) return incoming;
  if (previous.mode !== "update" || !previous.rollover) return incoming;
  return { ...record, rollover: previous.rollover };
}

async function validateOutputPolicy(scope: AutomationScope, output: AutomationTaskOutputPolicy): Promise<AutomationTaskOutputPolicy> {
  if (output.mode !== "update") return output;
  const asset = await getUserAsset({ ...scope, assetId: output.assetId });
  if (!asset || asset.status !== "active" || !asset.currentVersion) throw new AutomationTaskError("AUTOMATION_ASSET_BINDING_INVALID", output.assetId);
  if (!(asset.currentVersion.format === "markdown" || asset.currentVersion.format === "xlsx")) {
    throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", "update supports markdown/xlsx only");
  }
  if (asset.currentVersion.format !== "xlsx" || output.expectedSchema) return output;
  // T-480 schema 绑定：xlsx update 任务未显式携带契约时，从绑定资产当前版本
  // 确定性快照。inspect 失败只降级为无契约（warn），不阻断编辑——契约缺失
  // 时运行时行为与存量任务一致。
  try {
    const version = await readUserAssetVersion({ ...scope, assetId: output.assetId, versionId: asset.currentVersion.versionId });
    const expectedSchema = await snapshotWorkbookSchema(version.bytes);
    return { ...output, expectedSchema };
  } catch (error) {
    logger.warn(`automation expectedSchema snapshot skipped asset=${output.assetId} error=${String(error).slice(0, 120)}`);
    return output;
  }
}
