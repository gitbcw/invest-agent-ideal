"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useDeferredValue, useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, FolderOpen, Loader2, Paperclip, Send, Sparkles, X } from "lucide-react";
import type { AutomationDeliveryPolicy, AutomationOutputPolicy, AutomationSchedule, UserAsset } from "@/lib/protocol";
import { createClientId } from "@/lib/client-id";
import { AUTOMATION_INPUT_FILE_ACCEPT, AUTOMATION_INPUT_SUPPORTED_FILE_LABEL, AUTOMATION_TIMEZONE, isSupportedAutomationInputFileName } from "@/lib/automation-schemas";
import { findAutomationTemplate } from "@/lib/automation-templates";
import { createAutomation, fetchAutomation, updateAutomation } from "../api";
import { archiveAsset, fileToAsset, listAssets, uploadAsset } from "../../assets/api";
import { WEEKDAYS, type AttachmentFileCategory } from "./format";
import { getQuery, readError } from "./query";
import { AUTOMATION_INPUT_FORMATS, type EditorState, emptyEditor, editorFromTask, applyTemplate } from "./editor-state";
import { FormSection, Skeleton } from "./Primitives";
import { AttachmentPickerDialog } from "./AttachmentPickerDialog";

export function EditorView({ onError }: { onError: (message: string) => void }) {
  const pathname = usePathname();
  const router = useRouter();
  const [query, setQuery] = useState<{ template?: string; edit?: string; copy?: string }>({});
  const [state, setState] = useState<EditorState>(() => emptyEditor());
  const [loading, setLoading] = useState(Boolean(getQuery("edit") || getQuery("copy")));
  const [saving, setSaving] = useState(false);
  const [attachmentPickerOpen, setAttachmentPickerOpen] = useState(false);
  const [myFiles, setMyFiles] = useState<UserAsset[]>([]);
  const [myFilesLoading, setMyFilesLoading] = useState(false);
  const [myFilesError, setMyFilesError] = useState<string | null>(null);
  const [myFilesSearch, setMyFilesSearch] = useState("");
  const [myFilesCategory, setMyFilesCategory] =
    useState<AttachmentFileCategory>("all");
  const deferredMyFilesSearch = useDeferredValue(myFilesSearch);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const template = findAutomationTemplate(query.template);
  const editing = Boolean(query.edit);
  const copying = Boolean(query.copy);
  const allowedAssetFormats = AUTOMATION_INPUT_FORMATS;
  const inputFileAccept = AUTOMATION_INPUT_FILE_ACCEPT;
  const inputFileLabel = AUTOMATION_INPUT_SUPPORTED_FILE_LABEL;

  useEffect(() => {
    if (!attachmentPickerOpen) return;
    let cancelled = false;
    setMyFilesLoading(true);
    setMyFilesError(null);
    listAssets({
      status: "active",
      search: deferredMyFilesSearch.trim() || undefined,
      limit: 200,
    })
      .then((result) => {
        if (cancelled) return;
        setMyFiles(
          result.items.filter(
            (asset) =>
              Boolean(asset.currentVersionId) &&
              Boolean(
                asset.currentVersion?.format &&
                  allowedAssetFormats.has(asset.currentVersion.format),
              ),
          ),
        );
      })
      .catch((cause) => {
        if (!cancelled)
          setMyFilesError(
            cause instanceof Error ? cause.message : "我的文件暂时无法加载",
          );
      })
      .finally(() => {
        if (!cancelled) setMyFilesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [allowedAssetFormats, attachmentPickerOpen, deferredMyFilesSearch]);

  useEffect(
    () =>
      setQuery({
        template: getQuery("template") || undefined,
        edit: getQuery("edit") || undefined,
        copy: getQuery("copy") || undefined,
      }),
    [pathname],
  );
  useEffect(() => {
    let cancelled = false;
    const loadId = query.edit || query.copy;
    if (loadId) {
      fetchAutomation(loadId)
        .then((task) => {
          if (!cancelled) {
            setState(
              query.copy
                ? {
                    ...editorFromTask(task),
                    existingTask: undefined,
                    name: `${task.revision.name}（副本）`,
                  }
                : editorFromTask(task),
            );
            setLoading(false);
          }
        })
        .catch((cause) => {
          if (!cancelled) {
            onError(readError(cause));
            setLoading(false);
          }
        });
    } else {
      const next = emptyEditor();
      if (template) applyTemplate(next, template);
      if (!template) {
        fetch("/api/preferences")
          .then((response) => response.json() as Promise<{ ok?: boolean; data?: { defaultDeliveryMode?: "wechat" | "none" } }>)
          .then((payload) => {
            if (cancelled) return;
            if (payload.ok && payload.data?.defaultDeliveryMode === "wechat") {
              next.deliveryEnabled = true;
              next.deliveryMode = "wechat_summary";
            }
            setState(next);
            setLoading(false);
          })
          .catch(() => {
            if (cancelled) return;
            setState(next);
            setLoading(false);
          });
      } else {
        setState(next);
        setLoading(false);
      }
    }
    return () => {
      cancelled = true;
    };
  }, [onError, query.copy, query.edit, query.template, template]);

  function patch(next: Partial<EditorState>) {
    setState((current) => ({ ...current, ...next }));
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!state.name.trim()) {
      onError("请填写任务名称");
      return;
    }
    if (!state.description.trim()) {
      onError("请描述希望助手完成的事情");
      return;
    }
    if (state.fileError) {
      onError(state.fileError);
      return;
    }
    if (state.frequency === "weekly" && !state.weekdays.length) {
      onError("每周任务至少选择一天");
      return;
    }
    const needsInputAsset =
      template?.requirements.includes("input_asset") ||
      template?.requirements.includes("update_asset");
    if (
      needsInputAsset &&
      !state.file &&
      !state.selectedAsset &&
      !state.existingInputs?.length
    ) {
      onError("请在任务说明下添加需要处理的文件");
      return;
    }
    setSaving(true);
    let uploadedAsset: { assetId: string } | undefined;
    let persisted = false;
    try {
      const schedule: AutomationSchedule = {
        frequency: state.frequency,
        time: state.time,
        timezone: AUTOMATION_TIMEZONE,
        ...(state.frequency === "weekly" ? { weekdays: state.weekdays } : {}),
      };
      let inputs = state.existingInputs ?? [];
      if (state.file) {
        const file = await fileToAsset(state.file);
        const asset = await uploadAsset({
          ...file,
          name: state.file.name,
          idempotencyKey: `portal:automation-input:${createClientId()}`,
        });
        uploadedAsset = asset;
        inputs = [{ assetId: asset.assetId, role: "input", versionPolicy: "latest" }];
      } else if (state.selectedAsset) {
        inputs = [
          {
            assetId: state.selectedAsset.assetId,
            role: "input",
            versionPolicy: "latest",
          },
        ];
      }
      const output: AutomationOutputPolicy = { mode: "agent" };
      const delivery: AutomationDeliveryPolicy = !state.deliveryEnabled
        ? { mode: "none" }
        : state.deliveryMode === "wechat_on_condition"
          ? { mode: "wechat_on_condition", conditionVersion: 1 }
          : { mode: "wechat_summary" };
      const payload = {
        name: state.name.trim(),
        description: state.description.trim(),
        schedule,
        instruction: state.description.trim(),
        inputs,
        output,
        delivery,
      };
      if (state.existingTask)
        await updateAutomation(state.existingTask.taskId, {
          ...payload,
          expectedRevision: state.existingTask.currentRevision,
        });
      else await createAutomation(payload);
      persisted = true;
      router.push("/automations?view=tasks");
    } catch (cause) {
      if (uploadedAsset && !persisted)
        await archiveAsset(uploadedAsset.assetId).catch(() => undefined);
      onError(readError(cause));
    } finally {
      setSaving(false);
    }
  }

  if (loading)
    return (
      <main className="mx-auto max-w-3xl px-4 py-16">
        <Skeleton />
      </main>
    );
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-5 sm:px-6 lg:py-8">
      <Link
        href={
          editing || copying
            ? `/automations/${encodeURIComponent(query.edit || query.copy || "")}`
            : "/automations"
        }
        className="inline-flex items-center gap-1 text-sm text-[#6f7d73] hover:text-[#36543d]"
      >
        <ArrowLeft size={15} />
        返回
      </Link>
      <div className="mt-5 rounded-2xl border border-[#e0e7e1] bg-white p-5 shadow-[0_2px_6px_rgba(41,61,45,0.03)] sm:p-8">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-[#527a5d]">
              <Sparkles size={17} />
              <span className="text-sm font-medium">
                {editing ? "编辑任务" : copying ? "复制为新建任务" : "新建定时任务"}
              </span>
            </div>
            <h2 className="mt-2 text-2xl font-semibold tracking-tight">
              {editing
                ? state.name || "编辑定时任务"
                : copying
                  ? state.name || "复制定时任务"
                  : "让助手按时帮你做一件事"}
            </h2>
            <p className="mt-2 text-sm leading-6 text-[#77847a]">
              保存后会先保持暂停。确认一次结果符合预期，再开启定时执行。
            </p>
            {template ? (
              <p className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-[#f0f6f0] px-3 py-1.5 text-xs text-[#54705a]">
                基于：{template.name}
              </p>
            ) : null}
          </div>
        </div>
        <form className="mt-8 space-y-8" onSubmit={submit}>
          <FormSection
            number="01"
            title="基本信息"
            hint="用一句话告诉助手要完成什么。"
          >
            <label className="block">
              <span className="text-sm font-medium">任务名称</span>
              <input
                className="input-base mt-2 h-11"
                value={state.name}
                onChange={(event) => patch({ name: event.target.value })}
                maxLength={200}
                placeholder="例如：每周整理我的研究资料"
                required
              />
            </label>
            <label className="mt-4 block">
              <span className="text-sm font-medium">任务说明</span>
              <textarea
                className="input-base mt-2 min-h-36 resize-y leading-6"
                value={state.description}
                onChange={(event) => patch({ description: event.target.value })}
                maxLength={12000}
                placeholder="描述要处理什么、关注哪些规则，以及你希望看到什么结果。"
                required
              />
              <span className="mt-1.5 block text-xs text-[#8a958c]">
                如果需要处理文件，直接在下面添加附件；不需要文件就只写说明。
              </span>
            </label>
            <div className="mt-4">
              <input
                ref={fileInputRef}
                type="file"
                className="hidden"
                accept={inputFileAccept}
                onChange={(event) => {
                  const file = event.target.files?.[0] ?? null;
                  const supported = !file
                    ? true
                    : isSupportedAutomationInputFileName(file.name);
                  if (!supported) {
                    patch({
                      file: null,
                      fileError: `暂不支持该文件类型。当前仅支持 ${inputFileLabel} 文件。`,
                    });
                    event.currentTarget.value = "";
                    return;
                  }
                  patch({ file, selectedAsset: null, fileError: null });
                }}
              />
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="btn-secondary border-dashed"
                  onClick={() => setAttachmentPickerOpen(true)}
                >
                  <Paperclip size={16} />
                  添加附件
                </button>
                {state.file ? (
                  <span className="inline-flex max-w-full items-center gap-2 rounded-lg bg-[#f0f6f1] px-3 py-2 text-sm text-[#4d6854]">
                    <Paperclip size={14} />
                    <span className="max-w-[280px] truncate">
                      {state.file.name}
                    </span>
                    <button
                      type="button"
                      className="rounded p-0.5 hover:bg-white"
                      aria-label="移除附件"
                      onClick={() =>
                        patch({
                          file: null,
                          selectedAsset: null,
                          fileError: null,
                        })
                      }
                    >
                      <X size={14} />
                    </button>
                  </span>
                ) : state.selectedAsset ? (
                  <span className="inline-flex max-w-full items-center gap-2 rounded-lg bg-[#f0f6f1] px-3 py-2 text-sm text-[#4d6854]">
                    <FolderOpen size={14} />
                    <span className="max-w-[280px] truncate">
                      {state.selectedAsset.name || state.selectedAsset.currentVersion?.fileName}
                    </span>
                    <span className="text-xs text-[#7d8b80]">我的文件</span>
                    <button
                      type="button"
                      className="rounded p-0.5 hover:bg-white"
                      aria-label="移除附件"
                      onClick={() => patch({ selectedAsset: null, fileError: null })}
                    >
                      <X size={14} />
                    </button>
                  </span>
                ) : state.existingInputs?.length ? (
                  <span className="inline-flex items-center gap-2 rounded-lg bg-[#f0f6f1] px-3 py-2 text-sm text-[#4d6854]">
                    <Paperclip size={14} />
                    已附加文件
                  </span>
                ) : null}
              </div>
              {state.fileError ? (
                <p className="mt-2 text-xs text-red-600">{state.fileError}</p>
              ) : (
                <p className="mt-2 text-xs text-[#8a958c]">
                  支持 {inputFileLabel}
                  ，文件会安全保存在“我的文件”中。
                </p>
              )}
            </div>
          </FormSection>
          <FormSection
            number="02"
            title="执行时间"
            hint="全部时间均按北京时间执行。"
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <label>
                <span className="text-sm font-medium">执行频率</span>
                <select
                  className="input-base mt-2 h-11"
                  value={state.frequency}
                  onChange={(event) =>
                    patch({
                      frequency: event.target.value as EditorState["frequency"],
                    })
                  }
                >
                  <option value="daily">每天</option>
                  <option value="trading_days">交易日</option>
                  <option value="weekly">每周指定日期</option>
                </select>
              </label>
              <label>
                <span className="text-sm font-medium">执行时间</span>
                <input
                  className="input-base mt-2 h-11"
                  type="time"
                  value={state.time}
                  onChange={(event) => patch({ time: event.target.value })}
                  required
                />
              </label>
            </div>
            {state.frequency === "weekly" ? (
              <div className="mt-4">
                <span className="text-sm font-medium">每周执行日</span>
                <div className="mt-2 flex flex-wrap gap-2">
                  {WEEKDAYS.map(([value, label]) => (
                    <label
                      key={value}
                      className={`cursor-pointer rounded-lg border px-3 py-2 text-sm ${state.weekdays.includes(value) ? "border-[#91b498] bg-[#edf6ef] text-[#365d41]" : "border-[#dce4dd] text-[#707d73]"}`}
                    >
                      <input
                        type="checkbox"
                        className="sr-only"
                        checked={state.weekdays.includes(value)}
                        onChange={() =>
                          patch({
                            weekdays: state.weekdays.includes(value)
                              ? state.weekdays.filter((day) => day !== value)
                              : [...state.weekdays, value].sort(),
                          })
                        }
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </div>
            ) : null}
            <p className="mt-4 text-xs text-[#8a958c]">
              任务创建后不会自动开始，确认结果后可在详情页启用。
            </p>
          </FormSection>
          <FormSection
            number="03"
            title="结果投递"
            hint="这里决定这个任务是否声明结果投递；全局设置只控制失败/恢复提醒。"
          >
            <label className="flex cursor-pointer items-start justify-between gap-4 rounded-xl border border-[#dce7dd] bg-[#f7fbf7] p-4">
              <span className="flex gap-3">
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white text-[#527a5d]">
                  <Send size={16} />
                </span>
                  <span>
                  <span className="block text-sm font-medium">
                    发送执行结果通知
                  </span>
                  <span className="mt-1 block text-xs leading-5 text-[#7b887e]">
                    开启后，任务完成时会发送结果摘要（已绑定 QQ 走 QQ，否则走微信）。
                  </span>
                  <span className="mt-1 block text-[11px] leading-5 text-[#8a958c]">
                    关闭设置页的提醒不会改变这里的任务配置，也不会删除网页端运行结果。
                  </span>
                </span>
              </span>
              <input
                type="checkbox"
                className="mt-1 h-4 w-4 accent-[#52705f]"
                checked={state.deliveryEnabled}
                onChange={(event) =>
                  patch({ deliveryEnabled: event.target.checked })
                }
              />
            </label>
          </FormSection>
          <div className="flex flex-wrap justify-end gap-2 border-t border-[#edf0ed] pt-5">
            <Link
              href={
                editing || copying
                  ? `/automations/${encodeURIComponent(query.edit || query.copy || "")}`
                  : "/automations"
              }
              className="btn-secondary"
            >
              取消
            </Link>
            <button type="submit" className="btn-primary" disabled={saving}>
              {saving ? (
                <Loader2 size={16} className="animate-spin" />
              ) : (
                <Check size={16} />
              )}
              {editing ? "保存修改" : "创建任务"}
            </button>
          </div>
        </form>
      </div>
      {attachmentPickerOpen ? (
        <AttachmentPickerDialog
          files={myFiles}
          loading={myFilesLoading}
          error={myFilesError}
          search={myFilesSearch}
          category={myFilesCategory}
          allowedFormats={allowedAssetFormats}
          onSearchChange={setMyFilesSearch}
          onCategoryChange={setMyFilesCategory}
          onClose={() => setAttachmentPickerOpen(false)}
          onUpload={() => {
            setAttachmentPickerOpen(false);
            window.setTimeout(() => fileInputRef.current?.click(), 0);
          }}
          onSelect={(asset) => {
            patch({ file: null, selectedAsset: asset, fileError: null });
            setAttachmentPickerOpen(false);
          }}
        />
      ) : null}
    </main>
  );
}
