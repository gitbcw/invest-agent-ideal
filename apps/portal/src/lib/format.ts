/**
 * Portal 显示时间的统一口径：按北京时间（Asia/Shanghai）换算。
 * 后端存的是 UTC 时间串，自动化任务的时点也都按北京时间表述；直接截取时间串或按浏览器
 * 时区换算，都会让显示出来的时间与任务时点对不上。
 */

const SHANGHAI = "Asia/Shanghai";

/** 时间戳显示到分钟（"2026/12/8 07:33"）；空值或无法解析时显示破折号。 */
export function formatTimestamp(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString("zh-CN", { timeZone: SHANGHAI, dateStyle: "short", timeStyle: "short" })
    : "—";
}

/** 时间戳只显示月、日、时、分（"12/8 08:25"），用在年份显然的列表里；空值或无法解析时返回空串。 */
export function formatMonthDayTime(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString("zh-CN", { timeZone: SHANGHAI, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })
    : "";
}

/** 时间戳只显示时、分（"08:25"）；空值或无法解析时显示破折号。 */
export function formatClockTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleTimeString("zh-CN", { timeZone: SHANGHAI, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    : "—";
}

/** 北京时间的日期键（"2026-12-08"），用来判断某个时间戳算不算“今天”。 */
export function beijingDayKey(date: Date): string {
  const pick = beijingPart(date, { year: "numeric", month: "2-digit", day: "2-digit" });
  return `${pick("year")}-${pick("month")}-${pick("day")}`;
}

/** 北京时间是几点（0–23）。 */
export function beijingHour(date: Date): number {
  return Number(beijingPart(date, { hour: "numeric", hourCycle: "h23" })("hour"));
}

/** 北京时间的日期文案（"12月9日星期三"）。 */
export function beijingDateLabel(date: Date): string {
  return new Intl.DateTimeFormat("zh-CN", { timeZone: SHANGHAI, month: "long", day: "numeric", weekday: "long" }).format(date);
}

function beijingPart(date: Date, options: Intl.DateTimeFormatOptions) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: SHANGHAI, ...options }).formatToParts(date);
  return (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
}
