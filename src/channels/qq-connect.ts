import { createDecipheriv, randomBytes } from "node:crypto";

// 腾讯官方「扫码连接」（T-824，2026-11-29）：本机申请绑定任务 → 手机 QQ 扫
// connect.html 二维码 → 轮询拿到当场创建的专属机器人 AppID/AppSecret
// （AES-256-GCM 回传）与扫码人 openid。协议与 @tencent-connect/qqbot-connector
// 1.2.0 一致；该包发布的 CJS 构建缺文件而本项目运行时是 CJS，故按协议直连两个
// 接口（与 qq-bot.ts 发送侧不依赖官方 SDK 同一取舍）。

const CONNECT_HOST = "q.qq.com";
const CREATE_TASK_URL = `https://${CONNECT_HOST}/lite/create_bind_task`;
const POLL_RESULT_URL = `https://${CONNECT_HOST}/lite/poll_bind_result`;
const POLL_INTERVAL_MS = 2_000;
const REQUEST_TIMEOUT_MS = 10_000;
const BIND_STATUS = { none: 0, pending: 1, completed: 2, expired: 3 } as const;

export interface QqConnectCredentials {
  appId: string;
  appSecret: string;
  /** 扫码人的 openid，即 C2C 消息的收件人。 */
  userOpenid?: string;
}

export interface QqConnectCallbacks {
  onSuccess: (credentials: QqConnectCredentials) => void;
  onFailure: (error: Error) => void;
  /** 二维码链接就绪；过期换新任务后会再次触发。 */
  onQrDisplayed: (url: string) => void | Promise<void>;
  onQrExpired?: () => void;
}

export interface QqConnectOptions {
  /** 外部取消信号。 */
  signal?: AbortSignal;
  /** 拼进二维码链接的来源标识；扫码页默认显示「第三方机器人」。 */
  source?: string;
  fetchImpl?: typeof fetch;
  intervalMs?: number;
}

interface BindTask {
  taskId: string;
  /** 申请任务时生成的 base64 密钥，用于解密回传的 AppSecret。 */
  key: string;
}

interface BindTaskResult {
  status: number;
  appId: string;
  encryptedSecret: string;
  userOpenid?: string;
}

function cancelledError(): Error {
  return new Error("已取消");
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(cancelledError());
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(cancelledError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function postJson<T>(fetchImpl: typeof fetch, url: string, body: Record<string, unknown>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw cancelledError();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} from ${url}`);
    }
    return await response.json() as T;
  } catch (error) {
    if (signal.aborted) throw cancelledError();
    if (error instanceof Error && error.name === "AbortError") throw new Error(`timeout fetching ${url}`);
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}

async function createBindTask(fetchImpl: typeof fetch, signal: AbortSignal): Promise<BindTask> {
  const key = randomBytes(32).toString("base64");
  const result = await postJson<{ retcode?: number; msg?: string; data?: { task_id?: string } }>(
    fetchImpl,
    CREATE_TASK_URL,
    { key },
    signal,
  );
  if (result.retcode !== 0) throw new Error(result.msg ?? "create_bind_task failed");
  if (!result.data?.task_id) throw new Error("create_bind_task: missing task_id");
  return { taskId: result.data.task_id, key };
}

async function pollBindResult(fetchImpl: typeof fetch, task: BindTask, signal: AbortSignal): Promise<BindTaskResult> {
  const result = await postJson<{
    retcode?: number;
    msg?: string;
    data?: { status?: number; bot_appid?: string | number; bot_encrypt_secret?: string; user_openid?: string };
  }>(fetchImpl, POLL_RESULT_URL, { task_id: task.taskId }, signal);
  if (result.retcode !== 0) throw new Error(result.msg ?? "poll_bind_result failed");
  return {
    status: result.data?.status ?? BIND_STATUS.none,
    appId: String(result.data?.bot_appid ?? ""),
    encryptedSecret: result.data?.bot_encrypt_secret ?? "",
    userOpenid: result.data?.user_openid || undefined,
  };
}

export function buildQqConnectUrl(taskId: string, source = ""): string {
  return `https://${CONNECT_HOST}/qqbot/openclaw/connect.html?task_id=${encodeURIComponent(taskId)}&source=${encodeURIComponent(source)}&_wv=2`;
}

/** AES-256-GCM 解密回传的 AppSecret：密文为 base64(IV 12 字节 + 密文 + AuthTag 16 字节)。 */
export function decryptQqBotSecret(encryptedBase64: string, keyBase64: string): string {
  const encrypted = Buffer.from(encryptedBase64, "base64");
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(keyBase64, "base64"), encrypted.subarray(0, 12));
  decipher.setAuthTag(encrypted.subarray(encrypted.length - 16));
  return Buffer.concat([decipher.update(encrypted.subarray(12, encrypted.length - 16)), decipher.final()]).toString("utf8");
}

/**
 * 启动一次扫码连接并返回取消函数。成功时回调 onSuccess（仅一次）；取消、申请任务
 * 失败或回调抛错时回调 onFailure。轮询瞬时失败不终止绑定，下一轮重试；二维码
 * 过期后自动申请新任务并再次回调 onQrDisplayed。
 */
export function startQqConnect(callbacks: QqConnectCallbacks, options: QqConnectOptions = {}): () => void {
  const fetchImpl = options.fetchImpl ?? fetch;
  const intervalMs = options.intervalMs ?? POLL_INTERVAL_MS;
  const controller = new AbortController();
  const forwardAbort = () => controller.abort();
  if (options.signal?.aborted) controller.abort();
  else options.signal?.addEventListener("abort", forwardAbort, { once: true });
  const { signal } = controller;

  void (async () => {
    try {
      while (!signal.aborted) {
        const task = await createBindTask(fetchImpl, signal).catch((error) => {
          if (signal.aborted) throw cancelledError();
          throw new Error(`获取绑定任务失败: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
        });
        await callbacks.onQrDisplayed(buildQqConnectUrl(task.taskId, options.source));
        for (;;) {
          let result: BindTaskResult;
          try {
            result = await pollBindResult(fetchImpl, task, signal);
          } catch (error) {
            if (signal.aborted) throw cancelledError();
            await sleep(intervalMs, signal);
            continue;
          }
          if (result.status === BIND_STATUS.completed) {
            callbacks.onSuccess({
              appId: result.appId,
              appSecret: decryptQqBotSecret(result.encryptedSecret, task.key),
              userOpenid: result.userOpenid,
            });
            return;
          }
          if (result.status === BIND_STATUS.expired) break;
          await sleep(intervalMs, signal);
        }
        callbacks.onQrExpired?.();
      }
      callbacks.onFailure(cancelledError());
    } catch (error) {
      callbacks.onFailure(signal.aborted ? cancelledError() : error instanceof Error ? error : new Error(String(error)));
    } finally {
      options.signal?.removeEventListener("abort", forwardAbort);
    }
  })();

  return () => controller.abort();
}
