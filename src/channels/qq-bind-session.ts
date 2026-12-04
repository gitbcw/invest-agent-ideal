import QRCode from "qrcode";

import { logger } from "../lib/logger.js";
import { clearQqBinding, loadQqBinding, saveQqBinding, type QqBindingScope } from "./qq-binding-store.js";
import { startQqConnect, type QqConnectCallbacks, type QqConnectOptions } from "./qq-connect.js";

export type QqBindStage = "waiting_scan" | "connected" | "error";

/**
 * 与 /api/wechat/binding 同一状态形状（bound/stage/message/qrcodeDataUrl）。
 * Portal 面板只在 stage === "waiting_scan" 且有二维码时轮询，所以「刷新中」等
 * 中间态只改 message，不改 stage。
 */
export interface QqBindState {
  bound: boolean;
  stage: QqBindStage | null;
  message: string | null;
  qrcodeDataUrl: string | null;
  boundAt: string | null;
}

interface ActiveBind {
  stop: () => void;
  qrcodeDataUrl: string | null;
  message: string | null;
  /** 二维码就绪（或会话已结束）时兑现；并发的 start 等它，不重复申请绑定任务。 */
  shown: Promise<void>;
  settleShown: () => void;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

export interface QqBindSessionDependencies {
  startConnect?: (callbacks: QqConnectCallbacks, options: QqConnectOptions) => () => void;
  renderQrcode?: (url: string) => Promise<string>;
  /** 二维码展示后多久没有任何进展就放弃，默认 10 分钟。 */
  idleTimeoutMs?: number;
  /** 绑定落盘后触发（server 装配时接到 gateway manager 即时上线连接）。 */
  onBindingSaved?: (scope: QqBindingScope) => void;
  /** 解绑删除凭据后触发。 */
  onBindingCleared?: (scope: QqBindingScope) => void;
}

const DEFAULT_IDLE_TIMEOUT_MS = 10 * 60 * 1000;
const QR_SOURCE = "invest-agent";

function scopeKey(scope: QqBindingScope): string {
  return `${scope.userId}\u0000${scope.projectId ?? ""}\u0000${scope.instanceId ?? ""}`;
}

/** 用户侧 QQ 扫码绑定会话：每个 scope 同时只允许一个进行中的绑定，凭据只落盘不外传。 */
export class QqBindSessions {
  readonly #active = new Map<string, ActiveBind>();
  readonly #failures = new Map<string, string>();
  readonly #startConnect: NonNullable<QqBindSessionDependencies["startConnect"]>;
  readonly #renderQrcode: NonNullable<QqBindSessionDependencies["renderQrcode"]>;
  readonly #idleTimeoutMs: number;
  readonly #onBindingSaved: QqBindSessionDependencies["onBindingSaved"];
  readonly #onBindingCleared: QqBindSessionDependencies["onBindingCleared"];

  constructor(deps: QqBindSessionDependencies = {}) {
    this.#startConnect = deps.startConnect ?? startQqConnect;
    this.#renderQrcode = deps.renderQrcode
      ?? ((url) => QRCode.toDataURL(url, { width: 260, margin: 1, errorCorrectionLevel: "M" }));
    this.#idleTimeoutMs = deps.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.#onBindingSaved = deps.onBindingSaved;
    this.#onBindingCleared = deps.onBindingCleared;
  }

  /** 当前状态快照：只读、无副作用、不含凭据。 */
  state(scope: QqBindingScope): QqBindState {
    const key = scopeKey(scope);
    const binding = loadQqBinding(scope);
    if (binding) {
      return { bound: true, stage: "connected", message: null, qrcodeDataUrl: null, boundAt: binding.boundAt };
    }
    const active = this.#active.get(key);
    if (active) {
      return {
        bound: false,
        stage: "waiting_scan",
        message: active.qrcodeDataUrl ? active.message : "正在生成二维码…",
        qrcodeDataUrl: active.qrcodeDataUrl,
        boundAt: null,
      };
    }
    const failure = this.#failures.get(key);
    if (failure) {
      return { bound: false, stage: "error", message: failure, qrcodeDataUrl: null, boundAt: null };
    }
    return { bound: false, stage: null, message: null, qrcodeDataUrl: null, boundAt: null };
  }

