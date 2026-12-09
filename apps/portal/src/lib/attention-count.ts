"use client";

import { useCallback, useEffect, useState } from "react";

/** 待办里“需要处理”的条数：左侧导航与问股页侧栏上的数字。 */
type CountPayload = { ok?: boolean; data?: { actionRequiredCount?: number } } | null;

export async function fetchAttentionCount(): Promise<number | undefined> {
  const response = await fetch("/api/attention");
  const payload = (await response.json().catch(() => null)) as CountPayload;
  return payload?.ok === true && typeof payload.data?.actionRequiredCount === "number" ? payload.data.actionRequiredCount : undefined;
}

/**
 * 任何一处处理了待办（关闭、已知悉）之后调用，导航上的数字随之刷新。
 * 导航只在挂载时取一次条数；不广播的话，在同一页里关掉一条待办后，红点要刷新页面才消失。
 */
export function notifyAttentionChanged(): void {
  window.dispatchEvent(new Event("attention-changed"));
}

export function useAttentionCount(): number | undefined {
  const [count, setCount] = useState<number | undefined>(undefined);
  const refresh = useCallback(() => {
    void fetchAttentionCount().then((next) => setCount(next)).catch(() => undefined);
  }, []);
  useEffect(() => {
    void refresh();
    window.addEventListener("attention-changed", refresh);
    return () => window.removeEventListener("attention-changed", refresh);
  }, [refresh]);
  return count;
}
