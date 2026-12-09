import { redirect } from "next/navigation";
import { getCurrentSession } from "@/lib/auth";

export const metadata = { title: "澜策 · 运行记录" };

export default async function AutomationRunsPage({
  searchParams,
}: {
  searchParams?: Record<string, string | string[] | undefined>;
}) {
  const session = await getCurrentSession();
  if (!session) redirect("/login");
  if (session.mustChangePassword) redirect("/change-password");
  // 带上地址栏里的筛选条件：/automations/runs?statuses=failed 这类深链接跳转后筛选不丢
  const pairs: [string, string][] = [];
  for (const [key, value] of Object.entries(searchParams ?? {})) {
    if (Array.isArray(value)) for (const item of value) pairs.push([key, item]);
    else if (value !== undefined) pairs.push([key, value]);
  }
  const query = new URLSearchParams(pairs).toString();
  redirect(`/automations?view=runs${query ? `&${query}` : ""}`);
}
