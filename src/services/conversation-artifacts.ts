import { createHash, randomBytes } from "node:crypto";
import { realpath, stat, readFile } from "node:fs/promises";
import path from "node:path";

import { sqlite } from "../db/index.js";
import { scanForUnsafeContent } from "./svg-sanitizer.js";
import { recordArtifactEvent, recordArtifactLibraryListEvent } from "./artifact-events.js";
import { withArtifactPathLock } from "./artifact-path-lock.js";
import { getCurrentTurnId, getCurrentTurnStart } from "./conversation-turns.js";
import { recordFileLifecycleEvent } from "./file-lifecycle-audit.js";
import { registerReportAssetMapping, registerReportAssetMappingUnderScopeLock } from "./report-asset-mappings.js";
import { withResourceMutationLock } from "./resource-mutation-lock.js";
import { scopeStorageLockKey } from "./user-storage-quota.js";
import { validateAutomationSpreadsheet } from "./automation-spreadsheet.js";
import { resolveProjectStorageRoot } from "./project-storage-root.js";
import { DEFAULT_PROJECT_ID } from "../lib/user-context.js";
import { validateReportKey } from "../lib/periodic-review-backend.js";
import {
  createUserAsset,
  ensureDefaultReportFolderId,
  getUserAsset,
  readUserAssetVersion,
  uploadUserAssetVersion,
  userAssetVersionSizeBytes,
  type UserAssetDescriptor,
} from "./user-assets.js";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export const ARTIFACT_PREVIEWABLE_MIME_TYPES = [
  "image/svg+xml",
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/pdf",
  "text/plain",
  "text/markdown",
  "text/html",
  "application/yaml",
  "application/json",
  "text/csv",
  XLSX_MIME,
] as const;

const EXT_MIME_MAP: Record<string, string> = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".html": "text/html",
  ".htm": "text/html",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".txt": "text/plain",
  ".json": "application/json",
  ".csv": "text/csv",
  ".xlsx": XLSX_MIME,
};

const MIME_PREVIEW_MODE: Record<string, ConversationArtifact["previewMode"]> = {
  "image/svg+xml": "image",
  "image/png": "image",
  "image/jpeg": "image",
  "image/webp": "image",
  "application/pdf": "pdf",
  "text/plain": "text",
  "text/markdown": "markdown",
  "text/html": "html",
  "application/yaml": "text",
  "application/json": "text",
  "text/csv": "table",
  [XLSX_MIME]: "unsupported",
};

const KIND_BY_MIME: Record<string, ConversationArtifact["kind"]> = {
  "image/svg+xml": "chart",
  "image/png": "chart",
  "image/jpeg": "chart",
  "image/webp": "chart",
  "application/pdf": "document",
  "text/plain": "data",
  "text/markdown": "report",
  "text/html": "report",
  "application/yaml": "data",
  "application/json": "data",
  "text/csv": "data",
  [XLSX_MIME]: "data",
};

const TEXT_MIME_TYPES = new Set([
  "text/plain",
  "text/markdown",
  "text/html",
  "application/yaml",
  "application/json",
  "text/csv",
  "image/svg+xml",
]);

const MAX_PUBLISH_BYTES = 15 * 1024 * 1024;
/** T-328 轮内写入判定的时钟余量：同机 mtime 与轮开始时间戳的毫秒级抖动。 */
const ARTIFACT_TURN_MTIME_GRACE_MS = 1_000;
const MAX_INLINE_BYTES = 15 * 1024 * 1024;
// HTML renders inside a sandboxed Portal iframe, so it gets a much tighter
// cap than binary media: it is meant for static document previews, not for
// shipping large applications or embedded datasets.
export const MAX_HTML_BYTES = 1 * 1024 * 1024;
const REPORT_ROOT = "reports";
const CONFIG_ROOT = "config";
/** Service-delivery staging area. It is never a user-managed library. */
const DELIVERY_ROOT = "deliveries";

/**
 * Boundary for the durable library. A file at most this many bytes can be
 * promoted to `retention_class = durable_library` (kept forever until the user
 * deletes it). Anything larger is admitted only as `transient_generated` with
 * a 7-day TTL. The threshold is a hard service-layer rule — never let the
 * model decide "this one is important enough to keep". See
 * `docs/portal-file-retention-and-library-governance-work-package.md` §3.2.
 */
export const DURABLE_LIBRARY_MAX_BYTES = 1 * 1024 * 1024; // 1,048,576

/**
 * TTL applied to transient AI-generated artifacts (oversized or non-curated).
 * Same 7-day window as user uploads; re-reading does not extend it.
 */
export const TRANSIENT_ARTIFACT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Curated library directories that backfill scans for existing workspace
 * reports. Anything outside this set is never auto-promoted to the durable
 * library, even if it appears under `reports/`. See work package §4.1.
 */
export const CURATED_LIBRARY_DIRECTORIES = [
  "reports/daily",
  "reports/weekly",
  "reports/monthly",
  "reports/company",
  "reports/html",
  "reports/metrics",
  "reports/memory",
] as const;

/**
 * MIME types admissible to the durable library. The Portal viewer only renders
 * Markdown/HTML inline; image/PDF/text/json/csv are listed here so the file
 * tree can show them with download/Lightbox affordances.
 */
export const DURABLE_LIBRARY_MIME_TYPES = new Set([
  "text/markdown",
  "text/html",
  "image/svg+xml",
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/pdf",
  "text/plain",
  "application/json",
  "text/csv",
  XLSX_MIME,
]);

/** MIME types that the Portal file tree shows but only offers download for. */
const DOWNLOAD_ONLY_MIME_TYPES = new Set([
  "application/pdf",
  "text/plain",
  "application/json",
  "text/csv",
  XLSX_MIME,
]);

const IMAGE_MIME_TYPES = new Set([
  "image/svg+xml",
  "image/png",
  "image/jpeg",
  "image/webp",
]);

export type ArtifactRetentionClass = "durable_library" | "transient_generated" | "reference_only" | "trashed";
export type ArtifactVisibility = "library" | "conversation_only" | "hidden";
export type ArtifactOrigin = "assistant" | "system" | "workspace_backfill" | "legacy";

export interface ArtifactRetentionClassification {
  origin: ArtifactOrigin;
  retentionClass: ArtifactRetentionClass;
  visibility: ArtifactVisibility;
  expiresAt: string | null;
}

/**
 * Determines retention for a freshly published artifact from deterministic
 * service-layer signals only: source, explicit persistence intent, path, size,
 * and MIME. A workspace path alone must not turn an ordinary chat deliverable
 * into a permanent user file. Returns `null` when the row
 * should keep its pre-migration behaviour (e.g. legacy_path records).
 */
export function classifyArtifactRetention(input: {
  source: ConversationArtifactScope["source"];
  relativePath: string;
  sizeBytes: number;
  mimeType: string;
  saveToMyFiles?: boolean;
  now?: Date;
}): ArtifactRetentionClassification | null {
  const now = input.now ?? new Date();
  if (input.source === "legacy_path") {
    return {
      origin: "legacy",
      retentionClass: "reference_only",
      visibility: "conversation_only",
      expiresAt: null,
    };
  }
  const origin: ArtifactOrigin = input.source === "reviews.save" || input.source === "artifacts.publish" ? "assistant" : "system";
  const normalizedPath = input.relativePath.replace(/^\/+/, "");
  const withinCuratedDir = isWithinCuratedLibraryDirectory(normalizedPath);
  const formallyPublishedReport = input.source === "reviews.save"
    || (input.source === "artifacts.publish" && input.saveToMyFiles === true)
    // Backfill is migration-only handling for records that predate explicit
    // save intent; it must not change new chat publication semantics.
    || (input.source === "workspace_backfill" && withinCuratedDir);
  const mimeAllowed = DURABLE_LIBRARY_MIME_TYPES.has(input.mimeType);
  const withinDurableSize = input.sizeBytes <= DURABLE_LIBRARY_MAX_BYTES;
  if (formallyPublishedReport && mimeAllowed && withinDurableSize) {
    return {
      origin,
      retentionClass: "durable_library",
      visibility: "library",
      expiresAt: null,
    };
  }
  // Artifacts that miss the permanent-library path, MIME, or size gates stay
  // readable in the original conversation for 7 days but never enter My Files.
  const expiresAt = new Date(now.getTime() + TRANSIENT_ARTIFACT_RETENTION_MS).toISOString();
  return {
    origin,
    retentionClass: "transient_generated",
    visibility: "conversation_only",
    expiresAt,
  };
}

