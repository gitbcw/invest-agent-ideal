import { redirect } from "next/navigation";

import { getCurrentSession } from "@/lib/auth";
import { ReportLibrary } from "@/components/reports/ReportLibrary";

export const metadata = { title: "澜策 · 报告" };
export const dynamic = "force-dynamic";

export default async function ReportsPage() {
  const session = await getCurrentSession();
  if (!session) redirect("/login");
  if (session.mustChangePassword) redirect("/change-password");
  return <ReportLibrary />;
}
