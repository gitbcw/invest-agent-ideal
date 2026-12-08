import { DEFAULT_INSTANCE_ID, DEFAULT_USER_ID } from "../lib/user-context.js";

interface ActiveWeixinTask {
  userId: string;
  instanceId: string;
  conversationId: string;
  kind: "complex";
  startedAt: number;
  expiresAt: number;
}

const activeTasks = new Map<string, ActiveWeixinTask>();

function taskKey(userId?: string, instanceId?: string, conversationId?: string) {
  return [
    userId || DEFAULT_USER_ID,
    instanceId || DEFAULT_INSTANCE_ID,
    conversationId || "weixin-mobile",
  ].join("\n");
}

function cleanupExpired(now = Date.now()) {
  for (const [key, task] of activeTasks) {
    if (task.expiresAt <= now) activeTasks.delete(key);
  }
}

export function hasActiveWeixinComplexTask(input: {
  userId?: string;
  instanceId?: string;
  conversationId?: string;
} = {}) {
  cleanupExpired();
  const userId = input.userId || DEFAULT_USER_ID;
  const instanceId = input.instanceId || DEFAULT_INSTANCE_ID;
  const conversationId = input.conversationId;
  if (conversationId) {
    return activeTasks.has(taskKey(userId, instanceId, conversationId));
  }
  for (const task of activeTasks.values()) {
    if (task.userId === userId && task.instanceId === instanceId) return true;
  }
  return false;
}
