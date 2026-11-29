import type { ReviewRowDetail, ReviewTableSlice, ReviewTablesListResult } from "@/lib/protocol";

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { credentials: "same-origin", headers: { Accept: "application/json" } });
  const body = (await response.json().catch(() => null)) as { ok?: boolean; data?: T; error?: { message?: string } } | null;
  if (!body?.ok) throw new Error(body?.error?.message ?? "加载失败");
  return body.data as T;
}

export function fetchReviewTables(): Promise<ReviewTablesListResult["tables"]> {
  return getJson<ReviewTablesListResult>("/api/review-tables").then((result) => result.tables ?? []);
}

export function fetchReviewRows(taskId: string, range: { from: string; to: string }): Promise<ReviewTableSlice> {
  const params = new URLSearchParams({ from: range.from, to: range.to });
  return getJson<ReviewTableSlice>(`/api/review-tables/${encodeURIComponent(taskId)}?${params.toString()}`);
}

export function fetchReviewRow(taskId: string, date: string, name: string): Promise<ReviewRowDetail> {
  const params = new URLSearchParams({ date, name });
  return getJson<ReviewRowDetail>(`/api/review-tables/${encodeURIComponent(taskId)}/row?${params.toString()}`);
}
