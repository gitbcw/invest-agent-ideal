"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { BadgeCheck, Loader2, QrCode, RefreshCw } from "lucide-react";

interface BindingState {
  bound: boolean;
  stage: string | null;
  message: string | null;
  qrcodeDataUrl: string | null;
  boundAt?: string | null;
}

/**
 * QQ 绑定面板（T-824，2026-11-29）：绑定 = 手机 QQ 扫系统生成的二维码——腾讯
 * 当场为该用户创建专属机器人，凭据落盘到实例，自动化通知即发到扫码的 QQ。
 * 状态契约与微信绑定面板一致；只在 waiting_scan 且有二维码时轮询。
 */
export function QqBindingPanel() {
  const [state, setState] = useState<BindingState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/qq/binding", { cache: "no-store" });
      const payload = (await res.json()) as { ok?: boolean; data?: BindingState } & BindingState;
      const body = (payload?.data ?? payload) as BindingState;
      if (res.ok && typeof body?.bound === "boolean") {
        setState(body);
        return body;
      }
      throw new Error("bad response");
    } catch {
      setError("状态查询失败，可稍后重试");
      return null;
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // 扫码等待中（waiting_scan）时轮询，绑定成功或失败即停。
  useEffect(() => {
    if (state?.bound || state?.stage !== "waiting_scan") {
      if (timerRef.current) clearInterval(timerRef.current);
      return;
    }
    if (!state?.qrcodeDataUrl) return;
    timerRef.current = setInterval(() => { void load(); }, 3000);
    return () => { if (timerRef.current) clearInterval(timerRef.current); };
  }, [state?.bound, state?.stage, state?.qrcodeDataUrl, load]);

  const startQr = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/qq/binding/qrcode", { method: "POST" });
      const payload = (await res.json()) as { ok?: boolean; data?: BindingState; error?: string } & BindingState;
      const body = (payload?.data ?? payload) as BindingState;
      if (!res.ok || !payload?.ok) throw new Error(payload?.error ?? "bad response");
      setState(body);
    } catch {
      setError("生成二维码失败，请重试");
    } finally {
      setBusy(false);
    }
  }, []);

  const unbind = useCallback(async () => {
    if (!window.confirm("解除 QQ 绑定？你的 QQ 将不再收到推送，自动化通知改发微信。")) return;
    setBusy(true);
    try {
      await fetch("/api/qq/binding", { method: "DELETE" });
      await load();
    } finally {
      setBusy(false);
    }
  }, [load]);

  if (state === null) {
    // 查询失败不能停在「加载中」：否则后端不可用时没有任何可见原因（2026-11-29 生产事故）。
    return (
      <div className="flex items-center gap-2 py-6 text-sm text-neutral-500">
        {error ? (
          <>
            <p className="text-xs text-red-600">{error}</p>
            <button type="button" onClick={() => void load()} className="text-xs text-neutral-600 underline-offset-2 hover:underline">重试</button>
          </>
        ) : (
          <><Loader2 size={15} className="animate-spin" /> 加载中…</>
        )}
      </div>
    );
  }

  if (state.bound) {
    const boundAt = state.boundAt ? new Date(state.boundAt) : null;
    const boundAtText = boundAt && !Number.isNaN(boundAt.getTime())
      ? boundAt.toLocaleString("zh-CN", { hour12: false })
      : "";
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#cfe3d4] bg-[#f4f9f5] p-4">
        <div className="flex items-center gap-2">
          <BadgeCheck size={16} className="text-[#365b40]" />
          <div>
            <p className="text-sm font-medium">已绑定 QQ</p>
            <p className="text-xs text-neutral-500">{boundAtText ? `绑定于 ${boundAtText} · 自动化任务的结果与提醒发到这个 QQ` : (state.message ?? "")}</p>
          </div>
        </div>
        <button type="button" onClick={() => void unbind()} disabled={busy} className="h-8 rounded-md border border-neutral-200 px-3 text-xs text-neutral-600 transition hover:bg-neutral-50">
          解除绑定
        </button>
      </div>
    );
  }

  if (state.qrcodeDataUrl) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-neutral-300 p-4">
        {error ? <p className="text-xs text-red-600">{error}</p> : null}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={state.qrcodeDataUrl} alt="QQ 绑定二维码" className="h-52 w-52" />
        <p className="text-sm text-neutral-700">用手机 QQ 扫码，即完成绑定</p>
        <div className="flex items-center gap-3 text-xs text-neutral-400">
          <span className="flex items-center gap-1"><Loader2 size={11} className="animate-spin" /> {state.message ?? "等待扫码…"}</span>
          <button type="button" onClick={() => void load()} className="inline-flex items-center gap-1 text-neutral-500 hover:text-neutral-700">
            <RefreshCw size={11} /> 刷新状态
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-neutral-300 p-6">
      {error ? <p className="text-xs text-red-600">{error}</p> : null}
      {state.stage === "error" && state.message ? <p className="text-xs text-neutral-500">{state.message}</p> : null}
      <button type="button" onClick={() => void startQr()} disabled={busy} className="flex h-9 items-center gap-2 rounded-md bg-[#365b40] px-5 text-sm font-medium text-white transition hover:bg-[#2c4c35] disabled:opacity-40">
        <QrCode size={15} /> {busy ? "生成中…" : "生成二维码"}
      </button>
      <p className="text-xs text-neutral-500">扫码即绑定：这个 QQ 将成为你账号的自动化通知通道</p>
    </div>
  );
}
