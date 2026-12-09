import { sqlite } from "../../db/index.js";
import { logger } from "../../lib/logger.js";
import { readConversationArtifactPayload } from "../../services/conversation-artifacts.js";
import { AttachmentRetentionError, findAttachmentRecord, readAttachmentBytes } from "../../services/file-retention.js";
import { archiveUserAsset, deleteUserAsset, createUserAsset, convertUserAssetCsvToXlsx, getUserAsset, listUserAssetReferences, listUserAssetVersions, listUserAssets, listUserAssetFolders, createUserAssetFolder, renameUserAssetFolder, deleteUserAssetFolder, moveUserAsset, readCurrentUserAsset, readUserAssetVersion, renameUserAsset, restoreUserAssetVersion, UserAssetError, saveConversationArtifactAsUserAsset, uploadUserAssetVersion } from "../../services/user-assets.js";
import { assertUploadRequestSize, getStorageUsage } from "../../services/user-storage-quota.js";
import { backfillFormalReportAssetMappings, listReportAssetMappings } from "../../services/report-asset-mappings.js";
import { listPortalWorkspaceUsageForAsset } from "../../services/agent-space/portal-actions.js";
import type { PortalEnvelope, PortalPayload, PortalResponse } from "./protocol.js";
import { TYPES, ok, fail } from "./protocol.js";
import type { ConnectorScope } from "./scope.js";
import { localPayloadScope, automationScope } from "./scope.js";
import { isStrictBase64, sanitizeAssetVersion, sanitizeAssetDescriptor, workspaceString, agentSpaceCall } from "./payload.js";

type ListUserAssetsInput = Parameters<typeof listUserAssets>[0];

