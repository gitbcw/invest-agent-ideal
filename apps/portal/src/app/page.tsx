import { redirect } from "next/navigation";

import { getCurrentSession } from "@/lib/auth";
import LoginPage from "./login/page";
import { DecisionHome } from "@/components/home/DecisionHome";

// 决策首页（方案一，2026-12-04 用户裁决）：登录后先落在首页，对话在 /chat（问股）。
export const dynamic = "force-dynamic";

export default async function HomePage() {
  const session = await getCurrentSession();
  if (!session) return <LoginPage />;
  if (session.mustChangePassword) redirect("/change-password");
  return <DecisionHome username={session.username} />;
}
