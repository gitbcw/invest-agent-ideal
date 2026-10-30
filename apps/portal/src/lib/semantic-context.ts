import type { ConversationContextKind, ConversationContextRef } from "@/lib/protocol";

const ALLOWED_KINDS = new Set<ConversationContextKind>([
  "asset",
  "strategy",
  "skill",
  "automation_task",
  "attention",
]);

export const CONTEXT_KIND_LABEL: Record<ConversationContextKind, string> = {
  asset: "文件",
  strategy: "策略",
  skill: "技能",
  automation_task: "任务",
  attention: "待处理事项",
};

export function semanticContextChatUrl(ref: ConversationContextRef): string {
  const params = new URLSearchParams({
    new: "1",
    contextKind: ref.kind,
    contextId: ref.id,
    contextLabel: ref.label,
  });
  if (ref.versionId) params.set("contextVersion", ref.versionId);
  return `/chat?${params.toString()}`;
}

export function readSemanticContextFromUrl(href: string): ConversationContextRef | null {
  const url = new URL(href, "http://portal.local");
  const kind = url.searchParams.get("contextKind") as ConversationContextKind | null;
  const id = url.searchParams.get("contextId")?.trim() || "";
  const label = url.searchParams.get("contextLabel")?.trim().slice(0, 200) || "";
  const versionId = url.searchParams.get("contextVersion")?.trim() || undefined;
  if (!kind || !ALLOWED_KINDS.has(kind) || !id || id.length > 200 || !label) return null;
  return { kind, id, label, ...(versionId ? { versionId: versionId.slice(0, 200) } : {}) };
}

export function stripSemanticContextParams(href: string): string {
  const url = new URL(href, "http://portal.local");
  for (const key of ["contextKind", "contextId", "contextLabel", "contextVersion"]) {
    url.searchParams.delete(key);
  }
  return `${url.pathname}${url.search}${url.hash}`;
}
