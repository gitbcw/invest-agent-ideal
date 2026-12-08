import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { createUserAsset, createUserAssetFolder, deleteUserAsset, deleteUserAssetFolder, getUserAsset, listUserAssets, listUserAssetFolders, moveUserAsset, readCurrentUserAsset, readUserAssetVersion, renameUserAsset, renameUserAssetFolder, saveConversationAttachmentAsUserAsset, uploadUserAssetVersion, UserAssetError } from "../../services/user-assets.js";
import { getAutomationTask, getAutomationTaskRun, listAutomationTaskRevisions } from "../../services/automation-tasks.js";
import { listReportAssetMappings } from "../../services/report-asset-mappings.js";
import { DEFAULT_PROJECT_ID } from "../../lib/user-context.js";
import { readAttachmentBytes } from "../../services/file-retention.js";
import type { ServiceToolContext } from "./context.js";
import { serviceWorkspaceBase, automationToolScope, assetScope } from "./context.js";
import { prepareBoundConfirmation } from "./confirmation.js";
import { audit, stringInput } from "./common.js";

async function readAssetVersionTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const assetId = stringInput(input?.assetId);
  if (!assetId) throw new UserAssetError("ASSET_NOT_FOUND", "assetId is required");
  const scope = assetScope(context);
  const result = stringInput(input?.versionId)
    ? await readUserAssetVersion({ ...scope, assetId, versionId: stringInput(input?.versionId)! })
    : await readCurrentUserAsset({ ...scope, assetId });
  let stagedPath: string | undefined;
  if (input?.stage === true) {
    const base = await serviceWorkspaceBase(context);
    const stagedDir = path.join(base, "staged-assets");
    await mkdir(stagedDir, { recursive: true });
    const safeName = path.basename(result.descriptor.fileName) || "asset.bin";
    const stagedFile = path.join(stagedDir, `${result.descriptor.versionId}-${safeName}`);
    await writeFile(stagedFile, result.bytes, { mode: 0o600 });
    stagedPath = path.relative(base, stagedFile);
  }
  await audit(context, {
    operation: "assets.version.read",
    resourceType: "user_asset_version",
    resourceId: result.descriptor.versionId,
    requestBody: { assetId, versionId: input?.versionId ?? null },
    resultSummary: "format=" + result.descriptor.format + "; sizeBytes=" + result.bytes.length + (stagedPath ? "; staged=" + stagedPath : ""),
  });
  return {
    ok: true,
    asset: publicAssetDescriptor(await getUserAsset({ ...scope, assetId })),
    version: publicAssetVersion(result.descriptor),
    base64: result.bytes.toString("base64"),
    ...(stagedPath ? { stagedPath } : {}),
  };
}

async function listAssetsTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const value = input ?? {};
  const scope = automationToolScope(context);
  const assets = await listUserAssets({
    ...scope,
    ...(value.status === "active" || value.status === "archived" || value.status === "all" ? { status: value.status } : {}),
    ...(typeof value.search === "string" ? { search: value.search } : {}),
    ...(typeof value.format === "string" ? { format: value.format as never } : {}),
    ...(typeof value.source === "string" ? { source: value.source as never } : {}),
    ...(typeof value.limit === "number" ? { limit: value.limit } : {}),
  });
  await audit(context, {
    operation: "assets.list",
    resourceType: "user_asset",
    resourceId: context.instanceId,
    requestBody: {
      status: value.status ?? null,
      search: value.search ?? null,
      format: value.format ?? null,
      source: value.source ?? null,
      limit: value.limit ?? null,
    },
    resultSummary: `assets=${assets.length}`,
  });
  // 2026-10-10：与 Portal「我的文件」对齐可见性——附带文件夹树与复盘报告目录
  // （报告均含 backing 资产，正文可用 assets.version.read 读取）。
  const folders = await listUserAssetFolders(scope);
  let reports: Array<{ mappingId: string; title: string; reportId: string | null; backingAssetId: string | null; createdAt: string }> = [];
  try {
    reports = listReportAssetMappings(scope).map((r) => ({
      mappingId: r.mappingId, title: r.title, reportId: r.reportId ?? null,
      backingAssetId: r.backingAssetId ?? null, createdAt: String(r.createdAt ?? ""),
    }));
  } catch {
    // 报告映射表未初始化等场景下不阻断资产列表
  }
  return {
    ok: true,
    userId: context.userId,
    instanceId: context.instanceId,
    count: assets.length,
    items: assets.map((asset) => publicAssetDescriptor(asset)),
    folders,
    reports,
    note: `items=资产（含 folderId 归属）；folders=文件夹树；reports=复盘报告目录（与 Portal「我的文件」一致，backingAssetId 可用 assets.version.read 读正文）。整理/归组用 assets.move 与 assets.folder.*。`,
  };
}

