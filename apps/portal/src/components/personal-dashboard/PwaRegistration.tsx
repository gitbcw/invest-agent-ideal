"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Download, X } from "lucide-react";

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export function PwaRegistration({ profileId }: { profileId: string }) {
  const [installPrompt, setInstallPrompt] = useState<InstallPromptEvent | null>(null);
  const [showHelp, setShowHelp] = useState(false);
  const [secure, setSecure] = useState(false);
  const [workerState, setWorkerState] = useState<"registering" | "ready" | "unavailable">("unavailable");

  useEffect(() => {
    const isSecure = window.isSecureContext;
    setSecure(isSecure);
    const onInstallPrompt = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as InstallPromptEvent);
    };
    const onInstalled = () => setInstallPrompt(null);
    window.addEventListener("beforeinstallprompt", onInstallPrompt);
    window.addEventListener("appinstalled", onInstalled);

    if (isSecure && "serviceWorker" in navigator) {
      setWorkerState("registering");
      navigator.serviceWorker
        .register(`/pwa/sw.js?profile=${encodeURIComponent(profileId)}`, { scope: `/pwa/${profileId}` })
        .then(() => navigator.serviceWorker.ready)
        .then(() => setWorkerState("ready"))
        .catch(() => setWorkerState("unavailable"));
    }

    return () => {
      window.removeEventListener("beforeinstallprompt", onInstallPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, [profileId]);

  useEffect(() => {
    if (!showHelp) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setShowHelp(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showHelp]);

  const install = async () => {
    if (!installPrompt) {
      setShowHelp(true);
      return;
    }
    await installPrompt.prompt();
    const choice = await installPrompt.userChoice;
    if (choice.outcome === "accepted") setInstallPrompt(null);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void install()}
        data-service-worker={workerState}
        className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[#334861] bg-[#111d2b] px-3 text-xs font-medium text-[#bfd7f1] transition hover:border-[#659bd2] hover:text-white"
        title={secure ? "安装或查看安装说明" : "HTTP 预览；HTTPS 下可安装"}
      >
        <Download size={14} aria-hidden="true" />
        <span className="hidden sm:inline">安装应用</span>
        <span className="sm:hidden">安装</span>
      </button>
      {showHelp ? createPortal(
        <div className="fixed inset-0 z-[70] flex items-end justify-center p-3 sm:items-center" role="presentation" onClick={() => setShowHelp(false)}>
          <div className="absolute inset-0 bg-[#02060c]/70 backdrop-blur-sm" />
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="install-help-title"
            className="relative w-full max-w-md rounded-2xl border border-[#31445a] bg-[#101925] p-5 text-[#d7e4f2] shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <button type="button" aria-label="关闭安装说明" onClick={() => setShowHelp(false)} className="absolute right-3 top-3 rounded-full p-2 text-[#8398af] hover:bg-white/5 hover:text-white">
              <X size={18} aria-hidden="true" />
            </button>
            <h2 id="install-help-title" className="pr-8 text-lg font-semibold">安装专属工作台</h2>
            {secure ? (
              <div className="mt-4 space-y-3 text-sm leading-6 text-[#9fb2c7]">
                <p>浏览器出现安装提示时，可直接确认安装。没有提示时：</p>
                <p>Chrome / Edge：打开浏览器菜单，选择「安装应用」或「添加到主屏幕」。</p>
                <p>iPhone Safari：点「分享」，再选「添加到主屏幕」。</p>
                <p data-worker-ready={workerState === "ready"}>{workerState === "ready" ? "离线能力已就绪；打开过一次后，可在离线时重进本页。" : "离线能力正在准备，请稍候再试。"}</p>
              </div>
            ) : (
              <p className="mt-4 text-sm leading-6 text-[#9fb2c7]">当前是 HTTP 浏览器预览，所有主页功能仍可正常使用。部署到 HTTPS，或在 localhost 打开后，才能启用安装和离线能力。</p>
            )}
          </section>
        </div>,
        document.body
      ) : null}
    </>
  );
}
