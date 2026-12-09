"use client";

import { useMemo, useRef } from "react";
import { FileSpreadsheet, FolderOpen, Loader2, Search, Upload, X } from "lucide-react";
import type { UserAsset } from "@/lib/protocol";
import { type AttachmentFileCategory, assetFileCategory, formatAutomationInput } from "./format";
import { useDialogInteractions } from "@/lib/use-dialog-interactions";

export function AttachmentPickerDialog({
  files,
  loading,
  error,
  search,
  category,
  allowedFormats,
  onSearchChange,
  onCategoryChange,
  onClose,
  onUpload,
  onSelect,
}: {
  files: UserAsset[];
  loading: boolean;
  error: string | null;
  search: string;
  category: AttachmentFileCategory;
  allowedFormats: Set<string>;
  onSearchChange: (value: string) => void;
  onCategoryChange: (value: AttachmentFileCategory) => void;
  onClose: () => void;
  onUpload: () => void;
  onSelect: (asset: UserAsset) => void;
}) {
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useDialogInteractions<HTMLDivElement>(onClose, closeButtonRef);
  const visibleFiles = useMemo(() => {
    const keyword = search.trim().toLocaleLowerCase();
    return files.filter((asset) => {
      const format = asset.currentVersion?.format;
      if (!format || !allowedFormats.has(format)) return false;
      if (category !== "all" && assetFileCategory(format) !== category)
        return false;
      return !keyword ||
        [asset.name, asset.currentVersion?.fileName]
          .filter(Boolean)
          .some((value) => value!.toLocaleLowerCase().includes(keyword));
    });
  }, [allowedFormats, category, files, search]);
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/25 p-3 sm:items-center">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="attachment-picker-title"
        className="w-full max-w-2xl rounded-2xl bg-white p-5 shadow-2xl sm:p-7"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="attachment-picker-title" className="text-lg font-semibold">
              添加附件
            </h2>
            <p className="mt-1 text-xs text-[#7a827c]">
              从本地上传，或复用“我的文件”中的已有文件。
            </p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="rounded-md p-1.5 hover:bg-[#f1f5f1]"
            onClick={onClose}
            aria-label="关闭附件选择"
          >
            <X size={17} />
          </button>
        </div>
        <button
          type="button"
          className="mt-5 flex w-full items-center gap-3 rounded-xl border border-dashed border-[#becabf] bg-[#fbfcfb] px-4 py-3 text-left hover:bg-[#f4f8f4]"
          onClick={onUpload}
        >
          <Upload size={18} className="text-[#527a5d]" />
          <span>
            <span className="block text-sm font-medium">从本地上传</span>
            <span className="mt-0.5 block text-xs text-[#7a827c]">
              选择电脑中的兼容文件
            </span>
          </span>
        </button>
        <div className="mt-5 border-t border-[#edf1ed] pt-4">
          <div className="flex items-center gap-2 text-sm font-medium">
            <FolderOpen size={16} className="text-[#527a5d]" />
            从我的文件选择
          </div>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <label className="relative block min-w-0 flex-1">
              <Search
                size={15}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#849086]"
              />
              <input
                className="input-base h-9 w-full !pl-10 text-sm"
                value={search}
                onChange={(event) => onSearchChange(event.target.value)}
                placeholder="搜索文件名"
                aria-label="搜索我的文件"
              />
            </label>
            <div className="flex gap-1 overflow-x-auto">
              {([
                ["all", "全部"],
                ["document", "文档"],
                ["spreadsheet", "表格"],
                ["image", "图片"],
              ] as const).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={`shrink-0 rounded-md px-2.5 py-1.5 text-xs ${
                    category === value
                      ? "bg-[#e8f1e9] text-[#41684a]"
                      : "text-[#6f7d73] hover:bg-[#f3f7f3]"
                  }`}
                  onClick={() => onCategoryChange(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {loading ? (
            <div className="mt-3 flex items-center gap-2 text-xs text-[#7a827c]">
              <Loader2 size={14} className="animate-spin" />
              正在加载我的文件
            </div>
          ) : error ? (
            <p className="mt-3 text-xs text-red-600">{error}</p>
          ) : visibleFiles.length ? (
            <div className="mt-3 max-h-72 divide-y divide-[#edf1ed] overflow-y-auto rounded-lg border border-[#edf1ed]">
              {visibleFiles.map((asset) => (
                <button
                  key={asset.assetId}
                  type="button"
                  className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-[#f3f7f3]"
                  onClick={() => onSelect(asset)}
                >
                  <FileSpreadsheet size={16} className="shrink-0 text-[#527a5d]" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-[#304138]">
                      {asset.name || asset.currentVersion?.fileName}
                    </span>
                    <span className="mt-0.5 flex items-center gap-1.5 text-xs text-[#8a958c]">
                      <span className="truncate">{asset.currentVersion?.fileName}</span>
                      <span className="shrink-0">{formatAutomationInput(asset.currentVersion?.format)}</span>
                    </span>
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <p className="mt-3 text-xs text-[#7a827c]">
              {search || category !== "all"
                ? "没有匹配的文件。"
                : "“我的文件”中还没有可用于自动化的文件。"}
            </p>
          )}
        </div>
        <div className="mt-6 flex justify-end">
          <button type="button" className="btn-secondary px-4 py-2" onClick={onClose}>
            取消
          </button>
        </div>
      </div>
    </div>
  );
}
