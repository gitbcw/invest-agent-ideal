/**
 * 报告归属的研究对象（方案一「报告」页的二级栏）。
 * 报告名称没有结构化字段，这里只按名称做保守归组：带证券代码的按代码归组，
 * 其余去掉日期后按名称归组；名称去掉日期后为空的归入「其他」。
 */
export interface ReportObject { key: string; label: string; code: string | null; }

const CODE_PATTERN = /(?<!\d)(\d{5,6})(?!\d)/;
const DATE_PATTERN = /\d{4}\s*[-_.年/]?\s*\d{1,2}\s*[-_.月/]?\s*\d{1,2}\s*日?/g;

export function reportObject(name: string): ReportObject {
  const codeMatch = CODE_PATTERN.exec(name);
  const withoutDate = name.replace(DATE_PATTERN, " ");
  const code = codeMatch ? codeMatch[1] : null;
  const label = (code ? withoutDate.replace(code, " ") : withoutDate)
    .replace(/[_\-—–·.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (code) return { key: `code:${code}`, label: label || `标的 ${code}`, code };
  return { key: label ? `name:${label}` : "other", label: label || "其他", code: null };
}
