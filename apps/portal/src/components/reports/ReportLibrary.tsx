"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ChevronDown, ChevronRight, Download, FileText, Loader2, MessageCircle, Search } from "lucide-react";

import type { ArtifactPayload } from "@/components/chat/api";
import { ArtifactViewer } from "@/components/chat/ArtifactViewer";
import type { ArtifactCardView } from "@/components/chat/types";
import { downloadAsset, getAssetVersion, listAssets } from "@/components/assets/api";
import { toArtifactPayload, useFilePanel } from "@/components/file-panel/FilePanelProvider";
import { PortalSidebar } from "@/components/navigation/PortalSidebar";
import { semanticContextChatUrl } from "@/lib/semantic-context";
import type { ReportAssetMapping, UserAsset, UserAssetCatalogItem } from "@/lib/protocol";
import { useAppNavigate } from "@/lib/app-navigation";
import { reportObject } from "./report-objects";

interface ReportEntry {
  catalogId: string;
  name: string;
  updatedAt: string;
  assetId: string;
  versionId: string | null;
  format: string;
}

function formatDay(iso: string): string {
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" }) : "";
}

function readError(cause: unknown): string {
  return cause instanceof Error ? cause.message : "报告列表加载失败";
}

/**
 * 报告页（方案一，2026-12-04）：研究对象｜报告。列表读文件库的报告目录，
 * 预览复用聊天右栏的预览器；「在对话中继续」沿用语义上下文交接。
 */