function isWithinCuratedLibraryDirectory(relativePath: string): boolean {
  const normalized = relativePath.replace(/^\/+/, "");
  for (const dir of CURATED_LIBRARY_DIRECTORIES) {
    if (normalized === dir || normalized.startsWith(`${dir}/`)) return true;
  }
  return false;
}

export interface ConversationArtifact {
  artifactId: string;
  title: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  kind: "report" | "chart" | "data" | "document";
  previewMode: "markdown" | "html" | "image" | "pdf" | "text" | "table" | "unsupported";
  createdAt: string;
  checksum?: string;
  assetId?: string | null;
  versionId?: string | null;
}

export interface ConversationArtifactRecord extends ConversationArtifact {
  userId: string;
  instanceId: string;
  projectId: string;
  assistantId: string;
  conversationId: string | null;
  messageId: string | null;
  source: ConversationArtifactScope["source"];
  relativePath: string;
  scope: ConversationArtifactScope;
  turnId?: string | null;
  origin?: ArtifactOrigin | null;
  retentionClass?: ArtifactRetentionClass | null;
  visibility?: ArtifactVisibility | null;
  expiresAt?: string | null;
  deletedAt?: string | null;
  deletedBy?: string | null;
  deleteReason?: string | null;
  trashRelativePath?: string | null;
  purgeAt?: string | null;
  assetId?: string | null;
  versionId?: string | null;
}

export interface ConversationArtifactScope {
  projectId: string;
  assistantId: string;
  conversationId?: string | null;
  messageId?: string | null;
  source: "reviews.save" | "artifacts.publish" | "legacy_path" | "workspace_backfill";
}

export class ConversationArtifactError extends Error {
  constructor(
    public readonly code:
      | "ARTIFACT_INVALID_PATH"
      | "ARTIFACT_NOT_FOUND"
      | "ARTIFACT_UNSUPPORTED"
      | "ARTIFACT_TOO_LARGE"
      | "ARTIFACT_UNSAFE"
      | "ARTIFACT_SCOPE_MISMATCH"
      | "ARTIFACT_INVALID_CURSOR"
      | "ARTIFACT_EXPIRED"
      | "ARTIFACT_DELETED"
      | "ARTIFACT_NOT_DELETABLE"
      | "ARTIFACT_DELETE_CONFIRMATION_REQUIRED"
      | "ARTIFACT_DELETE_CONFIRMATION_EXPIRED"
      | "ARTIFACT_DELETE_CONFLICT"
      | "ARTIFACT_IDEMPOTENCY_CONFLICT"
      | "ARTIFACT_NOT_FROM_CURRENT_TURN",
    message: string,
  ) {
    super(`${code}:${message}`);
    this.name = "ConversationArtifactError";
  }
}

/** Stable service error used when a scheduled review cannot publish its bytes. */
export class ReviewArtifactPublishError extends Error {
  readonly code = "REVIEW_ARTIFACT_PUBLISH_FAILED" as const;

  constructor(cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause);
    super(`REVIEW_ARTIFACT_PUBLISH_FAILED:${message}`);
    this.name = "ReviewArtifactPublishError";
  }
}

export interface PublishArtifactInput {
  userId: string;
  instanceId: string;
  relativePath: string;
  kind?: ConversationArtifact["kind"];
  title?: string;
  /** Explicit user-requested promotion into My Files. Normal chat deliverables stay transient. */
  saveToMyFiles?: boolean;
  /**
   * T-328：调用方声明「这是用户明确要求交付的已有文件」。轮内 artifacts.publish
   * 默认要求目标文件本轮真实写入过（mtime ≥ 轮开始），该声明是旧文件交付的
   * 唯一放行通道。
   */
  existingFileRequest?: boolean;
  idempotencyKey?: string;
  assetId?: string | null;
  versionId?: string | null;
  scope: Omit<ConversationArtifactScope, "source"> & { source?: ConversationArtifactScope["source"] };
}

/**
 * Shared SELECT column list so the publish/read/list/turn-binding queries all
 * agree on the retention lifecycle fields. Aliases match
 * `ConversationArtifactRecord`. Exported so the deletion service can reuse
 * the exact same projection.
 */
export const ARTIFACT_SELECT_COLUMNS = [
  "artifact_id AS artifactId",
  "user_id AS userId",
  "instance_id AS instanceId",
  "project_id AS projectId",
  "assistant_id AS assistantId",
  "conversation_id AS conversationId",
  "message_id AS messageId",
  "turn_id AS turnId",
  "source",
  "kind",
  "preview_mode AS previewMode",
  "title",
  "file_name AS fileName",
  "mime_type AS mimeType",
  "relative_path AS relativePath",
  "size_bytes AS sizeBytes",
  "checksum",
  "asset_id AS assetId",
  "version_id AS versionId",
  "created_at AS createdAt",
  "origin",
  "retention_class AS retentionClass",
  "visibility",
  "expires_at AS expiresAt",
  "deleted_at AS deletedAt",
  "deleted_by AS deletedBy",
  "delete_reason AS deleteReason",
  "trash_relative_path AS trashRelativePath",
  "purge_at AS purgeAt",
].join(",\n           ");

function existingArtifactForIdempotencyKey(input: {
  userId: string;
  instanceId: string;
  idempotencyKey: string;
}): ConversationArtifactRecord | undefined {
  return sqlite
    .prepare(
      `SELECT ${ARTIFACT_SELECT_COLUMNS}
       FROM conversation_artifacts
       WHERE user_id = ? AND instance_id = ? AND idempotency_key = ?
       LIMIT 1`
    )
    .get(input.userId, input.instanceId, input.idempotencyKey) as ConversationArtifactRecord | undefined;
}

function assertIdempotencyMatch(
  existing: ConversationArtifactRecord,
  input: {
    userId: string;
    instanceId: string;
    projectId: string;
    assistantId: string;
    source: ConversationArtifactScope["source"];
    relativePath: string;
    mimeType: string;
    checksum: string;
    idempotencyKey: string;
  },
): void {
  const row = existing as ConversationArtifactRecord & {
    projectId?: string;
    assistantId?: string;
    source?: string;
  };
  if (
    existing.userId !== input.userId
    || existing.instanceId !== input.instanceId
    || row.projectId !== input.projectId
    || row.assistantId !== input.assistantId
    || row.source !== input.source
    || existing.relativePath !== input.relativePath
    || existing.mimeType !== input.mimeType
    || existing.checksum !== input.checksum
  ) {
    throw new ConversationArtifactError("ARTIFACT_IDEMPOTENCY_CONFLICT", input.idempotencyKey);
  }
}

function isUniqueConstraint(error: unknown): boolean {
  return typeof error === "object"
    && error !== null
    && "code" in error
    && String((error as { code?: unknown }).code).startsWith("SQLITE_CONSTRAINT");
}

/**
 * Registers a workspace file as a first-class artifact. During the internal
 * development phase, files under `reports/` and `config/` are deliverable.
 * This function never accepts absolute paths and does not write to the
 * workspace.
 */
