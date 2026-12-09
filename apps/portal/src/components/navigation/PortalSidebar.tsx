"use client";

import { useEffect, useState } from "react";

import { fetchCurrentUser, logout } from "@/components/chat/api";
import { resetClientState, useAppNavigate } from "@/lib/app-navigation";
import { PortalNav, type PortalSection } from "./PortalNav";
import { useAttentionCount } from "@/lib/attention-count";

// 非聊天页只挂主导航；二级栏由各页面自己的列表承担（方案一外壳，2026-12-04）。
export function PortalSidebar({ active }: { active: PortalSection }) {
  const appNavigate = useAppNavigate();
  const [username, setUsername] = useState("用户");
  const attentionCount = useAttentionCount();

  useEffect(() => {
    void fetchCurrentUser().then((user) => setUsername(user?.username || "用户")).catch(() => undefined);
  }, []);

  return <PortalNav
    active={active}
    username={username}
    attentionCount={attentionCount}
    onOpenManual={() => appNavigate("/manual")}
    onOpenUsage={() => appNavigate("/usage")}
    onChangePassword={() => appNavigate("/change-password")}
    onLogout={() => void logout().then(() => resetClientState("/login"))}
  />;
}
