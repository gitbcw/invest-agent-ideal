import { and, desc, eq, isNotNull } from "drizzle-orm";
import { db } from "../../db/index.js";
import { conversationArtifacts } from "../../db/schema.js";
import { readConversationArtifactPayload, type ConversationArtifact, type ConversationArtifactRecord } from "../../services/conversation-artifacts.js";
import { saveConversationArtifactAsUserAsset, ensureDefaultReportFolderId, isReportRelativePath, UserAssetError } from "../../services/user-assets.js";
import { registerReportAssetMapping } from "../../services/report-asset-mappings.js";
import { withResourceMutationLock } from "../../services/resource-mutation-lock.js";
import type { ServiceToolContext } from "./context.js";

export async function attachPublishedArtifactToUserFiles(
  published: ConversationArtifactRecord,
  context: ServiceToolContext,
): Promise<ConversationArtifactRecord> {
  if (published.assetId && published.versionId) return published;
  if (published.retentionClass !== "durable_library" || published.visibility !== "library") return published;

  return withResourceMutationLock(
    { userId: published.userId, instanceId: published.instanceId },
    `artifact-user-file:${published.relativePath}`,
    async () => {
      const [previous] = await db.select({ assetId: conversationArtifacts.assetId })
        .from(conversationArtifacts)
        .where(and(
          eq(conversationArtifacts.userId, published.userId),
          eq(conversationArtifacts.projectId, published.scope.projectId),
          eq(conversationArtifacts.instanceId, published.instanceId),
          eq(conversationArtifacts.relativePath, published.relativePath),
          isNotNull(conversationArtifacts.assetId),
        ))
        .orderBy(desc(conversationArtifacts.updatedAt))
        .limit(1);
      const { payload } = await readConversationArtifactPayload({
        artifactId: published.artifactId,
        userId: published.userId,
        instanceId: published.instanceId,
      });
      // reports/ 路径的产出保存时进「报告」文件夹，不在「我的文件」平铺。
      const reportFolderId = isReportRelativePath(published.relativePath)
        ? await ensureDefaultReportFolderId({
            userId: published.userId,
            projectId: published.scope.projectId,
            instanceId: published.instanceId,
          })
        : undefined;
      const save = (assetId?: string) => saveConversationArtifactAsUserAsset({
        userId: published.userId,
        projectId: published.scope.projectId,
        instanceId: published.instanceId,
        assetId,
        ...(reportFolderId ? { folderId: reportFolderId } : {}),
        name: published.title,
        fileName: payload.fileName,
        mimeType: payload.mimeType,
        bytes: Buffer.from(payload.base64, "base64"),
        confirmedByUser: true,
        conversationId: context.conversationId ?? published.scope.conversationId ?? null,
        idempotencyKey: `artifact-user-file:${published.artifactId}`,
      });

      let saved;
      try {
        saved = await save(previous?.assetId ?? undefined);
      } catch (error) {
        if (!previous?.assetId || !(error instanceof UserAssetError) || !["ASSET_ARCHIVED", "ASSET_NOT_FOUND"].includes(error.code)) {
          throw error;
        }
        saved = await save();
      }
      const versionId = saved.currentVersionId;
      if (!versionId) throw new UserAssetError("ASSET_COMMIT_FAILED", "published artifact has no current version");

      await db.update(conversationArtifacts)
        .set({ assetId: saved.assetId, versionId })
        .where(and(
          eq(conversationArtifacts.artifactId, published.artifactId),
          eq(conversationArtifacts.userId, published.userId),
          eq(conversationArtifacts.projectId, published.scope.projectId),
          eq(conversationArtifacts.instanceId, published.instanceId),
        ));
      if (published.retentionClass === "durable_library" && published.kind === "report") {
        await registerReportAssetMapping({
          userId: published.userId,
          projectId: published.scope.projectId,
          instanceId: published.instanceId,
          reportId: published.artifactId,
          title: published.title,
          fileName: published.fileName,
          mimeType: published.mimeType,
          sizeBytes: published.sizeBytes,
          backingAssetId: saved.assetId,
          backingVersionId: versionId,
          readPath: published.relativePath,
        });
      }
      return { ...published, assetId: saved.assetId, versionId };
    },
  );
}

export interface WorkspaceArtifactPublication {
  artifacts: ConversationArtifact[];
  failures: Array<{ relativePath: string; message: string }>;
}

export function artifactPublicationFields(publication: WorkspaceArtifactPublication) {
  return {
    ...(publication.artifacts.length > 0 ? { artifacts: publication.artifacts } : {}),
    ...(publication.failures.length > 0 ? { artifactPublishFailures: publication.failures } : {}),
  };
}
