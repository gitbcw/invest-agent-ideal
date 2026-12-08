/**
 * MCP 控制面。
 *
 * 职责:per-server 的运行时启停覆盖 (mcp_server_overrides):写入并应用到 McpRegistry。
 *
 * 启停模型 (借鉴 ToolRegistry disable(name, reason) 语义):
 *   - env 是启动时基线 (由 activateIf 规则求值,决定 server 是否注册)。
 *   - DB 覆盖是运行时层,优先级高于 env 基线:存在覆盖行时按覆盖值启停,不存在时保持 env 基线。
 *   - 覆盖只作用于"已注册"的 server;未注册的 (env 未激活) 写覆盖无效 (避免凭空启用未配置的 server)。
 *
 * 安全约束:覆盖不得绕过 activation 的注册门,未注册的 server_id 拒绝写覆盖 (返回 false)。
 *
 * 会话侧消费:src/mastra/external-mcp.ts 的 listActivatedExternalMcps 按同一模型求值
 * 有效启停 (env 激活 + 覆盖未禁用),管理接口与 Agent 会话读的是同一份覆盖。
 */

import { sqlite } from "../db/index.js";
import { logger } from "../lib/logger.js";
import { getMcpRegistry, type McpServerRegistration } from "../mcp/mcp-registry.js";
import { isExternalRegistrationActivated } from "../mcp/external-mcp-registrations.js";

export type McpServerOverride = {
  serverId: string;
  enabled: boolean;
  reason: string | null;
  updatedAt: string;
};

/**
 * 读取一条覆盖记录。不存在返回 null。
 * SQLite 存 INTEGER (0/1),这里转成 boolean。
 */
export function readMcpServerOverride(serverId: string): McpServerOverride | null {
  const row = sqlite
    .prepare("SELECT server_id AS serverId, enabled, reason, updated_at AS updatedAt FROM mcp_server_overrides WHERE server_id = ?")
    .get(serverId) as { serverId: string; enabled: number; reason: string | null; updatedAt: string } | undefined;
  if (!row) return null;
  return { serverId: row.serverId, enabled: row.enabled === 1, reason: row.reason, updatedAt: row.updatedAt };
}

/**
 * 读取全部覆盖记录 (UI 展示用)。
 */
export function readAllMcpServerOverrides(): McpServerOverride[] {
  const rows = sqlite
    .prepare("SELECT server_id AS serverId, enabled, reason, updated_at AS updatedAt FROM mcp_server_overrides ORDER BY updated_at DESC")
    .all() as Array<{ serverId: string; enabled: number; reason: string | null; updatedAt: string }>;
  return rows.map((row) => ({ serverId: row.serverId, enabled: row.enabled === 1, reason: row.reason, updatedAt: row.updatedAt }));
}

/**
 * 会话侧读取被覆盖禁用的 server id 集合。
 *
 * 表不存在 (进程未建表) 或数据库不可读时返回空集并退回 env 基线:读取失败不能让
 * 外部 MCP 接入整体失败,也不能被当成"全部禁用"。
 */
export function readDisabledMcpServerOverrideIds(): Set<string> {
  try {
    return new Set(readAllMcpServerOverrides().filter((override) => !override.enabled).map((override) => override.serverId));
  } catch (error) {
    logger.warn(`读取 MCP 启停覆盖失败,按 env 基线处理: ${(error as Error).message}`);
    return new Set();
  }
}

/** 写一条覆盖 (upsert) 并立即应用到 registry;server 未注册时不写并返回 false。reason 记录启停理由,为空存 null。 */
export function applyMcpServerOverride(
  serverId: string,
  enabled: boolean,
  reason?: string,
): boolean {
  const registry = getMcpRegistry();
  const reg = registry.getRegistration(serverId);
  if (!reg) return false;
  const now = new Date().toISOString();
  sqlite
    .prepare(
      "INSERT INTO mcp_server_overrides (server_id, enabled, reason, updated_at) VALUES (?, ?, ?, ?) " +
        "ON CONFLICT(server_id) DO UPDATE SET enabled=excluded.enabled, reason=excluded.reason, updated_at=excluded.updated_at",
    )
    .run(serverId, enabled ? 1 : 0, reason?.trim() || null, now);
  // 立即应用到进程内 registry 单例
  registry.setEnabled(serverId, enabled);
  return true;
}

/**
 * 清除一条覆盖 (回到 env 基线)：删行的同时把 registry 的 enabled 恢复为 env 激活结果，
 * 使管理接口展示与会话侧求值立即一致。
 * 有 activateIf 的 server 按当前 env 重新求值；没有 activateIf 的只有内建项，注册即启用。
 * server 未注册时只删行（覆盖本就不该存在）。
 */
export function clearMcpServerOverride(serverId: string): boolean {
  const result = sqlite.prepare("DELETE FROM mcp_server_overrides WHERE server_id = ?").run(serverId);
  const registry = getMcpRegistry();
  const reg = registry.getRegistration(serverId);
  if (reg) registry.setEnabled(serverId, envBaselineEnabled(reg));
  return result.changes > 0;
}

function envBaselineEnabled(reg: McpServerRegistration): boolean {
  return reg.activateIf ? isExternalRegistrationActivated(reg) : true;
}

/**
 * 启动时把 DB 覆盖应用到 registry 单例。
 * 在 getMcpRegistry() 首次构造之后调用一次。
 * 幂等:每条覆盖只在 server 已注册时生效。
 */
export function applyMcpServerOverridesOnStartup(): void {
  const registry = getMcpRegistry();
  const overrides = readAllMcpServerOverrides();
  for (const override of overrides) {
    if (registry.getRegistration(override.serverId)) {
      registry.setEnabled(override.serverId, override.enabled);
    }
  }
}
