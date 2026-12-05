/**
 * 复盘结果的读形状（T-837）：原始结果（review.result.save 的入参形状）→ 页面读的形状。
 * 只搬运、分列、计数，不计算任何复盘口径。mock、样例预览与将来的其他读方共用。
 */
import type {
  ReviewColumnSpec, ReviewMethodContract, ReviewResultEntry, ReviewResultItem, ReviewStatusSummary, ReviewTableRow,
} from "@/lib/protocol";

export interface ReviewRawItem { itemId: string; rows?: Array<Record<string, unknown>>; entries?: Array<Record<string, unknown>>; text?: string | null }

/** 原始结果（review.result.save 的入参形状）→ 页面读的形状。不做任何计算，只搬运与分列。 */
function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : value === undefined || value === null ? "" : String(value);
}

function toNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value.replace(/[,，\s]/g, ""));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function toReviewResultItems(contract: ReviewMethodContract, raw: ReviewRawItem[]): ReviewResultItem[] {
  return contract.items.map((item): ReviewResultItem => {
    const source = raw.find((candidate) => candidate.itemId === item.itemId);
    if (item.shape === "table" && item.table) {
      const columns = item.table.columns;
      const dataColumns = columns.filter((column) => !item.table!.entityKey.includes(column.key));
      const rows: ReviewTableRow[] = (source?.rows ?? []).map((row) => ({
        entity: Object.fromEntries(item.table!.entityKey.map((key) => [key, text(row[key])])),
        date: item.table!.dateKey ? text(row[item.table!.dateKey]) || null : null,
        values: Object.fromEntries(dataColumns.filter((column) => column.type === "number").map((column) => [column.key, toNumber(row[column.key])])),
        texts: Object.fromEntries(dataColumns.filter((column) => column.type === "text").map((column) => [column.key, text(row[column.key])])),
      }));
      return { itemId: item.itemId, rows, entries: [], text: null };
    }
    if (item.shape === "entries" && item.entries) {
      const entries: ReviewResultEntry[] = (source?.entries ?? []).map((entry) => {
        const fields = entry.fields !== undefined && entry.fields !== null && typeof entry.fields === "object"
          ? entry.fields as Record<string, unknown>
          : entry;
        return {
          id: text(entry.id),
          fields: Object.fromEntries(item.entries!.fields.map((field) => [field, text(fields[field])])),
          status: text(entry.status) || null,
          date: text(entry.date) || null,
          verifiedAt: text(entry.verifiedAt) || null,
          note: text(entry.note) || null,
        };
      });
      return { itemId: item.itemId, rows: [], entries, text: null };
    }
    return { itemId: item.itemId, rows: [], entries: [], text: typeof source?.text === "string" ? source.text : null };
  });
}

export function statusSummary(contract: ReviewMethodContract, items: ReviewResultItem[]): ReviewStatusSummary[] {
  return contract.items.flatMap((item) => {
    if (!item.entries?.statuses) return [];
    const entries = items.find((candidate) => candidate.itemId === item.itemId)?.entries ?? [];
    const counts = new Map<string | null, number>();
    for (const entry of entries) counts.set(entry.status, (counts.get(entry.status) ?? 0) + 1);
    return [{
      itemId: item.itemId,
      byStatus: [
        ...item.entries.statuses.map((status) => ({ status, count: counts.get(status) ?? 0 })),
        ...(counts.has(null) ? [{ status: null, count: counts.get(null) ?? 0 }] : []),
      ],
      hit: entries.filter((entry) => entry.status === item.entries!.hit).length,
      miss: entries.filter((entry) => entry.status === item.entries!.miss).length,
    }];
  });
}

