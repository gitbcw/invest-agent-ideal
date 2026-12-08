import ExcelJS from "exceljs";
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { resolveProjectStorageRoot } from "../../services/project-storage-root.js";
import { publishConversationArtifact } from "../../services/conversation-artifacts.js";
import { UserAssetError } from "../../services/user-assets.js";
import { DEFAULT_PROJECT_ID } from "../../lib/user-context.js";
import type { ServiceToolContext } from "./context.js";
import { serviceWorkspaceBase } from "./context.js";
import { resolveWebConversationLocationHint, audit, stringInput } from "./common.js";

/**
 * In-process XLSX transformation for staging-directory workbooks. The mastra
 * runtime has no command execution, so the staged automation-sheet.mjs helper
 * is unusable there; this tool applies the same structured change set with the
 * application's own ExcelJS and writes a NEW file inside the same workspace.
 * It never commits asset versions — automation output commits stay owned by
 * the runner via stagedOutput, which is why this classifies as read.
 */
async function transformSpreadsheetTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  try {
    return await transformSpreadsheetToolInner(input, context);
  } catch (error) {
    // 结构化错误返回（而非抛出）：执行代理依赖 error 文本自纠参数，
    // 裸异常会让它误判工具不可用并放弃更新绑定工作簿。
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: "spreadsheet_transform_failed", message, hint: "按 message 中的期望形状修正参数后重试：inputPath 用任务说明中 stagedPath 的精确值，outputPath 为新文件名；changes 的操作项形状见 message（appendRows 项为 {sheet, values:二维数组}）；sheet 名必须与工作簿一致。" };
  }
}

async function transformSpreadsheetToolInner(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const value = input ?? {};
  const inputPath = stringInput(value.inputPath);
  const outputPath = stringInput(value.outputPath);
  if (!inputPath || !outputPath) throw new Error("inputPath and outputPath are required");
  if (!/\.xlsx$/i.test(inputPath) || !/\.xlsx$/i.test(outputPath)) throw new Error("inputPath and outputPath must be .xlsx files inside the current workspace");
  const base = await serviceWorkspaceBase(context);
  const resolveInside = (relative: string) => {
    const absolute = path.resolve(base, relative);
    if (absolute !== base && !absolute.startsWith(base + path.sep)) throw new Error("path must stay inside the current workspace");
    return absolute;
  };
  const inputAbsolute = resolveInside(inputPath);
  const outputAbsolute = resolveInside(outputPath);
  if (outputAbsolute === inputAbsolute) throw new Error("outputPath must differ from inputPath; keep the staged input untouched");
  const inputEntry = await lstat(inputAbsolute).catch(() => null);
  const realInput = await realpath(inputAbsolute).catch(() => "");
  if (!inputEntry?.isFile() || inputEntry.isSymbolicLink() || realInput !== inputAbsolute) {
    throw new Error("inputPath must resolve to a regular workbook inside the current workspace without symbolic links");
  }
  if (context.taskType === "scheduled-automation" || context.taskType === "automation-execution") {
    if (!/^[^/\\]+\.xlsx$/i.test(outputPath) || outputAbsolute !== path.join(base, outputPath)) {
      throw new Error("outputPath is reserved for automation inputs/helpers; write a new .xlsx file name in the automation staging root (for example result.xlsx), then use that exact outputPath as stagedOutput.filePath");
    }
  }
  const outputParent = path.dirname(outputAbsolute);
  await mkdir(outputParent, { recursive: true });
  const realOutputParent = await realpath(outputParent).catch(() => "");
  if (realOutputParent !== outputParent) throw new Error("outputPath parent must stay inside the current workspace without symbolic links");
  const outputEntry = await lstat(outputAbsolute).catch(() => null);
  if (outputEntry && (outputEntry.isSymbolicLink() || !outputEntry.isFile() || await realpath(outputAbsolute).catch(() => "") !== outputAbsolute)) {
    throw new Error("outputPath must be a regular workbook inside the current workspace without symbolic links");
  }

  const SHEET_OPERATION_KEYS = ["createSheets", "renameSheets", "setCells", "appendRows", "setColumnWidths", "setRowHeights", "mergeCells", "freezePanes", "autoFilters"] as const;
  const changesValue = value.changes;
  if (!changesValue || typeof changesValue !== "object" || Array.isArray(changesValue)) {
    throw new Error(`changes must be an object with at least one operation among ${SHEET_OPERATION_KEYS.join(", ")}; e.g. {"appendRows":[{"sheet":"行业复盘","values":[["2026-08-19",1,"…"]]}]}`);
  }
  const changes = changesValue as Record<string, unknown>;
  const ignoredChangeKeys = Object.keys(changes).filter((key) => !(SHEET_OPERATION_KEYS as readonly string[]).includes(key));
  const hasOperation = SHEET_OPERATION_KEYS.some((key) => Array.isArray(changes[key]) && (changes[key] as unknown[]).length > 0);
  if (!hasOperation) throw new Error(`changes is empty or only contains unrecognized keys: provide at least one non-empty operation among ${SHEET_OPERATION_KEYS.join(", ")}; e.g. {"appendRows":[{"sheet":"行业复盘","values":[["2026-08-19",1,"…"]]}]}; refusing to produce a no-op copy of the input`);

  const { transformXlsxBytes } = await import("../../services/automation-spreadsheet.js");
  const output = await transformXlsxBytes(
    await readFile(inputAbsolute),
    changes as Parameters<typeof transformXlsxBytes>[1],
  );
  await writeFile(outputAbsolute, output, { mode: 0o600 });
  await audit(context, {
    operation: "spreadsheet.transform",
    resourceType: "user_asset",
    requestBody: { inputPath, outputPath, changes: value.changes },
    resultSummary: `transformed staged workbook; bytes=${output.length}`,
  });
  return { ok: true, outputPath, bytes: output.length, ...(ignoredChangeKeys.length ? { ignoredChangeKeys } : {}) };
}