async function submitAssetVersionTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const assetId = stringInput(input?.assetId);
  const fileName = stringInput(input?.fileName);
  let base64 = stringInput(input?.base64);
  const filePath = stringInput(input?.filePath);
  if (!assetId || !fileName) throw new UserAssetError("ASSET_INVALID_CONTENT", "assetId, fileName and base64 (or filePath) are required");
  if (!base64 && filePath) {
    const base = await serviceWorkspaceBase(context);
    const absolute = path.resolve(base, filePath);
    if (absolute !== base && !absolute.startsWith(base + path.sep)) throw new UserAssetError("ASSET_INVALID_CONTENT", "filePath must stay inside the current workspace");
    const entry = await lstat(absolute).catch(() => null);
    if (!entry?.isFile() || entry.isSymbolicLink() || await realpath(absolute).catch(() => "") !== absolute) {
      throw new UserAssetError("ASSET_INVALID_CONTENT", "filePath must resolve to a regular file inside the current workspace without symbolic links");
    }
    base64 = (await readFile(absolute)).toString("base64");
  }
  if (!base64) throw new UserAssetError("ASSET_INVALID_CONTENT", "assetId, fileName and base64 (or filePath) are required");
  const run = await automationAssetRun(context);
  if (run) {
    assertAutomationOutputTarget(run, assetId, "commit");
  }
  const scope = assetScope(context);
  const saved = await uploadUserAssetVersion({
    ...scope,
    assetId,
    fileName,
    mimeType: stringInput(input?.mimeType),
    bytes: decodeAssetBase64(base64),
    expectedVersionId: typeof input?.expectedVersionId === "string"
      ? input.expectedVersionId
      : run?.run.outputVersionId ?? undefined,
    source: run ? "automation" : "conversation",
    conversationId: context.conversationId ?? null,
    taskId: run?.taskId ?? null,
    runId: context.runId ?? null,
    idempotencyKey: stringInput(input?.idempotencyKey),
  });
  await audit(context, {
    operation: "assets.version.commit",
    resourceType: "user_asset",
    resourceId: saved.assetId,
    requestBody: { assetId, fileName, expectedVersionId: input?.expectedVersionId ?? null, runId: context.runId ?? null },
    resultSummary: "versionId=" + (saved.currentVersionId || "") + "; source=" + (run ? "automation" : "conversation"),
  });
  return { ok: true, asset: publicAssetDescriptor(saved), version: saved.currentVersion ? publicAssetVersion(saved.currentVersion) : null };
}

async function saveAttachmentAsAssetTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const attachmentId = stringInput(input?.attachmentId);
  if (!attachmentId) throw new UserAssetError("ASSET_INVALID_CONTENT", "attachmentId is required");
  await assertInteractiveAssetMutation(context, "promote conversation attachments");
  const { bytes, record } = await readAttachmentBytes({
    attachmentId,
    userId: context.userId,
    projectId: context.projectId,
    instanceId: context.instanceId,
  });
  const saved = await saveConversationAttachmentAsUserAsset({
    ...assetScope(context),
    name: stringInput(input?.name),
    fileName: record.fileName,
    mimeType: record.mimeType,
    bytes,
    assetId: stringInput(input?.assetId),
    // Calling this capability is permitted only after the user has clearly
    // asked to retain or automate the attachment in the current conversation.
    confirmedByUser: true,
    conversationId: context.conversationId ?? record.conversationId,
    idempotencyKey: stringInput(input?.idempotencyKey) ?? `attachment-save:${attachmentId}`,
  });
  await audit(context, {
    operation: "assets.attachment.save",
    resourceType: "user_asset",
    resourceId: saved.assetId,
    requestBody: { attachmentId, assetId: input?.assetId ?? null },
    resultSummary: "versionId=" + (saved.currentVersionId || "") + "; source=upload",
  });
  return { ok: true, asset: publicAssetDescriptor(saved), version: saved.currentVersion ? publicAssetVersion(saved.currentVersion) : null };
}

