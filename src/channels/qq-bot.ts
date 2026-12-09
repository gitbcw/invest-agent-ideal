import { readFileSync } from "node:fs";
import path from "node:path";
import { loadQqBinding } from "./qq-binding-store.js";

const DEFAULT_CREDENTIALS_PATH = "/Users/combo/MyFile/my-data/combo-ai-os/.dsh-home/.credentials.yaml";
const TEXT_CHUNK_LIMIT = 5000;
const TOKEN_URL = "https://bots.qq.com/app/getAppAccessToken";
const API_BASE_URL = "https://api.sgroup.qq.com";

export type QqDeliveryResult =
  | { ok: true; reason: "sent"; sentChunks: number }
  | { ok: false; reason: "qq_not_configured" | "qq_api_error"; errorMessage: string; sentChunks: number };

 interface QqBotConfig {
  appId: string;
  appSecret: string;
  userOpenid: string;
}

interface QqSendOptions {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}

const tokenCache = new Map<string, { token: string; expiresAt: number }>();

function parseCredentialFile(text: string): { appId?: string; appSecret?: string; userOpenid?: string } {
  const fields: Record<string, string> = {};
  let inRecord = false;
  let recordIndent = -1;
  for (const line of text.split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    if (indent <= 1) {
      inRecord = false;
      continue;
    }
    const key = line.trim().split(":")[0] ?? "";
    if (indent === 2 && key.startsWith("dsh-qq-plugin/app-")) {
      inRecord = true;
      recordIndent = indent;
      continue;
    }
    if (inRecord && indent > recordIndent) {
      const match = line.trim().match(/^(\w+):\s*(.*)$/);
      if (!match) continue;
      const [, field, value] = match;
      if (field && value) fields[field] = value.replace(/^["']|["']$/g, "");
    }
  }
  return fields;
}

function configuredOpenid(userId: string, env: NodeJS.ProcessEnv): string | undefined {
  const mapText = env.QQ_BOT_USER_OPENID_MAP?.trim();
  if (mapText) {
    const parsed: unknown = JSON.parse(mapText);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("QQ_BOT_USER_OPENID_MAP must be a JSON object");
    }
    const mapped = (parsed as Record<string, unknown>)[userId];
    if (typeof mapped === "string" && mapped.trim()) return mapped.trim();
  }
  return env.QQ_BOT_USER_OPENID?.trim() || undefined;
}

function stateOpenid(statePath: string, credentialOpenid?: string): string | undefined {
  try {
    const state = JSON.parse(readFileSync(statePath, "utf8")) as {
      accounts?: Record<string, { enabled?: boolean; userOpenid?: string }>;
    };
    for (const account of Object.values(state.accounts ?? {})) {
      if (account.enabled && account.userOpenid && (!credentialOpenid || account.userOpenid === credentialOpenid)) {
        return account.userOpenid;
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function resolveConfig(userId: string, env: NodeJS.ProcessEnv, scope?: { instanceId?: string }): QqBotConfig {
  // 用户在设置页扫码绑定的专属机器人优先；未绑定回落到管理员配置的共享凭据。
  const binding = scope?.instanceId ? loadQqBinding({ userId, instanceId: scope.instanceId }) : null;
  if (binding && binding.userId === userId) {
    return { appId: binding.appId, appSecret: binding.appSecret, userOpenid: binding.userOpenid };
  }
  const credentialsPath = env.QQ_BOT_CREDENTIALS_PATH?.trim() || DEFAULT_CREDENTIALS_PATH;
  let appId = env.QQ_BOT_APP_ID?.trim();
  let appSecret = env.QQ_BOT_APP_SECRET?.trim();
  let credentialOpenid: string | undefined;
  if (!appId && !appSecret) {
    const file = parseCredentialFile(readFileSync(credentialsPath, "utf8"));
    appId = file.appId;
    appSecret = file.appSecret;
    credentialOpenid = file.userOpenid;
  }
  if (!appId || !appSecret) throw new Error("QQ bot app credentials are not configured");

  const userOpenid = configuredOpenid(userId, env)
    ?? stateOpenid(env.QQ_BOT_STATE_PATH?.trim() || path.join(path.dirname(credentialsPath), "qq", "state.json"), credentialOpenid)
    ?? credentialOpenid;
  if (!userOpenid) throw new Error(`QQ bot recipient is not configured for user ${userId}`);
  return { appId, appSecret, userOpenid };
}

async function responseJson(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

async function fetchWithTimeout(fetchImpl: typeof fetch, url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

async function accessToken(config: QqBotConfig, fetchImpl: typeof fetch): Promise<string> {
  const cached = tokenCache.get(config.appId);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
  const response = await fetchWithTimeout(fetchImpl, TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ appId: config.appId, clientSecret: config.appSecret }),
  }, 10_000);
  const data = await responseJson(response);
  if (!response.ok) throw new Error(`QQ token request failed with HTTP ${response.status}`);
  if (typeof data.access_token !== "string" || !data.access_token) {
    throw new Error("QQ token response did not contain an access token");
  }
  const expiresIn = typeof data.expires_in === "number" ? data.expires_in : Number(data.expires_in) || 7200;
  tokenCache.set(config.appId, { token: data.access_token, expiresAt: Date.now() + expiresIn * 1000 });
  return data.access_token;
}

/** Gateway 接收器与发送侧共用同一 appId 的 token 缓存。 */
export const fetchQqBotAccessToken = accessToken;

export function chunkQqText(text: string): string[] {
  const chunks: string[] = [];
  for (let offset = 0; offset < text.length; offset += TEXT_CHUNK_LIMIT) {
    chunks.push(text.slice(offset, offset + TEXT_CHUNK_LIMIT));
  }
  return chunks.length > 0 ? chunks : [text];
}

/** 官方约束：同一 msg_id 的被动回复窗口 60 分钟、最多 4 条（msg_seq 1..4）。 */
export const QQ_PASSIVE_REPLY_MAX = 4;

/** 官方错误码（errorMessage 中以 ` code=N` 携带）。 */
export const QQ_ERROR_CODES = {
  /** 被动回复超窗/超量（40034128 / 40034005）→ 应回落主动消息。 */
  passiveExhausted: [40034128, 40034005],
  /** 相同 msg_id+msg_seq 重复发送 → 幂等信号，视为已发送。 */
  duplicatePassiveSeq: 40054005,
  /** 主动消息日额度超限。 */
  activeQuotaExceeded: 40034100,
} as const;

export function qqErrorCodeFromMessage(errorMessage: string): number | null {
  const match = /code=(\d+)/.exec(errorMessage);
  return match ? Number(match[1]) : null;
}

/**
 * 该 scope 是否有可用的 QQ 收件人，automation 通知据此选通道：
 * 1) 用户在设置页扫码绑定的专属机器人；
 * 2) 管理员经 QQ_BOT_USER_OPENID_MAP / QQ_BOT_USER_OPENID 明确指定的共享收件人。
 * 凭据文件自带的 openid 不算——那会把所有用户的通知发到同一个 QQ。只读配置，不发网络请求。
 */
export function hasQqRecipient(scope: { userId: string; instanceId?: string }, env: NodeJS.ProcessEnv = process.env): boolean {
  const binding = scope.instanceId ? loadQqBinding({ userId: scope.userId, instanceId: scope.instanceId }) : null;
  if (binding && binding.userId === scope.userId) return true;
  if (!configuredOpenid(scope.userId, env)) return false;
  try {
    resolveConfig(scope.userId, env);
    return true;
  } catch {
    return false;
  }
}

export async function sendQqTextMessage(input: {
  userId: string;
  instanceId?: string;
  message: string;
  sentChunks?: number;
  /** 被动回复：引用用户消息的 msg_id；缺省为主动消息。 */
  msgId?: string;
  /** 被动回复序号（同一 msg_id 内 1..4）；缺省按分片序自动编号。 */
  msgSeq?: number;
}, options: QqSendOptions = {}): Promise<QqDeliveryResult> {
  const sentChunks = input.sentChunks ?? 0;
  let config: QqBotConfig;
  try {
    config = resolveConfig(input.userId, options.env ?? process.env, input);
  } catch (error) {
    return {
      ok: false,
      reason: "qq_not_configured",
      errorMessage: error instanceof Error ? error.message : String(error),
      sentChunks,
    };
  }
  if (!input.message.trim()) {
    return { ok: false, reason: "qq_api_error", errorMessage: "QQ message content must not be empty", sentChunks };
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  let completed = sentChunks;
  try {
    const token = await accessToken(config, fetchImpl);
    const chunks = chunkQqText(input.message);
    for (let chunkIndex = sentChunks; chunkIndex < chunks.length; chunkIndex += 1) {
      const chunk = chunks[chunkIndex];
      const body: Record<string, unknown> = { content: chunk, msg_type: 0 };
      if (input.msgId) {
        body.msg_id = input.msgId;
        body.msg_seq = input.msgSeq ?? (chunkIndex + 1);
      }
      const response = await fetchImpl(`${API_BASE_URL}/v2/users/${encodeURIComponent(config.userOpenid)}/messages`, {
        method: "POST",
        headers: {
          Authorization: `QQBot ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) {
        const data = await responseJson(response);
        const code = typeof data.code === "number" || typeof data.code === "string" ? ` code=${data.code}` : "";
        return {
          ok: false,
          reason: "qq_api_error",
          errorMessage: `QQ message request failed with HTTP ${response.status}${code}`,
          sentChunks: completed,
        };
      }
      completed += 1;
    }
    return { ok: true, reason: "sent", sentChunks: completed };
  } catch (error) {
    const message = error instanceof Error && error.name === "TimeoutError"
      ? "QQ request timed out"
      : error instanceof Error ? error.message : String(error);
    return { ok: false, reason: "qq_api_error", errorMessage: message.slice(0, 300), sentChunks: completed };
  }
}
