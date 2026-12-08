import { redirect } from "next/navigation";

import { getCurrentSession } from "@/lib/auth";
import LoginPage from "./login/page";
import { DecisionHome } from "@/components/home/DecisionHome";

// 决策首页，只按地址访问（无菜单入口）；登录后落在问股 /chat。
export const dynamic = "force-dynamic";

export default async function HomePage() {
  const session = await getCurrentSession();
  if (!session) return <LoginPage />;
  if (session.mustChangePassword) redirect("/change-password");
  return <DecisionHome username={session.username} />;
}
