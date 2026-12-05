"use client";

/**
 * 推送通道说明（2026-12-05 用户裁决）：微信与 QQ 各自的优势和限制要在设置页讲清楚，且要简单明确。
 * - 微信：出站消息必须带 context_token，有效期 24 小时，只有用户主动发消息才会刷新；
 *   超过 24 小时没说话推送送不到（对应 weixin-message-bridge 的 context_expired / session_expired）。
 * - QQ：单聊主动消息无需用户先发消息（QQ 开放平台「消息收发概述」）。
 */
export function PushChannelGuide() {
  return (
    <section className="flex max-w-2xl flex-col gap-3 rounded-lg border border-[#dfe3df] bg-white p-5">
      <div>
        <h2 className="text-sm font-semibold">推送通道怎么选</h2>
        <p className="mt-1 text-xs text-[#7a827c]">自动化任务的结果与提醒只走其中一个通道：绑定了 QQ 就发 QQ，没绑定就发微信。</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <article className="flex flex-col gap-1.5 rounded-lg border border-[#cfe3d4] bg-[#f7fbf8] p-3">
          <h3 className="text-sm font-medium text-[#365b40]">QQ（推荐）</h3>
          <p className="text-sm leading-6 text-[#202123]">随时都能收到。助手可以主动发消息，不用你先说话。</p>
        </article>
        <article className="flex flex-col gap-1.5 rounded-lg border border-[#e3e6e3] bg-[#fafbfa] p-3">
          <h3 className="text-sm font-medium text-[#303632]">微信</h3>
          <p className="text-sm leading-6 text-[#202123]">你 24 小时内给助手发过消息，才能收到推送。</p>
          <p className="text-xs leading-5 text-[#59635c]">超过 24 小时没说话，消息就送不到；等你发一条之后才恢复。</p>
        </article>
      </div>
    </section>
  );
}