export async function publishConversationArtifact(input: PublishArtifactInput): Promise<ConversationArtifactRecord> {
  const source = input.scope.source ?? "artifacts.publish";
  const idempotencyKey = input.idempotencyKey?.trim() || null;
  if (idempotencyKey && idempotencyKey.length > 500) {
    throw new ConversationArtifactError("ARTIFACT_IDEMPOTENCY_CONFLICT", "idempotency key is too long");
  }
  const relativePath = source === "legacy_path"
    ? normalizeReportPath(input.relativePath)
    : normalizeArtifactPath(input.relativePath);
  const workspacePath = await resolveProjectStorageRoot({ userId: input.userId, projectId: input.scope.projectId, instanceId: input.instanceId });
  const targetPath = path.resolve(workspacePath, relativePath);

  let realWorkspacePath: string;
  let realTargetPath: string;
  try {
    [realWorkspacePath, realTargetPath] = await Promise.all([realpath(workspacePath), realpath(targetPath)]);
  } catch {
    throw new ConversationArtifactError("ARTIFACT_NOT_FOUND", relativePath);
  }
  if (!isWithin(realWorkspacePath, realTargetPath)) {
    throw new ConversationArtifactError("ARTIFACT_INVALID_PATH", relativePath);
  }

  const extension = path.extname(realTargetPath).toLowerCase();
  const inferredMime = EXT_MIME_MAP[extension];
  if (!inferredMime) {
    throw new ConversationArtifactError("ARTIFACT_UNSUPPORTED", extension || "no extension");
  }

  const fileStat = await stat(realTargetPath);
  if (!fileStat.isFile()) {
    throw new ConversationArtifactError("ARTIFACT_NOT_FOUND", relativePath);
  }
  // T-328 轮内写入不变量：artifacts.publish 在活动轮里发布的文件必须本轮真实
  // 写入过（mtime ≥ 轮开始）。服务是事实源——conversation_turn_active.started_at
  // 与文件 mtime 都可判定。拦下重试轮把上一轮死前生成的遗产文件当本轮产物发布
  // （8-19 21:57 事件）。仅约束 agent 面向的 artifacts.publish：reviews.save /
  // legacy_path / workspace_backfill 有各自的写入语义，不在本判定范围。用户明确
  // 要求交付已有文件时，调用方传 existingFileRequest 显式声明后放行。
  if (source === "artifacts.publish" && !input.existingFileRequest && input.scope.conversationId) {
    const activeTurn = getCurrentTurnStart({
      userId: input.userId,
      instanceId: input.instanceId,
      conversationId: input.scope.conversationId,
    });
    if (activeTurn && fileStat.mtimeMs + ARTIFACT_TURN_MTIME_GRACE_MS < Date.parse(activeTurn.startedAt)) {
      throw new ConversationArtifactError("ARTIFACT_NOT_FROM_CURRENT_TURN", relativePath);
    }
  }
  const maxPublishBytes = inferredMime === "text/html" ? MAX_HTML_BYTES : MAX_PUBLISH_BYTES;
  if (fileStat.size > maxPublishBytes) {
    throw new ConversationArtifactError("ARTIFACT_TOO_LARGE", String(fileStat.size));
  }

  const raw = await readFile(realTargetPath);
  const checksum = sha256Hex(raw);
  const { mimeType, sanitizedBase64 } = await prepareArtifactPayload(inferredMime, raw);
  const sizeBytes = sanitizedBase64 ? Buffer.from(sanitizedBase64, "base64").length : raw.length;
  if (sizeBytes > maxPublishBytes) {
    throw new ConversationArtifactError("ARTIFACT_TOO_LARGE", String(sizeBytes));
  }

  const artifactId = await nextArtifactId();
  const now = new Date().toISOString();
  const fileName = path.basename(realTargetPath);
  const kind = input.kind ?? KIND_BY_MIME[mimeType] ?? "document";
  const previewMode = MIME_PREVIEW_MODE[mimeType] ?? "unsupported";
  const title = (input.title ?? fileName).trim().slice(0, 200) || fileName;
  const scopeConversationId = input.scope.conversationId ?? null;
  // Look up the active turnId at publish time. The MCP service-tools server
  // runs in a different process from the conversation-log service, so we
  // read the marker from SQLite. When this publish fires inside an ACP turn
  // (the normal case), this returns the user-message requestId that
  // `chatViaConversationLog` recorded via `markTurnStart`. When fired
  // outside of a turn (e.g. a legacy path publish from the Portal), it
  // returns null and the artifact stays unbound to any specific message
  // until the next turn — which is the safe default.
  const turnId = scopeConversationId
    ? getCurrentTurnId({
        userId: input.userId,
        instanceId: input.instanceId,
        conversationId: scopeConversationId,
      })
    : null;
  const scope: ConversationArtifactScope = {
    projectId: input.scope.projectId,
    assistantId: input.scope.assistantId,
    conversationId: scopeConversationId,
    messageId: input.scope.messageId ?? null,
    source,
  };

  if (idempotencyKey) {
    const existing = existingArtifactForIdempotencyKey({
      userId: input.userId,
      instanceId: input.instanceId,
      idempotencyKey,
    });
    if (existing) {
      assertIdempotencyMatch(existing, {
        userId: input.userId,
        instanceId: input.instanceId,
        projectId: scope.projectId,
        assistantId: scope.assistantId,
        source,
        relativePath,
        mimeType,
        checksum,
        idempotencyKey,
      });
      return existing;
    }
  }

  // Compute retention once at write time. The library list and the read path
  // consult these columns directly rather than re-inferring from source/size
  // on every call, so backfill only has to populate the columns once.
  const classification = classifyArtifactRetention({
    source: scope.source,
    relativePath,
    sizeBytes,
    mimeType,
    saveToMyFiles: input.saveToMyFiles,
  });

  const record: ConversationArtifactRecord = {
    artifactId,
    title,
    fileName,
    mimeType,
    sizeBytes,
    kind,
    previewMode,
    createdAt: now,
    checksum,
    userId: input.userId,
    instanceId: input.instanceId,
    projectId: scope.projectId,
    assistantId: scope.assistantId,
    conversationId: scope.conversationId ?? null,
    messageId: scope.messageId ?? null,
    source: scope.source,
    relativePath,
    scope,
    turnId,
    assetId: input.assetId ?? null,
    versionId: input.versionId ?? null,
    origin: classification?.origin ?? null,
    retentionClass: classification?.retentionClass ?? null,
    visibility: classification?.visibility ?? null,
    expiresAt: classification?.expiresAt ?? null,
  };

  const insertArtifact = () => sqlite
      .prepare(
        `INSERT INTO conversation_artifacts (
         artifact_id, user_id, instance_id, project_id, assistant_id,
         conversation_id, message_id, turn_id, source, kind, preview_mode,
         title, file_name, mime_type, relative_path, size_bytes, checksum, asset_id, version_id, idempotency_key,
         created_at, updated_at,
         origin, retention_class, visibility, expires_at
       ) VALUES (
         @artifactId, @userId, @instanceId, @projectId, @assistantId,
         @conversationId, @messageId, @turnId, @source, @kind, @previewMode,
         @title, @fileName, @mimeType, @relativePath, @sizeBytes, @checksum, @assetId, @versionId, @idempotencyKey,
         @createdAt, @updatedAt,
         @origin, @retentionClass, @visibility, @expiresAt
       )
       ON CONFLICT(artifact_id) DO UPDATE SET
         updated_at = excluded.updated_at,
         title = excluded.title,
         file_name = excluded.file_name,
         mime_type = excluded.mime_type,
         relative_path = excluded.relative_path,
         size_bytes = excluded.size_bytes,
         checksum = excluded.checksum,
         asset_id = COALESCE(excluded.asset_id, conversation_artifacts.asset_id),
         version_id = COALESCE(excluded.version_id, conversation_artifacts.version_id),
         idempotency_key = COALESCE(excluded.idempotency_key, conversation_artifacts.idempotency_key),
         turn_id = COALESCE(excluded.turn_id, conversation_artifacts.turn_id),
         origin = COALESCE(excluded.origin, conversation_artifacts.origin),
         retention_class = COALESCE(excluded.retention_class, conversation_artifacts.retention_class),
         visibility = COALESCE(excluded.visibility, conversation_artifacts.visibility),
         expires_at = COALESCE(excluded.expires_at, conversation_artifacts.expires_at)`
      )
      .run({
        artifactId,
        userId: input.userId,
        instanceId: input.instanceId,
        projectId: scope.projectId,
        assistantId: scope.assistantId,
        conversationId: scope.conversationId ?? null,
        messageId: scope.messageId ?? null,
        turnId,
        source: scope.source,
        kind,
        previewMode,
        title,
        fileName,
        mimeType,
        relativePath: record.relativePath,
        sizeBytes,
        checksum,
        assetId: input.assetId ?? null,
        versionId: input.versionId ?? null,
        idempotencyKey,
        createdAt: now,
        updatedAt: now,
        origin: classification?.origin ?? null,
        retentionClass: classification?.retentionClass ?? null,
        visibility: classification?.visibility ?? null,
        expiresAt: classification?.expiresAt ?? null,
      });

  const isMappedReport = classification?.retentionClass === "durable_library" && kind === "report";
  try {
    if (isMappedReport) {
      const storageScope = { userId: input.userId, projectId: scope.projectId, instanceId: input.instanceId };
      await withResourceMutationLock(storageScope, scopeStorageLockKey(storageScope), async () => {
        sqlite.transaction(() => {
          insertArtifact();
          registerReportAssetMappingUnderScopeLock({
            ...storageScope,
            reportId: artifactId,
            title,
            fileName,
            mimeType,
            sizeBytes,
            backingAssetId: input.assetId ?? null,
            backingVersionId: input.versionId ?? null,
            readPath: relativePath,
          });
        })();
      });
    } else {
      insertArtifact();
    }
  } catch (error) {
    if (idempotencyKey && isUniqueConstraint(error)) {
      const existing = existingArtifactForIdempotencyKey({
        userId: input.userId,
        instanceId: input.instanceId,
        idempotencyKey,
      });
      if (existing) {
        assertIdempotencyMatch(existing, {
          userId: input.userId,
          instanceId: input.instanceId,
          projectId: scope.projectId,
          assistantId: scope.assistantId,
          source,
          relativePath,
          mimeType,
          checksum,
          idempotencyKey,
        });
        return existing;
      }
    }
    throw error;
  }

  if (classification) {
    recordFileLifecycleEvent({
      entityType: "artifact",
      entityId: artifactId,
      userId: input.userId,
      instanceId: input.instanceId,
      event: "artifact.classified",
      status: "success",
      summary: {
        source: scope.source,
        retentionClass: classification.retentionClass,
        visibility: classification.visibility,
        sizeBytes,
        expiresAt: classification.expiresAt,
      },
    });
  }

  return record;
}

