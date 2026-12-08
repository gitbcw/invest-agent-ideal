"use client";

import { CircleAlert, X } from "lucide-react";
import type { AutomationTaskRun, AutomationTaskStatus } from "@/lib/protocol";
import { statusMeta, runStatus } from "./format";

export function FormSection({
  children,
}: {
  children: React.ReactNode;
  number?: string;
  title?: string;
  hint?: string;
}) {
  return <section>{children}</section>;
}

export function Info({
  label,
  value,
  danger = false,
}: {
  label: string;
  value: string;
  danger?: boolean;
}) {
  return (
    <div className="rounded-xl bg-[#f6f8f6] px-4 py-3">
      <p className="text-xs text-[#89948b]">{label}</p>
      <p
        className={`mt-1 text-sm font-medium ${danger ? "text-[#a4544a]" : "text-[#405047]"}`}
      >
        {value}
      </p>
    </div>
  );
}

export function InfoBlock({
  title,
  icon,
  text,
}: {
  title: string;
  icon: React.ReactNode;
  text: string;
}) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-[#e9eee9] p-4">
      <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#eef5ef] text-[#55765c]">
        {icon}
      </span>
      <div>
        <p className="text-xs text-[#89948b]">{title}</p>
        <p className="mt-1 text-sm font-medium text-[#4b5c50]">{text}</p>
      </div>
    </div>
  );
}

export function StatusBadge({ status }: { status: AutomationTaskStatus }) {
  const meta = statusMeta(status);
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium"
      style={{ backgroundColor: meta.bg, color: meta.text }}
    >
      <span
        className="h-1.5 w-1.5 rounded-full"
        style={{ backgroundColor: meta.dot }}
      />
      {meta.label}
    </span>
  );
}

export function StatusRunBadge({
  status,
  attempt = 1,
}: {
  status: AutomationTaskRun["status"];
  attempt?: number;
}) {
  const meta = runStatus(status, attempt);
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${meta.bg} ${meta.text}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
      {meta.label}
    </span>
  );
}

export function ErrorBanner({
  message,
  onClose,
  onRetry,
}: {
  message: string;
  onClose: () => void;
  onRetry: () => void;
}) {
  return (
    <div className="flex items-start gap-2 rounded-xl border border-[#f0d2cd] bg-[#fff7f5] px-3 py-2.5 text-sm text-[#984c43]">
      <CircleAlert size={17} className="mt-0.5 shrink-0" />
      <span className="flex-1">{message}</span>
      <button
        type="button"
        className="rounded-md px-2 py-1 text-xs font-medium text-[#984c43] hover:bg-white"
        onClick={onRetry}
      >
        重试
      </button>
      <button
        type="button"
        aria-label="关闭错误提示"
        className="rounded p-0.5 hover:bg-white"
        onClick={onClose}
      >
        <X size={15} />
      </button>
    </div>
  );
}

export function NotFoundState({ onBack }: { onBack: () => void }) {
  return (
    <main className="mx-auto max-w-2xl px-4 py-20 text-center">
      <CircleAlert size={34} className="mx-auto text-[#9ca8a0]" />
      <h2 className="mt-3 text-lg font-semibold">找不到这个自动化内容</h2>
      <button type="button" className="btn-primary mt-5" onClick={onBack}>
        返回
      </button>
    </main>
  );
}

export function Skeleton() {
  return <div className="h-16 animate-pulse rounded-xl bg-[#e9eee9]" />;
}
