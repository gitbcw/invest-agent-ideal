import type { AutomationSchedule, AutomationTask, AutomationTaskRun, AutomationTaskStatus } from "@/lib/protocol";

export const WEEKDAYS = [
  [1, "周一"],
  [2, "周二"],
  [3, "周三"],
  [4, "周四"],
  [5, "周五"],
  [6, "周六"],
  [7, "周日"],
] as const;

export type AttachmentFileCategory = "all" | "document" | "spreadsheet" | "image";

export function assetFileCategory(format?: string): Exclude<AttachmentFileCategory, "all"> {
  if (format === "csv" || format === "xlsx") return "spreadsheet";
  if (["png", "jpeg", "webp", "svg"].includes(format || ""))
    return "image";
  return "document";
}

export function formatAutomationInput(format?: string): string {
  const labels: Record<string, string> = {
    markdown: "Markdown",
    html: "HTML",
    csv: "CSV",
    xlsx: "Excel",
    pdf: "PDF",
    png: "PNG",
    jpeg: "JPEG",
    webp: "WebP",
    svg: "SVG",
  };
  return labels[format || ""] || "文件";
}

export function statusMeta(status: AutomationTaskStatus) {
  return (
    {
      paused: {
        label: "已暂停",
        dot: "#8b9890",
        bg: "#eef1ef",
        text: "#5f6d64",
      },
      active: {
        label: "定时执行中",
        dot: "#3c9a5a",
        bg: "#eaf6ed",
        text: "#397448",
      },
      needs_attention: {
        label: "需要处理",
        dot: "#d58b32",
        bg: "#fff5df",
        text: "#986118",
      },
      archived: {
        label: "已归档",
        dot: "#9ca49e",
        bg: "#f0f1f0",
        text: "#68716b",
      },
      deleted: {
        label: "已删除",
        dot: "#9ca49e",
        bg: "#f0f1f0",
        text: "#68716b",
      },
    } as const
  )[status];
}

export function runStatus(status: AutomationTaskRun["status"], attempt = 1) {
  const meta = (
    {
      running: {
        label: "运行中",
        dot: "bg-blue-500",
        bg: "bg-blue-50",
        text: "text-blue-700",
      },
      succeeded: {
        label: attempt > 1 ? "恢复后成功" : "成功",
        dot: "bg-emerald-500",
        bg: "bg-emerald-50",
        text: "text-emerald-700",
      },
      failed: {
        label: "失败",
        dot: "bg-red-500",
        bg: "bg-red-50",
        text: "text-red-700",
      },
      skipped: {
        label: "已跳过",
        dot: "bg-slate-100",
        bg: "bg-slate-50",
        text: "text-slate-600",
      },
      cancelled: {
        label: "已取消",
        dot: "bg-zinc-400",
        bg: "bg-zinc-50",
        text: "text-zinc-600",
      },
    } as const
  )[status];
  return meta;
}

export function runStatusLabel(status: AutomationTaskRun["status"], attempt = 1) {
  return runStatus(status, attempt).label;
}

export function formatSchedule(schedule: AutomationSchedule) {
  const frequency =
    schedule.frequency === "daily"
      ? "每天"
      : schedule.frequency === "trading_days" || schedule.frequency === "weekdays"
        ? "交易日"
        : `每周 ${(schedule.weekdays ?? [])
            .map((day) => WEEKDAYS.find(([value]) => value === day)?.[1])
            .filter(Boolean)
            .join("、")}`;
  return `${frequency} ${schedule.time}`;
}

export function formatDate(value: string) {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? value
    : parsed.toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        dateStyle: "short",
        timeStyle: "short",
      });
}

export function formatRelative(value: string) {
  const diff = new Date(value).getTime() - Date.now();
  const minutes = Math.round(Math.abs(diff) / 60000);
  if (minutes < 60)
    return diff >= 0 ? `${minutes || 1} 分钟后` : `${minutes || 1} 分钟前`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return diff >= 0 ? `${hours} 小时后` : `${hours} 小时前`;
  const days = Math.round(hours / 24);
  return diff >= 0 ? `${days} 天后` : `${days} 天前`;
}

function shanghaiDateBoundary(value: string, offsetDays: number) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const start = new Date(`${value}T00:00:00+08:00`);
  if (Number.isNaN(start.getTime())) return undefined;
  start.setUTCDate(start.getUTCDate() + offsetDays);
  return start.toISOString();
}

export function startDateForQuery(value: string) {
  return shanghaiDateBoundary(value, 0);
}

export function endDateForQuery(value: string) {
  return shanghaiDateBoundary(value, 1);
}

export function deliveryLabel(delivery: AutomationTask["revision"]["delivery"]) {
  if (!delivery || delivery.mode === "none") return "不推送";
  return delivery.mode === "wechat_summary"
    ? "完成后推送通知"
    : "有重要变化时推送通知";
}

export function deliveryStatusLabel(status: AutomationTaskRun["deliveryStatus"]) {
  return (
    (
      {
        not_requested: "未请求",
        pending: "等待投递",
        sent: "已发送",
        suppressed: "按条件未发送",
        failed: "投递失败",
      } as Record<string, string>
    )[status || "not_requested"] || "未投递"
  );
}

export function sanitizeRunSummary(value: string): string {
  return value
    .replace(/本文件为修复本轮输出而重新生成于暂存目录。?/g, "本次结果文件已重新生成。")
    .replace(/修复上一轮(?:的)?最终提交[^。]*。?/g, "本次结果已按校验要求重新整理。")
    .replace(/暂存目录中的 automation-sheet\.mjs 仅供参考、无法执行。?/g, "")
    .replace(/暂存目录/g, "结果文件目录");
}

export function groupRunsByDate(runs: AutomationTaskRun[]) {
  const formatter = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "numeric",
    day: "numeric",
  });
  const detailFormatter = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "numeric",
    day: "numeric",
    weekday: "short",
  });
  const today = formatter.format(new Date());
  const yesterday = formatter.format(new Date(Date.now() - 86400000));
  const groups = new Map<
    string,
    { key: string; label: string; runs: AutomationTaskRun[] }
  >();
  for (const run of runs) {
    const value = run.finishedAt || run.createdAt;
    const key = formatter.format(new Date(value));
    const detail = detailFormatter.formatToParts(new Date(value));
    const month = detail.find((part) => part.type === "month")?.value || "";
    const day = detail.find((part) => part.type === "day")?.value || "";
    const weekday = detail.find((part) => part.type === "weekday")?.value || "";
    const label =
      key === today
        ? "今天"
        : key === yesterday
          ? "昨天"
          : `${weekday}（${month}/${day}）`;
    if (!groups.has(key)) groups.set(key, { key, label, runs: [] });
    groups.get(key)!.runs.push(run);
  }
  return [...groups.values()];
}

export function formatFrequency(value: AutomationSchedule["frequency"]) {
  return value === "daily" ? "每天" : value === "weekly" ? "每周" : "交易日";
}