export interface PublishServiceOwnedReviewArtifactInput {
  userId: string;
  instanceId: string;
  projectId: string;
  assistantId: string;
  conversationId?: string | null;
  kind: "weekly" | "monthly";
  reportKey: string;
  content: string;
  /** 可选：自包含 HTML 可视化报告；提供时额外发布 reports/<kind>/<reportKey>.html 变体。 */
  html?: string;
  title?: string;
}

export interface PublishServiceOwnedReviewArtifactResult {
  artifact: ConversationArtifactRecord;
  htmlArtifact?: ConversationArtifactRecord;
}

export interface ReviewArtifactPublicationLookup {
  userId: string;
  instanceId: string;
  kind: "daily" | "weekly" | "monthly";
  reportKey: string;
  conversationId: string;
  updatedAfter: string;
}

/** Read-only completion proof for a scheduled review run. */
/** 按 id + scope 读取一条未删除的产物：已发布结果被再次请求时复用，不重复生成。 */
export function findConversationArtifactById(input: { userId: string; instanceId: string; artifactId: string }): ConversationArtifactRecord | null {
  const row = sqlite.prepare(`
    SELECT ${ARTIFACT_SELECT_COLUMNS}
    FROM conversation_artifacts
    WHERE user_id = ? AND instance_id = ? AND artifact_id = ? AND deleted_at IS NULL
    LIMIT 1
  `).get(input.userId, input.instanceId, input.artifactId) as ConversationArtifactRecord | undefined;
  return row ?? null;
}

export function hasReviewArtifactPublication(input: ReviewArtifactPublicationLookup): boolean {
  const relativePath = `reports/${input.kind}/${input.reportKey}.md`;
  const row = sqlite.prepare(`
    SELECT artifact_id AS artifactId
    FROM conversation_artifacts
    WHERE user_id = ? AND instance_id = ? AND source = 'reviews.save'
      AND conversation_id = ? AND relative_path = ? AND deleted_at IS NULL
      AND updated_at >= ?
    ORDER BY updated_at DESC
    LIMIT 1
  `).get(
    input.userId,
    input.instanceId,
    input.conversationId,
    relativePath,
    input.updatedAfter,
  ) as { artifactId: string } | undefined;
  return Boolean(row);
}

interface ReviewArtifactVariant {
  extension: "md" | "html";
  mimeType: "text/markdown" | "text/html";
  previewMode: "markdown" | "html";
  content: string;
  title: string;
  maxBytes: number;
}

