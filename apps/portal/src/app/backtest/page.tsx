import { redirect } from "next/navigation";

import { getCurrentSession } from "@/lib/auth";
import { BacktestLibrary } from "@/components/backtest/BacktestLibrary";

export const metadata = { title: "澜策 · 回测" };
export const dynamic = "force-dynamic";

export default async function BacktestPage() {
  const session = await getCurrentSession();
  if (!session) redirect("/login");
  if (session.mustChangePassword) redirect("/change-password");
  return <BacktestLibrary />;
}