async function renameAssetTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const assetId = stringInput(input?.assetId);
  const name = stringInput(input?.name);
  if (!assetId || !name) throw new UserAssetError("ASSET_NOT_FOUND", "assetId and name are required");
  await assertInteractiveAssetMutation(context, "rename");
  const saved = await renameUserAsset({ ...assetScope(context), assetId, name });
  await audit(context, {
    operation: "assets.rename", resourceType: "user_asset", resourceId: saved.assetId,
    requestBody: { assetId, name }, resultSummary: "renamed",
  });
  return { ok: true, asset: publicAssetDescriptor(saved) };
}

async function deleteAssetTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  await assertInteractiveAssetMutation(context, "delete");
  const confirmation = await prepareBoundConfirmation(input, context, "assets.delete");
  const assetId = stringInput(confirmation.payload.assetId) || stringInput(input?.assetId);
  if (!assetId) throw new UserAssetError("ASSET_NOT_FOUND", "assetId is required");
  const deleted = await deleteUserAsset({ ...assetScope(context), assetId });
  await confirmation.consume();
  await audit(context, {
    operation: "assets.delete", resourceType: "user_asset", resourceId: deleted.assetId,
    requestBody: { assetId }, resultSummary: "deletedVersions=" + deleted.deletedVersions,
  });
  return { ok: true, ...deleted };
}

type AutomationAssetRunContext = {
  taskId: string;
  run: NonNullable<Awaited<ReturnType<typeof getAutomationTaskRun>>>;
  revision: NonNullable<Awaited<ReturnType<typeof listAutomationTaskRevisions>>>[number];
};

async function automationAssetRun(context: ServiceToolContext): Promise<AutomationAssetRunContext | null> {
  if (!context.runId) return null;
  const run = await getAutomationTaskRun({
    userId: context.userId,
    projectId: context.projectId || DEFAULT_PROJECT_ID,
    instanceId: context.instanceId,
    runId: context.runId,
  });
  if (!run || run.status !== "running") throw new UserAssetError("ASSET_LEASE_LOST", "automation run is not active");
  const task = await getAutomationTask({
    userId: context.userId,
    projectId: context.projectId || DEFAULT_PROJECT_ID,
    instanceId: context.instanceId,
    taskId: run.taskId,
  });
  if (!task) throw new UserAssetError("ASSET_LEASE_LOST", "automation task is unavailable");
  const revisions = await listAutomationTaskRevisions({
    userId: context.userId,
    projectId: context.projectId || DEFAULT_PROJECT_ID,
    instanceId: context.instanceId,
    taskId: run.taskId,
  });
  const revision = revisions.find((item) => item.revisionId === run.revisionId);
  if (!revision) throw new UserAssetError("ASSET_LEASE_LOST", "automation revision is unavailable");
  return { taskId: run.taskId, run, revision };
}

async function assertInteractiveAssetMutation(context: ServiceToolContext, operation: string): Promise<void> {
  const run = await automationAssetRun(context);
  if (run) {
    throw new UserAssetError("AUTOMATION_ASSET_BINDING_INVALID", `scheduled automation cannot ${operation} assets`);
  }
}

function assertAutomationOutputTarget(run: AutomationAssetRunContext, assetId: string | undefined, operation: "commit" | "save"): void {
  const output = run.revision.output;
  if (output.mode === "update") {
    if (!assetId || output.assetId !== assetId || run.run.outputAssetId !== assetId) {
      throw new UserAssetError("AUTOMATION_ASSET_BINDING_INVALID", `${operation} target is not bound to the run`);
    }
    return;
  }
  if (operation === "commit" || assetId) {
    throw new UserAssetError("AUTOMATION_ASSET_BINDING_INVALID", `${operation} requires the declared output policy`);
  }
}

