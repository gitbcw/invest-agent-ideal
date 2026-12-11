import { redirect } from "next/navigation";
import { getCurrentSession } from "@/lib/auth";

/** 向导页本身是客户端组件，登录检查在这里做，和 /attention、/settings 等页面一样在页面层拦。 */
export const dynamic = "force-dynamic";

export default async function OnboardingLayout({ children }: { children: React.ReactNode }) {
  const session = await getCurrentSession();
  if (!session) redirect("/login");
  return children;
}