export function ReportLibrary() {
  const appNavigate = useAppNavigate();
  const searchParams = useSearchParams();
  const filePanel = useFilePanel();
  const [entries, setEntries] = useState<ReportEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [payload, setPayload] = useState<ArtifactPayload | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);

  const requestedId = searchParams.get("report");
  const selected = entries.find((entry) => entry.catalogId === requestedId) ?? null;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await listAssets({ status: "active" });
      const mappings = new Map((result.reportMappings ?? []).map((item: ReportAssetMapping) => [item.mappingId, item]));
      const assets = new Map<string, UserAsset>((result.items ?? []).map((item) => [item.assetId, item]));
      const next: ReportEntry[] = [];
      for (const item of (result.catalog ?? []) as UserAssetCatalogItem[]) {
        if (item.catalogKind !== "report") continue;
        const mapping = item.reportMappingId ? mappings.get(item.reportMappingId) : undefined;
        const assetId = mapping?.backingAssetId ?? null;
        if (!assetId) continue;
        const asset = assets.get(assetId);
        next.push({
          catalogId: item.catalogId,
          name: item.name || mapping?.title || "未命名报告",
          updatedAt: item.updatedAt || mapping?.createdAt || "",
          assetId,
          versionId: mapping?.backingVersionId ?? asset?.currentVersionId ?? null,
          format: asset?.currentVersion?.format ?? "",
        });
      }
      next.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      setEntries(next);
    } catch (cause) {
      setError(readError(cause));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  // 预览：xlsx 走文件面板的工作簿预览，其余复用聊天右栏预览器。
  // 选中的是哪一份用几个原始值表示：条目对象每次刷新列表都是新的，按对象依赖会反复重新预览。
  const selectedAssetId = selected?.assetId ?? null;
  const selectedVersionId = selected?.versionId ?? null;
  const selectedFormat = selected?.format ?? null;
  const selectedName = selected?.name ?? "";
  const openWorkbook = filePanel.openAssetPreview;
  useEffect(() => {
    if (!selectedAssetId || !selectedVersionId) { setPayload(null); return; }
    if (selectedFormat === "xlsx") {
      openWorkbook({ kind: "asset", assetId: selectedAssetId, versionId: selectedVersionId, title: selectedName });
      return;
    }
    let cancelled = false;
    setPreviewError(null);
    setPreviewLoading(true);
    setPayload(null);
    void getAssetVersion(selectedAssetId, selectedVersionId)
      .then((version) => { if (!cancelled) setPayload(toArtifactPayload(version, selectedName)); })
      .catch((cause) => { if (!cancelled) setPreviewError(readError(cause)); })
      .finally(() => { if (!cancelled) setPreviewLoading(false); });
    return () => { cancelled = true; };
  }, [selectedAssetId, selectedVersionId, selectedFormat, selectedName, openWorkbook]);

  const groups = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    const map = new Map<string, { object: ReturnType<typeof reportObject>; entries: ReportEntry[] }>();
    for (const entry of entries) {
      if (keyword && !entry.name.toLowerCase().includes(keyword)) continue;
      const object = reportObject(entry.name);
      const group = map.get(object.key) ?? { object, entries: [] };
      group.entries.push(entry);
      map.set(object.key, group);
    }
    return [...map.values()].sort((a, b) => (b.entries[0]?.updatedAt ?? "").localeCompare(a.entries[0]?.updatedAt ?? ""));
  }, [entries, search]);

  function select(entry: ReportEntry) {
    appNavigate(`/reports?report=${encodeURIComponent(entry.catalogId)}`);
  }

  function toggle(key: string) {
    setCollapsed((current) => ({ ...current, [key]: !current[key] }));
  }

  async function download() {
    if (!selected?.versionId) return;
    setDownloading(true);
    try { downloadAsset(await getAssetVersion(selected.assetId, selected.versionId)); }
    catch (cause) { setPreviewError(readError(cause)); }
    finally { setDownloading(false); }
  }

  const view: ArtifactCardView | null = payload && selected ? {
    artifactId: payload.artifactId, title: selected.name, fileName: payload.fileName, mimeType: payload.mimeType,
    sizeBytes: payload.sizeBytes, kind: payload.kind, previewMode: payload.previewMode, createdAt: payload.createdAt,
    // 报告不属于某条消息；预览器只拿这两个字段做事件记录。
    messageId: "", conversationId: "",
  } : null;

  return (
    <div className="flex min-h-screen bg-[#f1f4f1] text-[#202123]">
      <PortalSidebar active="reports" />
      <aside className="sticky top-0 hidden h-screen w-[268px] shrink-0 flex-col border-r border-[#dce0dc] bg-[#f1f3f1] lg:flex" aria-label="研究报告">
        <div className="flex h-14 shrink-0 items-center border-b border-[#dce0dc] bg-[#eef1ee] px-3 text-sm font-semibold">报告</div>
        <label className="relative m-3 block">
          <Search size={15} className="pointer-events-none absolute left-2.5 top-2.5 text-[#8b948c]" aria-hidden="true" />
          <input value={search} onChange={(event) => setSearch(event.target.value)} className="input-base h-9 !pl-8 text-xs" placeholder="搜索报告" aria-label="搜索报告" />
        </label>
        <div className="flex-1 overflow-y-auto px-2 pb-3 scrollbar-thin">
          {loading ? (
            <div className="flex items-center gap-2 px-2 py-3 text-xs text-[#7a827c]"><Loader2 size={14} className="animate-spin" aria-hidden="true" />加载报告…</div>
          ) : error ? (
            <div className="px-2 py-3 text-xs text-[#a2343a]">{error}</div>
          ) : groups.length === 0 ? (
            <p className="px-2 py-3 text-xs text-[#7a827c]">{entries.length ? "没有匹配的报告。" : "还没有报告。让助手在对话里生成一份后，会按研究对象归档到这里。"}</p>
          ) : groups.map((group) => {
            const open = !collapsed[group.object.key];
            return (
              <section key={group.object.key}>
                <button type="button" className="flex h-8 w-full items-center gap-1 rounded-md px-1 text-left text-xs text-[#343b36] hover:bg-[#e8ece9]" onClick={() => toggle(group.object.key)} aria-expanded={open}>
                  {open ? <ChevronDown size={14} className="shrink-0" /> : <ChevronRight size={14} className="shrink-0" />}
                  <span className="min-w-0 flex-1 truncate font-medium">{group.object.label}</span>
                  <span className="shrink-0 text-[#8a918d]">{group.entries.length}</span>
                </button>
                {open ? (
                  <ul className="space-y-0.5 py-0.5">
                    {group.entries.map((entry) => (
                      <li key={entry.catalogId} className="relative">
                        <button
                          type="button"
                          className={`flex h-9 w-full items-center gap-2 rounded-md px-2 pr-12 text-left text-sm transition ${entry.catalogId === selected?.catalogId ? "bg-[#fff5f5] text-[#202421]" : "text-[#343b36] hover:bg-[#e8ece9]"}`}
                          onClick={() => select(entry)}
                        >
                          <FileText size={14} className="shrink-0 text-[#8a918d]" aria-hidden="true" />
                          <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                        </button>
                        <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[11px] text-[#8a918d]">{formatDay(entry.updatedAt)}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </section>
            );
          })}
        </div>
        <p className="border-t border-[#dce0dc] px-3 py-2 text-[11px] leading-relaxed text-[#8a938c]">报告按研究对象归档；对话历史在「问股」。</p>
      </aside>

      <main className="flex min-h-0 min-w-0 flex-1 flex-col bg-white">
        {selected ? (
          <>
            <header className="flex flex-wrap items-center gap-3 border-b border-[#dce0dc] px-4 py-3 sm:px-6">
              <div className="min-w-0 flex-1">
                <h1 className="truncate text-base font-semibold">{selected.name}</h1>
                <p className="truncate text-xs text-[#6f7c73]">
                  {reportObject(selected.name).label} · {selected.updatedAt ? new Date(selected.updatedAt).toLocaleString("zh-CN", { hour12: false }) : "—"}
                </p>
              </div>
              <button type="button" className="btn-secondary px-3 py-1.5 text-xs" onClick={() => void download()} disabled={!selected.versionId || downloading}>
                <Download size={14} aria-hidden="true" />下载
              </button>
              <button
                type="button"
                className="btn-primary px-3 py-1.5 text-xs"
                disabled={!selected.versionId}
                onClick={() => selected.versionId && appNavigate(semanticContextChatUrl({ kind: "asset", id: selected.assetId, versionId: selected.versionId, label: selected.name }))}
              >
                <MessageCircle size={14} aria-hidden="true" />在对话中继续
              </button>
            </header>
            <div className="relative min-h-0 flex-1">
              {selected.format === "xlsx" ? (
                <div className="flex h-full items-center justify-center bg-white px-6 text-sm text-[#7a827c]">
                  工作簿报告在预览面板中打开。
                  <button type="button" className="ml-2 text-[#365b40] underline" onClick={() => selected.versionId && openWorkbook({ kind: "asset", assetId: selected.assetId, versionId: selected.versionId, title: selected.name })}>重新打开</button>
                </div>
              ) : null}
              {previewLoading ? <div className="absolute inset-0 flex items-center justify-center bg-white text-sm text-[#7a827c]"><Loader2 size={16} className="mr-2 animate-spin" aria-hidden="true" />正在打开报告…</div> : null}
              {previewError ? <div className="absolute inset-0 flex items-center justify-center bg-white px-6 text-center text-sm text-[#a2343a]">{previewError}</div> : null}
              {view && payload ? (
                <div className="absolute inset-0">
                  <ArtifactViewer artifact={view} payload={payload} embedded onClose={() => appNavigate("/reports")} />
                </div>
              ) : null}
            </div>
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
            <FileText size={36} className="text-[#c5cec7]" aria-hidden="true" />
            <h1 className="mt-3 text-base font-semibold">报告</h1>
            <p className="mt-1 max-w-md text-sm text-[#6f7c73]">
              {loading ? "正在加载报告…" : entries.length ? "从左侧选择一份报告，或按研究对象查看。" : "还没有报告。在问股里让助手分析一只标的或做一次复盘，生成的报告会归档到这里。"}
            </p>
            <button type="button" className="btn-secondary mt-4 px-3 py-1.5 text-xs" onClick={() => appNavigate("/chat")}>去问股</button>
          </div>
        )}
      </main>
    </div>
  );
}