async function createSpreadsheetTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const value = input ?? {};
  const fileName = stringInput(value.fileName);
  const columns = Array.isArray(value.columns) ? value.columns.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : [];
  const rows = Array.isArray(value.rows) ? value.rows : [];
  if (!fileName || !/^[^/\\]+\.xlsx$/i.test(fileName)) throw new UserAssetError("ASSET_INVALID_CONTENT", "fileName must be a plain .xlsx file name");
  if (columns.length < 1 || columns.length > 30) throw new UserAssetError("ASSET_INVALID_CONTENT", "columns must contain 1-30 labels");
  if (rows.length > 100) throw new UserAssetError("ASSET_INVALID_CONTENT", "rows may contain at most 100 records");
  for (const row of rows) if (!Array.isArray(row) || row.length > columns.length) throw new UserAssetError("ASSET_INVALID_CONTENT", "each row must be an array no wider than columns");

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Invest Agent (Mastra)";
  workbook.created = new Date();
  const sheet = workbook.addWorksheet("数据", { views: [{ state: "frozen", ySplit: 1 }] });
  const title = stringInput(value.title);
  if (title) sheet.addRow([title]);
  const header = sheet.addRow(columns);
  header.font = { bold: true, color: { argb: "FFFFFFFF" } };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1C7C7D" } };
  header.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
  sheet.autoFilter = { from: { row: title ? 2 : 1, column: 1 }, to: { row: (title ? 2 : 1) + rows.length, column: columns.length } };
  for (const row of rows) sheet.addRow(row.map((cell: unknown) => cell === null || cell === undefined ? "" : typeof cell === "object" ? JSON.stringify(cell) : cell));
  if (title) {
    sheet.mergeCells(1, 1, 1, columns.length);
    sheet.getCell(1, 1).font = { bold: true, size: 14, color: { argb: "FF12343B" } };
  }
  for (let index = 1; index <= columns.length; index += 1) {
    const values = [columns[index - 1], ...rows.map((row) => row[index - 1])];
    const width = Math.min(42, Math.max(12, Math.max(...values.map((item) => String(item ?? "").length), 0) + 2));
    sheet.getColumn(index).width = width;
  }
  if (typeof value.notes === "string" && value.notes.trim()) {
    const noteRow = sheet.addRow([`备注：${value.notes.trim()}`]);
    sheet.mergeCells(noteRow.number, 1, noteRow.number, columns.length);
    noteRow.alignment = { wrapText: true, vertical: "top" };
  }
  const bytes = Buffer.from(await workbook.xlsx.writeBuffer());
  // 自动化运行的任务类型标记是 `automation-execution`；`scheduled-automation`
  // 是调度器仍在使用的标记，两者都写入自动化暂存工作区。
  if (context.taskType === "scheduled-automation" || context.taskType === "automation-execution") {
    if (!context.workspacePath) throw new Error("spreadsheet.create requires the automation staging workspace");
    const stagingRoot = path.resolve(context.workspacePath);
    const outputPath = path.resolve(stagingRoot, fileName);
    if (outputPath !== stagingRoot && !outputPath.startsWith(`${stagingRoot}${path.sep}`)) {
      throw new Error("spreadsheet.create output must stay inside automation staging");
    }
    await writeFile(outputPath, bytes, { mode: 0o600 });
    await audit(context, {
      operation: "spreadsheet.create",
      resourceType: "automation_staged_output",
      resourceId: context.runId,
      requestBody: { fileName, columns: columns.length, rows: rows.length },
      resultSummary: `created staged xlsx; bytes=${bytes.length}`,
    });
    return {
      ok: true,
      fileName,
      outputPath: fileName,
      bytes: bytes.length,
      rows: rows.length,
      columns: columns.length,
      stagedOutput: { operation: "create", fileName, filePath: fileName },
    };
  }
  // G22 + 用户文件库治理契约：对话内生成的表格是普通聊天交付物，只走
  // deliveries/ + 会话附件卡片，不自动写入「我的文件」；用户在 Portal 卡片
  // 上点「保存」（asset.conversation.save）才登记为长期资产并占用配额。
  // 附件发布是唯一交付路径，失败即工具失败，不允许静默丢失或假成功。
  const projectId = context.projectId || DEFAULT_PROJECT_ID;
  const projectRoot = await resolveProjectStorageRoot({ userId: context.userId, projectId, instanceId: context.instanceId });
  const deliveryDir = path.join(projectRoot, "deliveries");
  await mkdir(deliveryDir, { recursive: true });
  await writeFile(path.join(deliveryDir, fileName), bytes);
  const published = await publishConversationArtifact({
    userId: context.userId,
    instanceId: context.instanceId,
    relativePath: `deliveries/${fileName}`,
    kind: "data",
    title: title || fileName.replace(/\.xlsx$/i, ""),
    idempotencyKey: `spreadsheet-artifact:${context.conversationId ?? "unknown"}:${fileName}`,
    scope: {
      projectId,
      assistantId: context.instanceId,
      conversationId: context.conversationId ?? null,
      source: "artifacts.publish",
    },
  });
  const artifact = published;
  await audit(context, { operation: "spreadsheet.create", resourceType: "conversation_artifact", resourceId: artifact.artifactId, requestBody: { fileName, columns: columns.length, rows: rows.length }, resultSummary: `delivered xlsx artifact=${artifact.artifactId} (unsaved); bytes=${bytes.length}` });
  // 渠道话术分叉：微信端没有卡片可点，但卡片会出现在网页端同一会话的回复
  // 下方——让模型把用户引导到网页端查看/保存，而不是提"点卡片上的保存"。
  const wechatChannel = context.channel === "weixin-mobile";
  return {
    ok: true,
    artifact,
    fileName,
    rows: rows.length,
    columns: columns.length,
    delivery: {
      location: "conversation_artifact_card",
      savedToMyFiles: false,
      instruction: wechatChannel
        ? `文件已生成为附件卡片，卡片挂在网页端 Portal 本次会话的回复下方（微信端只发送文字）。请告知用户：文件已生成，可在网页端打开本会话查看和下载；${resolveWebConversationLocationHint(context.conversationId)}。如需留存，在网页端卡片上点「保存到我的文件」。不要提微信里能看到卡片，也不要在正文放置任何下载链接或路径。`
        : "文件已生成为本次回复下方的附件卡片（可预览/下载）。它尚未保存到「我的文件」：请告知用户文件已生成，并说明如需留存可在卡片上点「保存到我的文件」；用户明确要求保存时才说明已入库。不要在正文放置任何下载链接或路径。",
    },
  };
}

export async function dispatchSpreadsheet(name: string, input: Record<string, unknown> | undefined, context: ServiceToolContext): Promise<unknown> {
  switch (name) {
    case "spreadsheet.create":
      return createSpreadsheetTool(input, context);
    case "spreadsheet.transform":
      return transformSpreadsheetTool(input, context);
    default:
      throw new Error(`Unknown service tool: ${name}`);
  }
}