/** 发布单个变体（markdown 正文或 html 可视化报告）；幂等键、锁与资产版本语义按变体独立。 */
async function publishReviewArtifactVariant(
  input: PublishServiceOwnedReviewArtifactInput,
  variant: ReviewArtifactVariant,
): Promise<ConversationArtifactRecord> {
  const relativePath = `reports/${input.kind}/${input.reportKey}.${variant.extension}`;
  const idempotencyKey = `reviews.save:${input.kind}:${input.reportKey}${variant.extension === "html" ? ":html" : ""}`;
  const scope = {
    userId: input.userId,
    projectId: input.projectId,
    instanceId: input.instanceId,
  };
  const fileName = `${input.reportKey}.${variant.extension}`;

  try {
    const keyError = validateReportKey(input.kind, input.reportKey);
    if (keyError) throw new ConversationArtifactError("ARTIFACT_INVALID_PATH", keyError);
    const raw = Buffer.from(variant.content, "utf8");
    if (!raw.length) throw new ConversationArtifactError("ARTIFACT_UNSAFE", "review content is empty");
    if (raw.length > variant.maxBytes || raw.length > DURABLE_LIBRARY_MAX_BYTES) {
      throw new ConversationArtifactError("ARTIFACT_TOO_LARGE", String(raw.length));
    }
    const prepared = await prepareArtifactPayload(variant.mimeType, raw);
    const mimeType = prepared.mimeType;
    const checksum = sha256Hex(raw);
    const title = variant.title.trim().slice(0, 200);
    const classification = classifyArtifactRetention({
      source: "reviews.save",
      relativePath,
      sizeBytes: raw.length,
      mimeType,
    });
    const versionKey = `${idempotencyKey}:version:${checksum}`;

    // This logical-key lock is intentionally separate from the storage lock
    // acquired by user-assets and report mappings. It serializes retries for
    // one review without blocking unrelated assets for the same user.
    return await withResourceMutationLock(
      scope,
      `service-review-artifact:${input.kind}:${input.reportKey}:${variant.extension}`,
      async () => {
        const existing = sqlite.prepare(
          `SELECT ${ARTIFACT_SELECT_COLUMNS}
           FROM conversation_artifacts
           WHERE user_id = ? AND instance_id = ? AND idempotency_key = ?
           LIMIT 1`,
        ).get(input.userId, input.instanceId, idempotencyKey) as ConversationArtifactRecord | undefined;

        if (existing && (
          existing.projectId !== input.projectId
          || existing.assistantId !== input.assistantId
          || existing.source !== "reviews.save"
          || existing.relativePath !== relativePath
        )) {
          throw new ConversationArtifactError("ARTIFACT_IDEMPOTENCY_CONFLICT", idempotencyKey);
        }

        let asset: UserAssetDescriptor | null = null;
        if (existing?.assetId) {
          const candidate = await getUserAsset({ ...scope, assetId: existing.assetId });
          // Never append service output to an asset whose head is user-owned.
          // A fresh scoped system asset keeps a user's own asset untouched.
          if (candidate?.status === "active" && candidate.currentVersion?.source === "system") {
            asset = candidate;
          }
        }

        if (asset && asset.currentVersion?.checksum !== checksum) {
          asset = await uploadUserAssetVersion({
            ...scope,
            assetId: asset.assetId,
            fileName: fileName,
            mimeType,
            bytes: raw,
            expectedVersionId: asset.currentVersionId,
            source: "system",
            conversationId: input.conversationId ?? null,
            idempotencyKey: versionKey,
          });
        } else if (!asset) {
          const assetKey = existing?.assetId
            ? `${idempotencyKey}:replacement:${checksum}`
            : `${idempotencyKey}:asset`;
          // 报告产出默认归组：周/月复盘 system 资产进「报告」文件夹（2026-10-08）。
          const reportFolderId = await ensureDefaultReportFolderId(scope);
          asset = await createUserAsset({
            ...scope,
            ...(reportFolderId ? { folderId: reportFolderId } : {}),
            name: title,
            fileName: fileName,
            mimeType,
            bytes: raw,
            source: "system",
            conversationId: input.conversationId ?? null,
            idempotencyKey: assetKey,
          });
        }

        const versionId = asset.currentVersionId;
        if (!versionId) throw new Error("service-owned review asset has no current version");
        const artifactId = existing?.artifactId ?? await nextArtifactId();
        const now = new Date().toISOString();
        const turnId = input.conversationId
          ? getCurrentTurnId({ userId: input.userId, instanceId: input.instanceId, conversationId: input.conversationId })
          : null;

        if (existing) {
          sqlite.prepare(
            `UPDATE conversation_artifacts
             SET conversation_id = ?, title = ?, file_name = ?, mime_type = ?, relative_path = ?, size_bytes = ?, checksum = ?,
                 asset_id = ?, version_id = ?, updated_at = ?, turn_id = ?,
                 origin = ?, retention_class = ?, visibility = ?, expires_at = ?
             WHERE artifact_id = ? AND user_id = ? AND instance_id = ?`,
          ).run(
            input.conversationId ?? null,
            title,
            fileName,
            mimeType,
            relativePath,
            raw.length,
            checksum,
            asset.assetId,
            versionId,
            now,
            turnId,
            classification?.origin ?? null,
            classification?.retentionClass ?? null,
            classification?.visibility ?? null,
            classification?.expiresAt ?? null,
            artifactId,
            input.userId,
            input.instanceId,
          );
        } else {
          sqlite.prepare(
            `INSERT INTO conversation_artifacts (
               artifact_id, user_id, instance_id, project_id, assistant_id,
               conversation_id, message_id, turn_id, source, kind, preview_mode,
               title, file_name, mime_type, relative_path, size_bytes, checksum, asset_id, version_id, idempotency_key,
               created_at, updated_at, origin, retention_class, visibility, expires_at
             ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 'reviews.save', 'report', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            artifactId,
            input.userId,
            input.instanceId,
            input.projectId,
            input.assistantId,
            input.conversationId ?? null,
            turnId,
            variant.previewMode,
            title,
            fileName,
            mimeType,
            relativePath,
            raw.length,
            checksum,
            asset.assetId,
            versionId,
            idempotencyKey,
            now,
            now,
            classification?.origin ?? null,
            classification?.retentionClass ?? null,
            classification?.visibility ?? null,
            classification?.expiresAt ?? null,
          );
        }

        await registerReportAssetMapping({
          ...scope,
          reportId: artifactId,
          title,
          fileName: fileName,
          mimeType,
          sizeBytes: raw.length,
          backingAssetId: asset.assetId,
          backingVersionId: versionId,
          readPath: relativePath,
        });

        recordFileLifecycleEvent({
          entityType: "artifact",
          entityId: artifactId,
          userId: input.userId,
          instanceId: input.instanceId,
          event: "artifact.classified",
          status: "success",
          summary: {
            source: "reviews.save",
            retentionClass: classification?.retentionClass ?? null,
            visibility: classification?.visibility ?? null,
            sizeBytes: raw.length,
            expiresAt: classification?.expiresAt ?? null,
            serviceOwned: true,
          },
        });

        const result = requireRecord(
          sqlite.prepare(`SELECT ${ARTIFACT_SELECT_COLUMNS} FROM conversation_artifacts WHERE artifact_id = ?`).get(artifactId) as ConversationArtifactRecord | undefined,
        );
        return {
          ...result,
          scope: {
            projectId: input.projectId,
            assistantId: input.assistantId,
            conversationId: input.conversationId ?? null,
            messageId: null,
            source: "reviews.save" as const,
          },
        };
      },
    );
  } catch (error) {
    if (error instanceof ReviewArtifactPublishError) throw error;
    throw new ReviewArtifactPublishError(error);
  }
}

/**
 * Publishes a Mastra periodic review from its already validated content.
 *
 * Mastra periodic reviews are service-owned records and do not have a
 * workspace file to read. The bytes are committed to a scoped system asset,
 * while the artifact keeps the normal reports/<kind>/ display path for the
 * Portal library. The backing asset is authoritative on reads; the user's
 * reports directory is never created or overwritten.
 *
 * The logical review key is the artifact idempotency key. Re-publishing the
 * same key updates the same artifact and mapping, appending a new asset
 * version only when the content changes. When `html` is provided, an
 * additional `reports/<kind>/<reportKey>.html` visualization variant is
 * published under the same conversation and scope (idempotency key suffixed
 * with `:html`); any failure of either variant throws so scheduled runs can
 * retry idempotently.
 */
export async function publishServiceOwnedReviewArtifact(
  input: PublishServiceOwnedReviewArtifactInput,
): Promise<PublishServiceOwnedReviewArtifactResult> {
  try {
    const title = (input.title ?? `${input.kind === "weekly" ? "周" : "月"}复盘 ${input.reportKey}`).trim().slice(0, 200);
    const artifact = await publishReviewArtifactVariant(input, {
      extension: "md",
      mimeType: "text/markdown",
      previewMode: "markdown",
      content: input.content,
      title,
      maxBytes: MAX_INLINE_BYTES,
    });
    let htmlArtifact: ConversationArtifactRecord | undefined;
    if (input.html !== undefined) {
      htmlArtifact = await publishReviewArtifactVariant(input, {
        extension: "html",
        mimeType: "text/html",
        previewMode: "html",
        content: input.html,
        title: `${title} · 可视化报告`,
        maxBytes: MAX_HTML_BYTES,
      });
    }
    return { artifact, htmlArtifact };
  } catch (error) {
    if (error instanceof ReviewArtifactPublishError) throw error;
    throw new ReviewArtifactPublishError(error);
  }
}

export interface ReadArtifactPayload {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  base64: string;
  checksum?: string;
  sanitized: boolean;
}

/**
 * Looks up an artifact by id under the caller's user/instance scope, reads the
 * underlying workspace file with symlink/path-escape protection, and returns a
 * base64 payload. SVG content is always returned sanitized so it is safe for
 * inline Portal rendering; the caller is still expected to isolate the preview
 * surface (sandbox iframe).
 */
export async function readConversationArtifactPayload(input: {
  artifactId: string;
  userId: string;
  instanceId?: string;
}): Promise<{ descriptor: ConversationArtifactRecord; payload: ReadArtifactPayload }> {
  const initialRecord = requireRecord(
    sqlite
      .prepare(
        `SELECT ${ARTIFACT_SELECT_COLUMNS}
         FROM conversation_artifacts
         WHERE artifact_id = ?`
      )
      .get(input.artifactId) as ConversationArtifactRecord | undefined,
  );
  if (initialRecord.userId !== input.userId) {
    throw new ConversationArtifactError("ARTIFACT_SCOPE_MISMATCH", input.artifactId);
  }
  if (input.instanceId && initialRecord.instanceId !== input.instanceId) {
    throw new ConversationArtifactError("ARTIFACT_SCOPE_MISMATCH", input.artifactId);
  }
  return withArtifactPathLock(initialRecord.userId, initialRecord.relativePath, async () => {
    // Re-read after acquiring the lock so a delete that won the race cannot
    // leave this read using stale lifecycle fields.
    const record = requireRecord(
      sqlite
        .prepare(`SELECT ${ARTIFACT_SELECT_COLUMNS} FROM conversation_artifacts WHERE artifact_id = ?`)
        .get(input.artifactId) as ConversationArtifactRecord | undefined,
    );
    if (record.deletedAt) throw new ConversationArtifactError("ARTIFACT_DELETED", input.artifactId);
    if (record.expiresAt && new Date(record.expiresAt).getTime() <= Date.now()) {
      throw new ConversationArtifactError("ARTIFACT_EXPIRED", input.artifactId);
    }

    // Service-owned reviews have no reports/<kind>/<key>.md workspace file.
    // When a backing version is present it is authoritative, which also
    // prevents a same-path user file from shadowing the published content.
    if (record.source === "reviews.save" && record.assetId && record.versionId) {
      const backing = await readUserAssetVersion({
        userId: record.userId,
        projectId: record.projectId,
        instanceId: record.instanceId,
        assetId: record.assetId,
        versionId: record.versionId,
      });
      const raw = backing.bytes;
      if (record.checksum && sha256Hex(raw) !== record.checksum) {
        throw new ConversationArtifactError("ARTIFACT_UNSAFE", "backing asset checksum mismatch");
      }
      const { mimeType, sanitizedBase64, sanitized } = await prepareArtifactPayload(record.mimeType, raw);
      const bytes = sanitizedBase64 ? Buffer.from(sanitizedBase64, "base64") : raw;
      if (bytes.length > MAX_INLINE_BYTES) throw new ConversationArtifactError("ARTIFACT_TOO_LARGE", String(bytes.length));
      return {
        descriptor: record,
        payload: {
          fileName: record.fileName,
          mimeType,
          sizeBytes: bytes.length,
          base64: bytes.toString("base64"),
          checksum: record.checksum ?? undefined,
          sanitized,
        },
      };
    }

    const workspacePath = await resolveProjectStorageRoot({ userId: record.userId, projectId: record.projectId, instanceId: record.instanceId });
    const relativePath = normalizeArtifactPath(record.relativePath);
    const targetPath = path.resolve(workspacePath, relativePath);
    let realWorkspacePath: string;
    let realTargetPath: string;
    try {
      [realWorkspacePath, realTargetPath] = await Promise.all([realpath(workspacePath), realpath(targetPath)]);
    } catch {
      throw new ConversationArtifactError("ARTIFACT_NOT_FOUND", relativePath);
    }
    if (!isWithin(realWorkspacePath, realTargetPath)) {
      throw new ConversationArtifactError("ARTIFACT_INVALID_PATH", relativePath);
    }
    const fileStat = await stat(realTargetPath);
    if (!fileStat.isFile()) throw new ConversationArtifactError("ARTIFACT_NOT_FOUND", relativePath);
    const maxInlineBytes = record.mimeType === "text/html" ? MAX_HTML_BYTES : MAX_INLINE_BYTES;
    if (fileStat.size > maxInlineBytes) {
      throw new ConversationArtifactError("ARTIFACT_TOO_LARGE", String(fileStat.size));
    }
    const raw = await readFile(realTargetPath);
    if (record.checksum && sha256Hex(raw) !== record.checksum) {
      throw new ConversationArtifactError("ARTIFACT_UNSAFE", "checksum mismatch");
    }
    const { mimeType, sanitizedBase64, sanitized } = await prepareArtifactPayload(record.mimeType, raw);
    const bytes = sanitizedBase64 ? Buffer.from(sanitizedBase64, "base64") : raw;
    return {
      descriptor: record,
      payload: {
        fileName: record.fileName,
        mimeType,
        sizeBytes: bytes.length,
        base64: bytes.toString("base64"),
        checksum: record.checksum ?? undefined,
        sanitized,
      },
    };
  });
}

/**
 * Resolves a legacy `/home/claude/.../reports/...` or relative `reports/...`
 * path to a stable descriptor for the current scope. The relative path is
 * validated but not registered for cross-scope reuse; only the current caller's
 * scope can re-open the same legacy URL within the same session.
 */
export async function publishLegacyPathArtifact(input: {
  userId: string;
  instanceId: string;
  projectId: string;
  assistantId: string;
  conversationId?: string | null;
  relativePath: string;
}): Promise<ConversationArtifactRecord> {
  return publishConversationArtifact({
    userId: input.userId,
    instanceId: input.instanceId,
    relativePath: input.relativePath,
    scope: {
      projectId: input.projectId,
      assistantId: input.assistantId,
      conversationId: input.conversationId ?? null,
      source: "legacy_path",
    },
  });
}

export function findArtifactsForMessage(input: {
  userId: string;
  instanceId: string;
  conversationId: string;
  messageId: string;
}): ConversationArtifactRecord[] {
  const rows = sqlite
    .prepare(
      `SELECT ${ARTIFACT_SELECT_COLUMNS}
       FROM conversation_artifacts
       WHERE user_id = ? AND instance_id = ? AND conversation_id = ? AND message_id = ?
       ORDER BY created_at ASC, artifact_id ASC`
    )
    .all(input.userId, input.instanceId, input.conversationId, input.messageId) as ConversationArtifactRecord[];
  return rows;
}

/**
 * Finds artifacts bound to a specific turn. Used by the conversation-log
 * service to attach artifacts deterministically to the assistant reply
 * that owns the turn. Selection is keyed on the explicit `turn_id` rather
 * than `message_id IS NULL` so concurrent or interleaved turns cannot
 * cross-attach.
 */
export function findArtifactsForTurn(input: {
  userId: string;
  instanceId: string;
  conversationId: string;
  turnId: string;
}): ConversationArtifactRecord[] {
  const rows = sqlite
    .prepare(
      `SELECT ${ARTIFACT_SELECT_COLUMNS}
       FROM conversation_artifacts
       WHERE user_id = ? AND instance_id = ? AND conversation_id = ? AND turn_id = ?
       ORDER BY created_at ASC, artifact_id ASC`
    )
    .all(input.userId, input.instanceId, input.conversationId, input.turnId) as ConversationArtifactRecord[];
  return rows;
}

export interface ArtifactLibraryItem {
  artifactId: string;
  title: string;
  fileName: string;
  /** Safe display path under `reports/`, without the `reports/` prefix. */
  displayPath: string;
  directorySegments: string[];
  mimeType: string;
  previewMode: "markdown" | "html" | "image" | "pdf" | "text" | "table" | "unsupported";
  sizeBytes: number;
  createdAt: string;
  updatedAt: string;
  checksum?: string;
  /**
   * Curated category derived from the curated directory the file lives in.
   * Lets the Portal file tree group items without re-deriving the mapping.
   * `other` covers formal `artifacts.publish` files outside the fixed dirs.
   */
  category: ArtifactLibraryCategory;
  /** True when the Portal should show a download affordance instead of a preview. */
  downloadable: boolean;
  /**
   * Routing hint for the Portal: `document` opens a tab, `image` opens the
   * Lightbox, `download` is download-only.
   */
  openRoute: "document" | "image" | "download";
}

export type ArtifactLibraryCategory =
  | "daily"
  | "weekly"
  | "monthly"
  | "company"
  | "html"
  | "metrics"
  | "memory"
  | "other";

export interface ArtifactLibraryListResult {
  items: ArtifactLibraryItem[];
  nextCursor?: string;
}

const LIBRARY_DEFAULT_LIMIT = 200;
const LIBRARY_MAX_LIMIT = 500;
const LIBRARY_TEMP_BACKUP_SUFFIXES = ["~", ".tmp", ".temp", ".bak", ".swp"];
const LIBRARY_PREVIEW_MODES = new Set(["markdown", "html", "image", "pdf", "text", "table", "unsupported"]);

interface LibraryRow {
  artifactId: string;
  source: string;
  previewMode: string;
  title: string;
  fileName: string;
  mimeType: string;
  relativePath: string;
  sizeBytes: number;
  checksum: string | null;
  assetId: string | null;
  versionId: string | null;
  createdAt: string;
  updatedAt: string;
  origin: string | null;
  retentionClass: string | null;
  visibility: string | null;
  expiresAt: string | null;
  deletedAt: string | null;
}

interface LibraryCursor {
  u: string;
  a: string;
}

/**
 * Lists the curated, read-only artifact library for one user + instance. The
 * library is a virtual document tree built from the authoritative artifact
 * index — it is NOT a workspace directory listing. A record qualifies only
 * when ALL of the following hold:
 *
 * 1. Exact `user_id + instance_id` match (scope is injected by the caller).
 * 2. `source` is `artifacts.publish`, `reviews.save`, or `workspace_backfill`
 *    (never `legacy_path`).
 * 3. After backfill: `visibility='library'` AND `retention_class='durable_library'`
 *    AND `deleted_at IS NULL`. Pre-backfill rows (NULL columns) are still
 *    admitted under the legacy rules so the rollout window does not blank the
 *    tree.
 * 4. `preview_mode` is one of markdown/html/image/pdf/text/table. Markdown/HTML
 *    open as document tabs; images open in the Lightbox; the rest are
 *    download-only.
 * 5. `relative_path` passes the same `normalizeReportPath` validation as
 *    publish/read and round-trips unchanged, and lives under one of the
 *    curated directories (or is a formal `artifacts.publish` outside them).
 * 6. No path segment starts with `.`, and the file name does not match the
 *    fixed temp/backup patterns (`.#` prefix; `~`/`.tmp`/`.temp`/`.bak`/`.swp`
 *    suffix, case-insensitive).
 * 7. The file still exists as a regular file within the real reports root
 *    (no symlink escape), or the row carries a scope-checked backing asset
 *    version for a service-owned review; both are within the durable size cap.
 *
 * When one `relative_path` has several publish records, versions are walked
 * newest-first and the first version passing every rule wins. Tombstoned
 * (deleted) versions never win, and a path whose versions are all deleted is
 * omitted entirely.
 *
 * Pagination is keyset-based on `(updated_at DESC, artifact_id DESC)` with an
 * opaque base64url(JSON) cursor. `limit` defaults to 200 and is clamped to
 * [1, 500]. An undecodable or malformed cursor throws
 * `ARTIFACT_INVALID_CURSOR`. The list never reads file contents — it returns
 * whitelisted descriptors only (no absolute paths, userId, instanceId,
 * conversationId, projectId, scope or source). Each call records one
 * aggregate `library.list` audit event, never one event per item.
 */
export async function listCuratedArtifactLibrary(input: {
  userId: string;
  projectId?: string;
  instanceId: string;
  cursor?: string;
  limit?: number;
}): Promise<ArtifactLibraryListResult> {
  const cursor = input.cursor && input.cursor.trim() ? decodeLibraryCursor(input.cursor.trim()) : undefined;
  const limit = normalizeLibraryLimit(input.limit);

  const workspacePath = await resolveProjectStorageRoot({ userId: input.userId, projectId: input.projectId, instanceId: input.instanceId });
  const reportsPath = path.join(workspacePath, REPORT_ROOT);
  let realReportsPath: string | null = null;
  try {
    realReportsPath = await realpath(reportsPath);
  } catch {
    // Service-owned periodic reviews may have no reports directory. Their
    // backing user asset is checked below, so keep evaluating artifact rows.
  }

  const rows = sqlite
    .prepare(
      `SELECT
         artifact_id AS artifactId,
         source,
         preview_mode AS previewMode,
         title,
         file_name AS fileName,
         mime_type AS mimeType,
         relative_path AS relativePath,
         size_bytes AS sizeBytes,
         checksum,
         asset_id AS assetId,
         version_id AS versionId,
         created_at AS createdAt,
         updated_at AS updatedAt,
         origin,
         retention_class AS retentionClass,
         visibility,
         expires_at AS expiresAt,
         deleted_at AS deletedAt
       FROM conversation_artifacts
       WHERE user_id = ? AND instance_id = ?
         AND deleted_at IS NULL
         AND source IN ('artifacts.publish', 'reviews.save', 'workspace_backfill')
         AND (retention_class IS NULL OR retention_class = 'durable_library')
         AND (visibility IS NULL OR visibility = 'library')
         ${cursor ? "AND (updated_at < ? OR (updated_at = ? AND artifact_id < ?))" : ""}
       ORDER BY updated_at DESC, artifact_id DESC`
    )
    .all(...(cursor
      ? [input.userId, input.instanceId, cursor.u, cursor.u, cursor.a]
      : [input.userId, input.instanceId])) as LibraryRow[];

  // Rows arrive newest-first, so grouping in iteration order keeps each
  // path's versions sorted newest -> oldest for the fallback walk below.
  // The SQL WHERE clause is a pre-filter (source/visibility/retention/cursor)
  // for row volume; the checks inside the loop remain the authoritative gate.
  const versionsByPath = new Map<string, LibraryRow[]>();
  for (const row of rows) {
    const versions = versionsByPath.get(row.relativePath);
    if (versions) versions.push(row);
    else versionsByPath.set(row.relativePath, [row]);
  }

  const curated: ArtifactLibraryItem[] = [];
  for (const versions of versionsByPath.values()) {
    for (const version of versions) {
      if (version.deletedAt) continue;
      if (version.expiresAt && new Date(version.expiresAt).getTime() <= Date.now()) continue;
      if (version.source !== "artifacts.publish" && version.source !== "reviews.save" && version.source !== "workspace_backfill") continue;
      // Retention gate. After backfill every durable library row is tagged
      // `visibility='library' AND retention_class='durable_library'`. While
      // backfill is still running, NULL columns are admitted so the tree does
      // not go dark; once tagged, a row must carry the durable library tag to
      // remain visible.
      if (version.retentionClass !== null && version.retentionClass !== "durable_library") continue;
      if (version.visibility !== null && version.visibility !== "library") continue;
      if (!LIBRARY_PREVIEW_MODES.has(version.previewMode)) continue;
      if (!isCuratedLibraryPath(version.relativePath)) continue;
      if (!(await isLibraryFileValid(
        realReportsPath,
        workspacePath,
        version.relativePath,
        version.mimeType,
        input.userId,
        input.projectId || DEFAULT_PROJECT_ID,
        input.instanceId,
        version.assetId,
        version.versionId,
      ))) continue;
      curated.push(toLibraryItem(version));
      break;
    }
  }

  curated.sort((a, b) => {
    if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? 1 : -1;
    if (a.artifactId !== b.artifactId) return a.artifactId < b.artifactId ? 1 : -1;
    return 0;
  });

  const afterCursor = cursor
    ? curated.filter(
        (item) => item.updatedAt < cursor.u || (item.updatedAt === cursor.u && item.artifactId < cursor.a),
      )
    : curated;
  const items = afterCursor.slice(0, limit);
  const last = items[items.length - 1];
  const nextCursor =
    afterCursor.length > items.length && last
      ? encodeLibraryCursor({ u: last.updatedAt, a: last.artifactId })
      : undefined;

  recordArtifactLibraryListEvent({
    userId: input.userId,
    instanceId: input.instanceId,
    itemCount: items.length,
    limit,
    hasCursor: Boolean(cursor),
    hasNextCursor: Boolean(nextCursor),
  });

  return nextCursor ? { items, nextCursor } : { items };
}

function toLibraryItem(row: LibraryRow): ArtifactLibraryItem {
  const displayPath = row.relativePath.slice(REPORT_ROOT.length + 1);
  const category = categoryForPath(row.relativePath);
  const downloadable = DOWNLOAD_ONLY_MIME_TYPES.has(row.mimeType);
  const openRoute: ArtifactLibraryItem["openRoute"] = IMAGE_MIME_TYPES.has(row.mimeType)
    ? "image"
    : downloadable
      ? "download"
      : "document";
  return {
    artifactId: row.artifactId,
    title: row.title,
    fileName: row.fileName,
    displayPath,
    directorySegments: displayPath.split("/").slice(0, -1),
    mimeType: row.mimeType,
    previewMode: row.previewMode as ArtifactLibraryItem["previewMode"],
    sizeBytes: row.sizeBytes,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    checksum: row.checksum ?? undefined,
    category,
    downloadable,
    openRoute,
  };
}

function categoryForPath(relativePath: string): ArtifactLibraryCategory {
  const normalized = relativePath.replace(/^\/+/, "");
  for (const dir of CURATED_LIBRARY_DIRECTORIES) {
    if (normalized === dir || normalized.startsWith(`${dir}/`)) {
      const segment = dir.split("/")[1] as ArtifactLibraryCategory;
      return segment;
    }
  }
  return "other";
}

function isCuratedLibraryPath(relativePath: string): boolean {
  let normalized: string;
  try {
    normalized = normalizeReportPath(relativePath);
  } catch {
    return false;
  }
  if (normalized !== relativePath) return false;
  const segments = normalized.split("/").slice(1); // drop the "reports" root
  if (segments.length === 0) return false;
  for (const segment of segments) {
    if (segment.startsWith(".")) return false;
  }
  const fileName = segments[segments.length - 1];
  if (fileName.startsWith(".#")) return false;
  const lowerFileName = fileName.toLowerCase();
  if (LIBRARY_TEMP_BACKUP_SUFFIXES.some((suffix) => lowerFileName.endsWith(suffix))) return false;
  return true;
}

async function isLibraryFileValid(
  realReportsPath: string | null,
  workspacePath: string,
  relativePath: string,
  mimeType: string,
  userId: string,
  projectId: string,
  instanceId: string,
  assetId: string | null,
  versionId: string | null,
): Promise<boolean> {
  const maxBytes = mimeType === "text/html" ? MAX_HTML_BYTES : DURABLE_LIBRARY_MAX_BYTES;

  // A service-owned review is represented by a scoped backing version rather
  // than a user workspace file. Prefer it even if a user happens to have a
  // file at the same display path. This is a list path over the whole library:
  // probe the persisted size instead of reading and hashing every backing
  // file — a corrupted backing file surfaces when the item is opened, not by
  // silently hiding it from the library.
  if (assetId && versionId) {
    const sizeBytes = userAssetVersionSizeBytes({ userId, projectId, instanceId, assetId, versionId });
    return sizeBytes !== null && sizeBytes <= maxBytes;
  }

  if (!realReportsPath) return false;
  const targetPath = path.resolve(workspacePath, relativePath);
  let realTargetPath: string;
  try {
    realTargetPath = await realpath(targetPath);
  } catch {
    return false;
  }
  if (!isWithin(realReportsPath, realTargetPath)) return false;
  try {
    const fileStat = await stat(realTargetPath);
    if (!fileStat.isFile()) return false;
    // HTML still has its own tighter preview cap; everything else in the
    // library is bounded by the durable 1 MiB threshold so the file tree only
    // shows files the retention layer would actually promote.
    if (fileStat.size > maxBytes) return false;
  } catch {
    return false;
  }
  return true;
}

function normalizeLibraryLimit(value: unknown): number {
  if (value === undefined || value === null) return LIBRARY_DEFAULT_LIMIT;
  const num = Number(value);
  if (!Number.isFinite(num)) return LIBRARY_DEFAULT_LIMIT;
  return Math.min(Math.max(Math.floor(num), 1), LIBRARY_MAX_LIMIT);
}

function encodeLibraryCursor(cursor: LibraryCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeLibraryCursor(raw: string): LibraryCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    throw new ConversationArtifactError("ARTIFACT_INVALID_CURSOR", "cursor is not decodable");
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    typeof (parsed as LibraryCursor).u !== "string" ||
    typeof (parsed as LibraryCursor).a !== "string"
  ) {
    throw new ConversationArtifactError("ARTIFACT_INVALID_CURSOR", "cursor has an unexpected shape");
  }
  return parsed as LibraryCursor;
}

/**
 * Test-only helper that mirrors what `conversation-log.ts` does when an
 * assistant message lands: stamp the artifacts that belong to a given
 * turn with the assistant message id. Exposed so the artifact module can
 * be tested in isolation without depending on the ACP message pipeline.
 */
export function bindArtifactsToAssistantMessageForTest(input: {
  userId: string;
  instanceId: string;
  conversationId: string;
  assistantMessageId: string;
  turnId: string;
}): { attached: number } {
  const pending = findArtifactsForTurn({
    userId: input.userId,
    instanceId: input.instanceId,
    conversationId: input.conversationId,
    turnId: input.turnId,
  });
  if (pending.length === 0) return { attached: 0 };
  const now = new Date().toISOString();
  const update = sqlite.prepare(
    `UPDATE conversation_artifacts
     SET message_id = ?, updated_at = ?
     WHERE artifact_id = ? AND turn_id = ?`,
  );
  let attached = 0;
  for (const row of pending) {
    const result = update.run(input.assistantMessageId, now, row.artifactId, input.turnId);
    attached += result.changes;
  }
  return { attached };
}

export type ArtifactEventName = "open" | "success" | "failure" | "download";

export interface ArtifactEventInput {
  artifactId: string;
  userId: string;
  instanceId?: string;
  event: ArtifactEventName;
  status?: "success" | "failure" | "denied";
  reason?: string;
}

/**
 * Records a lightweight artifact telemetry event. Used by the connector to
 * track preview open / success / failure / download interactions without
 * persisting content or absolute paths.
 */
export function logArtifactEvent(input: ArtifactEventInput): void {
  recordArtifactEvent(input);
}

function requireRecord(row: ConversationArtifactRecord | undefined): ConversationArtifactRecord {
  if (!row) throw new ConversationArtifactError("ARTIFACT_NOT_FOUND", "artifact not registered");
  return row;
}

function normalizeArtifactPath(value: string) {
  const normalized = value.trim().replace(/\\/g, "/");
  const root = normalized.split("/", 1)[0] ?? "";
  if (!normalized || path.posix.isAbsolute(normalized) || ![REPORT_ROOT, CONFIG_ROOT, DELIVERY_ROOT].includes(root)) {
    throw new ConversationArtifactError("ARTIFACT_INVALID_PATH", value || "empty");
  }
  const segments = normalized.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
    throw new ConversationArtifactError("ARTIFACT_INVALID_PATH", value);
  }
  return normalized;
}

function normalizeReportPath(value: string) {
  const normalized = normalizeArtifactPath(value);
  if (!normalized.startsWith(`${REPORT_ROOT}/`)) {
    throw new ConversationArtifactError("ARTIFACT_INVALID_PATH", value || "empty");
  }
  return normalized;
}

function isWithin(rootPath: string, targetPath: string) {
  const relative = path.relative(rootPath, targetPath);
  return relative !== "" && !relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative);
}

function sha256Hex(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function nextArtifactId(): Promise<string> {
  const id = randomBytes(18).toString("base64url");
  return `art_${id}`;
}

async function prepareArtifactPayload(declaredMime: string, raw: Buffer): Promise<{
  mimeType: string;
  sanitizedBase64?: string;
  sanitized: boolean;
}> {
  // Reject extension/MIME masquerading. The declared MIME comes from the file
  // extension on publish; on read it comes from the artifact record. We always
  // re-validate the actual bytes against the declared MIME so a `.png` that
  // contains HTML cannot leak through as an inline image.
  if (declaredMime === XLSX_MIME) {
    try {
      await validateAutomationSpreadsheet({ extension: ".xlsx", bytes: raw });
    } catch {
      throw new ConversationArtifactError("ARTIFACT_UNSAFE", "XLSX must be a valid Office Open XML workbook");
    }
  } else {
    validateContentMatchesMime(declaredMime, raw);
  }

  if (declaredMime === "image/svg+xml") {
    const text = raw.toString("utf8");
    const scanResult = scanForUnsafeContent(text);
    if (!scanResult.safe) {
      throw new ConversationArtifactError("ARTIFACT_UNSAFE", scanResult.reason || "svg contains unsafe content");
    }
    // Once the conservative scan has accepted the payload, the bytes are
    // returned untouched. Trimming, attribute re-writing or any other
    // mutation would break the workspace checksum contract that
    // `payload.checksum === record.checksum` relies on. The Portal viewer
    // still isolates SVG renders inside a sandbox iframe / blob image so
    // the safety boundary is preserved.
    return { mimeType: "image/svg+xml", sanitized: false };
  }
  return { mimeType: declaredMime, sanitized: false };
}

/**
 * Cross-checks the declared MIME against the actual bytes. Rejects files whose
 * extension claims one format but whose bytes match another (e.g. an `.svg`
 * that is actually a PNG, or a `.png` that starts with `<html>`).
 */
function validateContentMatchesMime(declaredMime: string, raw: Buffer): void {
  if (TEXT_MIME_TYPES.has(declaredMime)) {
    if (!isValidUtf8(raw)) {
      throw new ConversationArtifactError("ARTIFACT_UNSAFE", `${declaredMime} must be valid UTF-8 text`);
    }
    // Reject text that begins with a binary file signature even though it
    // decodes as UTF-8 (e.g. a base64 PNG body smuggled into a .md file is
    // fine, but a leading `%PDF-` or `<svg` payload in a `.csv` is suspicious
    // when it would be interpreted as text by the viewer).
    const textStart = raw.toString("utf8", 0, Math.min(raw.length, 16)).trim().toLowerCase();
    if (declaredMime !== "image/svg+xml" && declaredMime !== "text/markdown" && declaredMime !== "text/plain") {
      // Application/json + csv: still allow leading alphanumerics, but block
      // obvious binary file headers that would confuse the browser.
      if (textStart.startsWith("%pdf") || textStart.startsWith("png")) {
        throw new ConversationArtifactError("ARTIFACT_UNSAFE", `${declaredMime} cannot contain binary file signature`);
      }
    }
    if (declaredMime === "image/svg+xml" && !raw.toString("utf8").trim().startsWith("<")) {
      throw new ConversationArtifactError("ARTIFACT_UNSAFE", "svg payload must be xml text");
    }
    return;
  }
  const signature = detectBinaryMime(raw);
  if (!signature) {
    throw new ConversationArtifactError("ARTIFACT_UNSAFE", `expected ${declaredMime} but found no recognised binary header`);
  }
  if (signature !== declaredMime) {
    throw new ConversationArtifactError(
      "ARTIFACT_UNSAFE",
      `declared ${declaredMime} but bytes match ${signature}`,
    );
  }
}

/** Returns the canonical MIME for known binary headers, or undefined. */
function detectBinaryMime(raw: Buffer): string | undefined {
  if (raw.length >= 8 && raw[0] === 0x89 && raw[1] === 0x50 && raw[2] === 0x4e && raw[3] === 0x47 && raw[4] === 0x0d && raw[5] === 0x0a && raw[6] === 0x1a && raw[7] === 0x0a) {
    return "image/png";
  }
  if (raw.length >= 3 && raw[0] === 0xff && raw[1] === 0xd8 && raw[2] === 0xff) {
    return "image/jpeg";
  }
  if (raw.length >= 12 && raw.slice(0, 4).toString("ascii") === "RIFF" && raw.slice(8, 12).toString("ascii") === "WEBP") {
    return "image/webp";
  }
  if (raw.length >= 4 && raw.slice(0, 4).toString("ascii") === "%PDF") {
    return "application/pdf";
  }
  return undefined;
}

function isValidUtf8(buf: Buffer): boolean {
  try {
    // Buffer.toString("utf8") is forgiving and replaces invalid sequences with
    // the replacement character. Detect that explicitly by comparing a
    // round-trip: encode the decoded text back to UTF-8 and require identity.
    const decoded = buf.toString("utf8");
    if (!decoded) return buf.length === 0;
    if (Buffer.from(decoded, "utf8").length !== buf.length) return false;
    // Reject strings containing NULs — text artifacts should never need them,
    // and a stray NUL is usually a sign of binary content mislabelled as text.
    if (decoded.includes("\0")) return false;
    return true;
  } catch {
    return false;
  }
}
