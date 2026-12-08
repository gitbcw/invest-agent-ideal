/** ISO 时间串显示到分钟（"2026-12-08 10:00"），空值显示破折号。只截取串里的时间，不做时区换算。 */
export function formatIsoMinute(value: string | null | undefined): string {
  if (!value) return "—";
  return value.replace("T", " ").slice(0, 16);
}

/** 按浏览器所在时区换算后显示到月、日、时、分（"12/8 09:05"），空值或无法解析时返回空串。 */
export function formatLocalMinute(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })
    : "";
}