  /** 开始扫码绑定；返回时二维码已就绪，或已带着失败原因结束（经 state 表达，不抛错）。 */
  async start(scope: QqBindingScope): Promise<QqBindState> {
    const key = scopeKey(scope);
    // 已绑定不再新建：每次扫码都会在腾讯侧新建一个机器人，占用该 QQ 号的名额。
    if (loadQqBinding(scope)) return this.state(scope);
    const running = this.#active.get(key);
    if (running) {
      await running.shown;
      return this.state(scope);
    }
    this.#failures.delete(key);

    let settleShown!: () => void;
    const shown = new Promise<void>((resolve) => { settleShown = resolve; });
    const active: ActiveBind = {
      stop: () => {},
      qrcodeDataUrl: null,
      message: "正在生成二维码…",
      shown,
      settleShown,
      idleTimer: null,
    };
    const isCurrent = () => this.#active.get(key) === active;
    const armIdleTimeout = () => {
      if (active.idleTimer) clearTimeout(active.idleTimer);
      active.idleTimer = setTimeout(() => {
        if (isCurrent()) this.#fail(key, active, "二维码已超时，请重新生成");
      }, this.#idleTimeoutMs);
      active.idleTimer.unref?.();
    };
    const controller = new AbortController();
    this.#active.set(key, active);

    const stop = this.#startConnect({
      onQrDisplayed: async (url) => {
        if (!isCurrent()) return;
        active.message = "等待扫码…";
        try {
          const qrcodeDataUrl = await this.#renderQrcode(url);
          if (!isCurrent()) return;
          active.qrcodeDataUrl = qrcodeDataUrl;
          armIdleTimeout();
          settleShown();
        } catch (error) {
          this.#fail(key, active, `二维码生成失败: ${error instanceof Error ? error.message : String(error)}`);
        }
      },
      onQrExpired: () => {
        if (isCurrent()) active.message = "二维码已过期，正在刷新…";
      },
      onSuccess: (credentials) => {
        if (!isCurrent()) return;
        if (!credentials.userOpenid) {
          this.#fail(key, active, "扫码成功但未返回收件人标识，请重新扫码");
          return;
        }
        saveQqBinding(scope, {
          appId: credentials.appId,
          appSecret: credentials.appSecret,
          userOpenid: credentials.userOpenid,
        });
        try {
          this.#onBindingSaved?.(scope);
        } catch (error) {
          logger.warn(`QQ 绑定上线回调失败: ${error instanceof Error ? error.message : String(error)}`);
        }
        this.#active.delete(key);
        this.#release(active);
        settleShown();
      },
      onFailure: (error) => {
        if (isCurrent()) this.#fail(key, active, `绑定失败：${error.message}`);
      },
    }, { signal: controller.signal, source: QR_SOURCE });
    active.stop = () => {
      stop();
      controller.abort();
    };
    await shown;
    return this.state(scope);
  }

  /** 放弃进行中的绑定，不留下失败提示。 */
  cancel(scope: QqBindingScope): void {
    const key = scopeKey(scope);
    const active = this.#active.get(key);
    if (active) {
      // 先摘除再停止：连接若同步回调 onFailure，isCurrent() 已为 false，不会重入。
      this.#active.delete(key);
      this.#release(active);
    }
  }

  /** 解除绑定：停止进行中的会话并删除已落盘的凭据。 */
  clear(scope: QqBindingScope): void {
    const key = scopeKey(scope);
    this.cancel(scope);
    if (clearQqBinding(scope)) {
      try {
        this.#onBindingCleared?.(scope);
      } catch (error) {
        logger.warn(`QQ 解绑下线回调失败: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    this.#failures.delete(key);
  }

  #release(active: ActiveBind): void {
    active.stop();
    if (active.idleTimer) clearTimeout(active.idleTimer);
    active.idleTimer = null;
  }

  #fail(key: string, active: ActiveBind, message: string): void {
    this.#active.delete(key);
    this.#release(active);
    this.#failures.set(key, message);
    active.settleShown();
  }
}