function decodeAssetBase64(value: string): Buffer {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 === 1) {
    throw new UserAssetError("ASSET_INVALID_CONTENT", "base64 payload is invalid");
  }
  const bytes = Buffer.from(value, "base64");
  if (!bytes.length) throw new UserAssetError("ASSET_INVALID_CONTENT", "asset is empty");
  return bytes;
}

function publicAssetDescriptor(asset: Awaited<ReturnType<typeof getUserAsset>> | Awaited<ReturnType<typeof createUserAsset>>): unknown {
  if (!asset) return null;
  return {
    assetId: asset.assetId,
    name: asset.name,
    status: asset.status,
    currentVersionId: asset.currentVersionId,
    currentVersion: asset.currentVersion ? publicAssetVersion(asset.currentVersion) : null,
    createdAt: asset.createdAt,
    updatedAt: asset.updatedAt,
    archivedAt: asset.archivedAt,
  };
}

function publicAssetVersion(version: Awaited<ReturnType<typeof readCurrentUserAsset>>["descriptor"]): unknown {
  const safe = { ...version } as Record<string, unknown>;
  delete safe.storagePath;
  return safe;
}

export async function dispatchAssets(name: string, input: Record<string, unknown> | undefined, context: ServiceToolContext): Promise<unknown> {
  switch (name) {
    case "assets.list":
      return listAssetsTool(input, context);
    case "assets.version.read":
      return readAssetVersionTool(input, context);
    case "assets.version.commit":
      return submitAssetVersionTool(input, context);
    case "assets.attachment.save":
      return saveAttachmentAsAssetTool(input, context);
    case "assets.rename":
      return renameAssetTool(input, context);
    case "assets.folder.create": {
      const name = stringInput(input?.name) ?? "";
      if (!name.trim()) throw new Error("name is required");
      const folder = await createUserAssetFolder({ ...automationToolScope(context), name, parentFolderId: stringInput(input?.parentFolderId) ?? null });
      await audit(context, { operation: "assets.folder.create", resourceType: "user_asset_folder", resourceId: folder.folderId, requestBody: { name }, resultSummary: `created folder "${folder.name}"` });
      return { ok: true, userId: context.userId, instanceId: context.instanceId, folder };
    }
    case "assets.folder.rename": {
      const folderId = stringInput(input?.folderId) ?? "";
      const name = stringInput(input?.name) ?? "";
      if (!folderId || !name.trim()) throw new Error("folderId and name are required");
      const folder = await renameUserAssetFolder({ ...automationToolScope(context), folderId, name });
      await audit(context, { operation: "assets.folder.rename", resourceType: "user_asset_folder", resourceId: folderId, requestBody: { folderId, name }, resultSummary: `renamed folder to "${folder.name}"` });
      return { ok: true, userId: context.userId, instanceId: context.instanceId, folder };
    }
    case "assets.folder.delete": {
      const folderId = stringInput(input?.folderId) ?? "";
      if (!folderId) throw new Error("folderId is required");
      await deleteUserAssetFolder({ ...automationToolScope(context), folderId });
      await audit(context, { operation: "assets.folder.delete", resourceType: "user_asset_folder", resourceId: folderId, requestBody: { folderId }, resultSummary: `deleted empty folder ${folderId}` });
      return { ok: true, userId: context.userId, instanceId: context.instanceId, folderId };
    }
    case "assets.move": {
      const assetId = stringInput(input?.assetId) ?? "";
      if (!assetId) throw new Error("assetId is required");
      const rawFolder = stringInput(input?.folderId);
      const asset = await moveUserAsset({ ...automationToolScope(context), assetId, folderId: rawFolder ?? null });
      await audit(context, { operation: "assets.move", resourceType: "user_asset", resourceId: assetId, requestBody: { assetId, folderId: rawFolder ?? null }, resultSummary: `moved asset "${asset.name}" to ${rawFolder ? `folder ${rawFolder}` : "root"}` });
      return { ok: true, userId: context.userId, instanceId: context.instanceId, asset: publicAssetDescriptor(asset) };
    }
    case "assets.delete":
      return deleteAssetTool(input, context);
    default:
      throw new Error(`Unknown service tool: ${name}`);
  }
}
