import { WorkspaceReportAssetError, readWorkspaceReportAsset } from "../../services/workspace-report-assets.js";
import { readCurrentUserAsset, readUserAssetVersion } from "../../services/user-assets.js";
import { getReportAssetMappingForRead } from "../../services/report-asset-mappings.js";
import { getReviewResult, getReviewSeries, listReviewMethods, listReviewPeriods, reviewMethodContract, ReviewMethodError } from "../../services/review-methods.js";
import { adoptReviewPreset, listReviewPresets } from "../../services/review-presets.js";
import type { PortalEnvelope, PortalPayload, PortalResponse } from "./protocol.js";
import { TYPES, ok, fail } from "./protocol.js";
import type { ConnectorScope } from "./scope.js";
import { localPayloadScope, automationScope } from "./scope.js";
import { workspaceString } from "./payload.js";

export async function handleReviewCommand(scope: ConnectorScope,  _commandScope: ReturnType<typeof localPayloadScope>,  message: PortalEnvelope<PortalPayload>,  finish: (response: PortalResponse) => PortalResponse): Promise<PortalResponse> {
  switch (message.type) {
    case TYPES.REPORT_ASSET_GET:
      return finish(ok(message.type, message.requestId, await readWorkspaceReportAsset({
        userId: scope.userId,
        projectId: scope.projectId,
        instanceId: scope.instanceId,
        relativePath: String(message.payload?.relativePath || ""),
      })));
    case TYPES.REPORT_MAPPING_GET: {
      const mappingId = String(message.payload?.mappingId || "");
      if (!mappingId) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "mappingId is required"));
      // Scope-bound lookup: a mapping that does not belong to the caller is
      // indistinguishable from a missing one, so cross-scope opens fail safely.
      const mapping = getReportAssetMappingForRead(automationScope(scope), mappingId);
      if (!mapping) {
        return finish(fail(message.type, message.requestId, "REPORT_MAPPING_NOT_FOUND", mappingId));
      }
      try {
        if (mapping.backingAssetId) {
          const backing = mapping.backingVersionId
            ? await readUserAssetVersion({ ...automationScope(scope), assetId: mapping.backingAssetId, versionId: mapping.backingVersionId })
            : await readCurrentUserAsset({ ...automationScope(scope), assetId: mapping.backingAssetId });
          return finish(ok(message.type, message.requestId, {
            mappingId: mapping.mappingId,
            reportId: mapping.reportId,
            title: mapping.title,
            fileName: backing.descriptor.fileName,
            mimeType: backing.descriptor.mimeType,
            sizeBytes: backing.descriptor.sizeBytes,
            base64: backing.bytes.toString("base64"),
          }));
        }
        if (!mapping.readPath) return finish(fail(message.type, message.requestId, "REPORT_MAPPING_NOT_FOUND", mappingId));
        const payload = await readWorkspaceReportAsset({ userId: scope.userId, projectId: scope.projectId, instanceId: scope.instanceId, relativePath: mapping.readPath });
        return finish(ok(message.type, message.requestId, {
          mappingId: mapping.mappingId,
          reportId: mapping.reportId,
          title: mapping.title,
          fileName: payload.fileName,
          mimeType: payload.mimeType,
          sizeBytes: payload.sizeBytes,
          base64: payload.base64,
        }));
      } catch (error) {
        if (error instanceof WorkspaceReportAssetError) {
          return finish(fail(message.type, message.requestId, error.code, error.message));
        }
        throw error;
      }
    }
    case TYPES.REVIEW_METHODS_LIST:
      return finish(ok(message.type, message.requestId, { methods: listReviewMethods(automationScope(scope)) }));
    case TYPES.REVIEW_METHOD_GET:
    case TYPES.REVIEW_RESULT_GET:
    case TYPES.REVIEW_SERIES_GET: {
      // 复盘方法不存在等业务错误转成失败响应，不落到运行时错误。
      try {
        const s = automationScope(scope);
        const methodId = workspaceString(message.payload, "methodId", { required: true, max: 100 });
        if (!methodId) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "methodId is required"));
        if (message.type === TYPES.REVIEW_METHOD_GET) {
          const resolved = reviewMethodContract(s, methodId);
          return finish(ok(message.type, message.requestId, {
            method: { methodId: resolved.method.method_id, name: resolved.method.name, status: resolved.method.status, version: resolved.version, taskId: resolved.method.task_id },
            contract: resolved.contract, frozenAt: resolved.frozenAt,
            periods: listReviewPeriods(s, methodId).map((period) => period.periodKey),
          }));
        }
        if (message.type === TYPES.REVIEW_RESULT_GET) {
          const periodKey = workspaceString(message.payload, "periodKey", { max: 10 }) || null;
          const result = getReviewResult(s, methodId, periodKey);
          if (!result) return finish(fail(message.type, message.requestId, "REVIEW_RESULT_NOT_FOUND", `${methodId} ${periodKey ?? "latest"}`));
          return finish(ok(message.type, message.requestId, result));
        }
        const itemId = workspaceString(message.payload, "itemId", { required: true, max: 40 });
        const metric = workspaceString(message.payload, "metric", { required: true, max: 40 });
        if (!itemId || !metric) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "itemId and metric are required"));
        const entities = Array.isArray(message.payload?.entities)
          ? (message.payload.entities as unknown[]).filter((item): item is string => typeof item === "string").slice(0, 12)
          : undefined;
        const series = getReviewSeries(s, methodId, itemId, metric, entities);
        if (!series) return finish(fail(message.type, message.requestId, "REVIEW_SERIES_NOT_FOUND", `${itemId}.${metric}`));
        return finish(ok(message.type, message.requestId, series));
      } catch (error) {
        if (error instanceof ReviewMethodError) return finish(fail(message.type, message.requestId, error.code, error.message));
        throw error;
      }
    }
    case TYPES.REVIEW_PRESETS_LIST:
      return finish(ok(message.type, message.requestId, { presets: listReviewPresets() }));
    case TYPES.REVIEW_PRESET_ADOPT: {
      const presetId = workspaceString(message.payload, "presetId", { required: true, max: 40 });
      if (!presetId) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "presetId is required"));
      return finish(ok(message.type, message.requestId, await adoptReviewPreset(automationScope(scope), presetId, String(message.requestId))));
    }
    default:
    return finish(fail(message.type, message.requestId, "INVALID_REQUEST", `unsupported command: ${message.type}`));
  }
}
