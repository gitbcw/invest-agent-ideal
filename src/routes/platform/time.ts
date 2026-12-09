import { createHash } from "node:crypto";

export function stableSuffix(value?: string | null) {
  return createHash("sha256").update(String(value || "")).digest("hex").slice(0, 10);
}
export function shanghaiDateKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((item) => [item.type, item.value]));
  return String(values.year) + "-" + String(values.month) + "-" + String(values.day);
}
export function shanghaiDateOffset(days: number) {
  const [year = NaN, month = NaN, day = NaN] = shanghaiDateKey().split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + days);
  return date.getUTCFullYear().toString().padStart(4, "0") +
    "-" + (date.getUTCMonth() + 1).toString().padStart(2, "0") +
    "-" + date.getUTCDate().toString().padStart(2, "0");
}
export function shanghaiDayStartIso(dateKey: string) {
  return new Date(dateKey + "T00:00:00+08:00").toISOString();
}
export function percentile(values: number[], ratio: number) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1));
  return sorted[index] ?? null;
}
