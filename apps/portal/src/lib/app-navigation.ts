"use client";

import { useCallback } from "react";
import { useRouter } from "next/navigation";

/**
 * 应用内软导航：门户页之间的跳转走 Next 客户端路由，不整页刷新——
 * 整页跳转会掐断聊天页在途的 fetch（同步等待轮次回复）。
 *
 * 仍需整页跳转的场景：登出、会话失效跳 /login（要彻底重置客户端状态），
 * 统一经 resetClientState。
 */
export function useAppNavigate() {
  const router = useRouter();
  return useCallback((href: string) => {
    router.push(href);
  }, [router]);
}

/** 整页跳转的唯一出口：登出、会话失效。传 href 跳转，不传则刷新当前页。 */
/* eslint-disable no-restricted-syntax -- 整页跳转的唯一出口，其余调用点由 lint 规则拦截 */
export function resetClientState(href?: string): void {
  if (href === undefined) {
    window.location.reload();
    return;
  }
  window.location.assign(href);
}
/* eslint-enable no-restricted-syntax */