export async function handleAssetsCommand(scope: ConnectorScope,  _commandScope: ReturnType<typeof localPayloadScope>,  message: PortalEnvelope<PortalPayload>,  finish: (response: PortalResponse) => PortalResponse): Promise<PortalResponse> {
  switch (message.type) {
    case TYPES.ASSET_LIST: {
      const rawStatus = message.payload?.status;
      if (rawStatus !== undefined && rawStatus !== "active" && rawStatus !== "archived" && rawStatus !== "all") {
        return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "status must be active, archived, or all"));
      }
      const items = await listUserAssets({
        ...automationScope(scope),
        status: rawStatus === "archived" ? "archived" : rawStatus === "all" ? "all" : "active",
        search: typeof message.payload?.search === "string" ? message.payload.search : undefined,
        // format/source 由浏览器自报、这里不校验，按服务层入参类型透传（非法值由 listUserAssets 报错）。
        format: typeof message.payload?.format === "string" ? message.payload.format as ListUserAssetsInput["format"] : undefined,
        source: typeof message.payload?.source === "string" ? message.payload.source as ListUserAssetsInput["source"] : undefined,
        folderId: typeof message.payload?.folderId === "string" ? message.payload.folderId : message.payload?.folderId === null ? null : undefined,
        limit: message.payload?.limit === undefined ? undefined : Number(message.payload.limit),
      });
      const assetScope = automationScope(scope);
      backfillFormalReportAssetMappings(assetScope);
      const allReports = listReportAssetMappings(assetScope);
      const visibleAssetIds = new Set(items.map((item) => item.assetId));
      const reports = message.payload?.folderId === undefined
        ? allReports
        : allReports.filter((report) => report.backingAssetId && visibleAssetIds.has(report.backingAssetId));
      const catalog = [
        ...items.map((asset) => ({ ...sanitizeAssetDescriptor(asset), catalogId: `asset:${asset.assetId}`, catalogKind: "asset" as const, sources: [asset.currentVersion?.source || "system"] })),
        ...reports.map((report) => ({
          assetId: `report:${report.mappingId}`, name: report.title, status: "active" as const,
          currentVersionId: null, currentVersion: null, createdAt: report.createdAt, updatedAt: report.createdAt,
          archivedAt: null, catalogId: `report:${report.mappingId}`, catalogKind: "report" as const,
          sources: ["report" as const], reportMappingId: report.mappingId, reportId: report.reportId,
        })),
      ];
      const folders = await listUserAssetFolders(assetScope);
      return finish(ok(message.type, message.requestId, { items: items.map(sanitizeAssetDescriptor), catalog, reportMappings: reports, folders, storageUsage: getStorageUsage(automationScope(scope)) }));
    }
    case TYPES.ASSET_FOLDER_LIST: {
      return finish(ok(message.type, message.requestId, { items: await listUserAssetFolders(automationScope(scope)) }));
    }
    case TYPES.ASSET_FOLDER_CREATE: {
      const name = typeof message.payload?.name === "string" ? message.payload.name : "";
      if (!name.trim()) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "name is required"));
      const folder = await createUserAssetFolder({ ...automationScope(scope), name, parentFolderId: typeof message.payload?.parentFolderId === "string" ? message.payload.parentFolderId : null });
      return finish(ok(message.type, message.requestId, folder));
    }
    case TYPES.ASSET_FOLDER_RENAME: {
      const folderId = String(message.payload?.folderId || "");
      const name = typeof message.payload?.name === "string" ? message.payload.name : "";
      if (!folderId || !name.trim()) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "folderId and name are required"));
      const folder = await renameUserAssetFolder({ ...automationScope(scope), folderId, name });
      return finish(ok(message.type, message.requestId, folder));
    }
    case TYPES.ASSET_FOLDER_DELETE: {
      const folderId = String(message.payload?.folderId || "");
      if (!folderId) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "folderId is required"));
      return finish(ok(message.type, message.requestId, await deleteUserAssetFolder({ ...automationScope(scope), folderId })));
    }
    case TYPES.ASSET_MOVE: {
      const assetId = String(message.payload?.assetId || "");
      if (!assetId) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "assetId is required"));
      const asset = await moveUserAsset({ ...automationScope(scope), assetId, folderId: typeof message.payload?.folderId === "string" ? message.payload.folderId : null });
      return finish(ok(message.type, message.requestId, sanitizeAssetDescriptor(asset)));
    }
    case TYPES.ASSET_GET: {
      const assetId = String(message.payload?.assetId || "");
      if (!assetId) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "assetId is required"));
      const asset = await getUserAsset({ ...automationScope(scope), assetId });
      if (!asset) return finish(fail(message.type, message.requestId, "ASSET_NOT_FOUND", assetId));
      return finish(ok(message.type, message.requestId, sanitizeAssetDescriptor(asset)));
    }
    case TYPES.ASSET_VERSION_GET: {
      const assetId = String(message.payload?.assetId || "");
      if (!assetId) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "assetId is required"));
      const result = typeof message.payload?.versionId === "string" && message.payload.versionId
        ? await readUserAssetVersion({ ...automationScope(scope), assetId, versionId: message.payload.versionId })
        : await readCurrentUserAsset({ ...automationScope(scope), assetId });
      return finish(ok(message.type, message.requestId, {
        ...sanitizeAssetVersion(result.descriptor),
        base64: result.bytes.toString("base64"),
      }));
    }
    case TYPES.ASSET_VERSIONS_LIST: {
      const assetId = String(message.payload?.assetId || "");
      if (!assetId) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "assetId is required"));
      const items = await listUserAssetVersions({ ...automationScope(scope), assetId });
      return finish(ok(message.type, message.requestId, { items: items.map(sanitizeAssetVersion) }));
    }
    case TYPES.ASSET_UPLOAD: {
      if (Array.isArray(message.payload?.files)) {
        const files = message.payload.files as Array<Record<string, unknown>>;
        if (!files.length || files.length > 50) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "files must contain 1-50 items"));
        const decoded = files.map((item) => ({
          fileName: String(item.fileName || ""), base64: String(item.base64 || ""),
          mimeType: typeof item.mimeType === "string" ? item.mimeType : undefined,
          name: typeof item.name === "string" ? item.name : undefined,
          folderId: typeof item.folderId === "string" ? item.folderId : item.folderId === null ? null : undefined,
          idempotencyKey: typeof item.idempotencyKey === "string" ? item.idempotencyKey : undefined,
        }));
        if (decoded.some((item) => !item.fileName || !item.base64 || !isStrictBase64(item.base64))) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "every file requires valid fileName and base64"));
        assertUploadRequestSize(decoded.map((item) => Buffer.byteLength(item.base64, "base64")));
        const results: Array<Record<string, unknown>> = [];
        for (const [index, item] of decoded.entries()) {
          try {
            const asset = await createUserAsset({ ...automationScope(scope), fileName: item.fileName, mimeType: item.mimeType, name: item.name, folderId: item.folderId, bytes: Buffer.from(item.base64, "base64"), source: "upload", idempotencyKey: item.idempotencyKey || `${message.requestId}:${index}` });
            results.push({ index, fileName: item.fileName, ok: true, asset: sanitizeAssetDescriptor(asset) });
          } catch (error) {
            const domain = error instanceof UserAssetError ? error : new UserAssetError("ASSET_COMMIT_FAILED", "asset upload failed");
            results.push({ index, fileName: item.fileName, ok: false, error: { code: domain.code, message: domain.message, details: domain.details } });
          }
        }
        return finish(ok(message.type, message.requestId, { items: results }));
      }
      const fileName = String(message.payload?.fileName || "");
      const base64 = String(message.payload?.base64 || "");
      if (!fileName || !base64) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "fileName and base64 are required"));
      if (!isStrictBase64(base64)) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "base64 is invalid"));
      const decodedSize = Buffer.byteLength(base64, "base64");
      assertUploadRequestSize([decodedSize]);
      const assetId = typeof message.payload?.assetId === "string" && message.payload.assetId.trim() ? message.payload.assetId : undefined;
      const folderId = typeof message.payload?.folderId === "string" ? message.payload.folderId : message.payload?.folderId === null ? null : undefined;
      if (assetId && (typeof message.payload?.expectedVersionId !== "string" || !message.payload.expectedVersionId.trim() || typeof message.payload?.idempotencyKey !== "string" || !message.payload.idempotencyKey.trim())) {
        return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "existing asset upload requires expectedVersionId and idempotencyKey"));
      }
      const asset = assetId
        ? await uploadUserAssetVersion({
            ...automationScope(scope),
            assetId,
            fileName,
            mimeType: typeof message.payload?.mimeType === "string" ? message.payload.mimeType : undefined,
            folderId,
            bytes: Buffer.from(base64, "base64"),
            expectedVersionId: typeof message.payload?.expectedVersionId === "string" ? message.payload.expectedVersionId : undefined,
            source: "upload",
            idempotencyKey: typeof message.payload?.idempotencyKey === "string" ? message.payload.idempotencyKey : undefined,
          })
        : await createUserAsset({
            ...automationScope(scope),
            name: typeof message.payload?.name === "string" ? message.payload.name : undefined,
            fileName,
            mimeType: typeof message.payload?.mimeType === "string" ? message.payload.mimeType : undefined,
            folderId,
            bytes: Buffer.from(base64, "base64"),
            source: "upload",
            idempotencyKey: typeof message.payload?.idempotencyKey === "string" && message.payload.idempotencyKey.trim()
              ? message.payload.idempotencyKey
              : `portal:${message.requestId}`,
          });
      return finish(ok(message.type, message.requestId, sanitizeAssetDescriptor(asset)));
    }
    case TYPES.ASSET_CONVERSATION_SAVE: {
      const artifactId = String(message.payload?.artifactId || "");
      if (!artifactId) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "artifactId is required"));
      const result = await readConversationArtifactPayload({ artifactId, userId: scope.userId, instanceId: scope.instanceId });
      const saved = await saveConversationArtifactAsUserAsset({ ...automationScope(scope), name: typeof message.payload?.name === "string" ? message.payload.name : result.descriptor.title, fileName: result.payload.fileName, mimeType: result.payload.mimeType, bytes: Buffer.from(result.payload.base64, "base64"), confirmedByUser: true, conversationId: result.descriptor.conversationId, idempotencyKey: typeof message.payload?.idempotencyKey === "string" ? message.payload.idempotencyKey : `conversation-save:${artifactId}` });
      // 回写附件绑定：保存后卡片必须翻到「已保存到我的文件」态；
      // 未绑定时用户会重复点击保存，卡片也永远显示未保存。
      if (saved.currentVersionId) {
        try {
          sqlite.prepare("UPDATE conversation_artifacts SET asset_id = ?, version_id = ?, updated_at = ? WHERE artifact_id = ? AND user_id = ? AND instance_id = ?")
            .run(saved.assetId, saved.currentVersionId, new Date().toISOString(), artifactId, scope.userId, scope.instanceId);
        } catch (error) {
          logger.warn(`附件保存绑定回写失败 artifact=${artifactId}: ${(error as Error).message}`);
        }
      }
      return finish(ok(message.type, message.requestId, sanitizeAssetDescriptor(saved)));
    }
    case TYPES.ASSET_RENAME: {
      const assetId = String(message.payload?.assetId || "");
      const name = String(message.payload?.name || "");
      if (!assetId || !name) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "assetId and name are required"));
      const asset = await renameUserAsset({ ...automationScope(scope), assetId, name });
      return finish(ok(message.type, message.requestId, sanitizeAssetDescriptor(asset)));
    }
    case TYPES.ASSET_ARCHIVE: {
      const assetId = String(message.payload?.assetId || "");
      if (!assetId) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "assetId is required"));
      const asset = await archiveUserAsset({ ...automationScope(scope), assetId });
      return finish(ok(message.type, message.requestId, sanitizeAssetDescriptor(asset)));
    }
    case TYPES.ASSET_DELETE: {
      const assetId = String(message.payload?.assetId || "");
      if (!assetId) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "assetId is required"));
      return finish(ok(message.type, message.requestId, await deleteUserAsset({ ...automationScope(scope), assetId })));
    }
    case TYPES.ASSET_RESTORE_VERSION: {
      const assetId = String(message.payload?.assetId || "");
      const versionId = String(message.payload?.versionId || "");
      if (!assetId || !versionId) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "assetId and versionId are required"));
      const asset = await restoreUserAssetVersion({
        ...automationScope(scope),
        assetId,
        versionId,
        expectedVersionId: typeof message.payload?.expectedVersionId === "string" ? message.payload.expectedVersionId : undefined,
        source: "restore",
        idempotencyKey: typeof message.payload?.idempotencyKey === "string" && message.payload.idempotencyKey.trim()
          ? message.payload.idempotencyKey
          : `portal:${message.requestId}`,
      });
      return finish(ok(message.type, message.requestId, sanitizeAssetDescriptor(asset)));
    }
    case TYPES.ASSET_CONVERT_TO_XLSX: {
      const assetId = String(message.payload?.assetId || "");
      const expectedVersionId = String(message.payload?.expectedVersionId || "");
      const idempotencyKey = String(message.payload?.idempotencyKey || "");
      if (!assetId || !expectedVersionId || !idempotencyKey) {
        return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "assetId, expectedVersionId and idempotencyKey are required"));
      }
      if (message.payload?.confirmed !== true) {
        return finish(fail(message.type, message.requestId, "ASSET_CONFIRMATION_REQUIRED", "CSV 转换为 Excel 需要用户明确确认"));
      }
      const asset = await convertUserAssetCsvToXlsx({
        ...automationScope(scope), assetId, expectedVersionId, idempotencyKey, confirmed: true,
      });
      return finish(ok(message.type, message.requestId, sanitizeAssetDescriptor(asset)));
    }
    case TYPES.ASSET_REFERENCES_LIST: {
      const assetId = String(message.payload?.assetId || "");
      if (!assetId) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "assetId is required"));
      const references = await listUserAssetReferences({ ...automationScope(scope), assetId });
      return finish(ok(message.type, message.requestId, {
        taskBindings: references.taskBindings,
        provenance: references.provenance.map(sanitizeAssetVersion),
      }));
    }
    case TYPES.ATTACHMENT_GET: {
      // Attachment reads are scope-bound: the browser only sends the
      // attachmentId (and optionally a download flag); userId/instanceId come
      // from the authenticated connector session. The service refuses to
      // resolve raw paths.
      const attachmentId = String(message.payload?.attachmentId || "");
      if (!attachmentId) {
        return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "attachmentId is required", false));
      }
      const preview = findAttachmentRecord({ attachmentId, userId: scope.userId, projectId: scope.projectId, instanceId: scope.instanceId });
      if (!preview) {
        return finish(fail(message.type, message.requestId, "ATTACHMENT_NOT_FOUND", attachmentId, false));
      }
      if (preview.status !== "active") {
        // Expired/deleted attachments keep their metadata so the Portal can
        // render the right card state, but no bytes are returned.
        return finish(ok(message.type, message.requestId, {
          attachmentId: preview.attachmentId,
          status: preview.status,
          fileName: preview.fileName,
          mimeType: preview.mimeType,
          sizeBytes: preview.sizeBytes,
          expiresAt: preview.expiresAt,
        }));
      }
      try {
        const { bytes, record } = await readAttachmentBytes({ attachmentId, userId: scope.userId, projectId: scope.projectId, instanceId: scope.instanceId });
        return finish(ok(message.type, message.requestId, {
          attachmentId: record.attachmentId,
          status: "active" as const,
          fileName: record.fileName,
          mimeType: record.mimeType,
          sizeBytes: record.sizeBytes,
          checksum: record.checksum,
          storedAt: record.storedAt,
          expiresAt: record.expiresAt,
          base64: bytes.toString("base64"),
        }));
      } catch (error) {
        if (error instanceof AttachmentRetentionError) {
          return finish(fail(message.type, message.requestId, error.code, error.message, false));
        }
        throw error;
      }
    }
    case TYPES.ASSET_WORKSPACE_USAGE: {
      const s = automationScope(scope);
      const assetId = workspaceString(message.payload, "assetId", { required: true, max: 100 })!;
      return finish(await agentSpaceCall(message, () => listPortalWorkspaceUsageForAsset(s, assetId)));
    }
    default:
    return finish(fail(message.type, message.requestId, "INVALID_REQUEST", `unsupported command: ${message.type}`));
  }
}
