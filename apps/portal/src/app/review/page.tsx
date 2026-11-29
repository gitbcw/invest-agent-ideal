import { redirect } from "next/navigation";

import { getCurrentSession } from "@/lib/auth";
import { PortalSidebar } from "@/components/navigation/PortalSidebar";
import { ReviewShell } from "@/components/review/ReviewShell";

export const metadata = { title: "澜策 · 复盘" };

export default async function ReviewPage() {
  const session = await getCurrentSession();
  if (!session) redirect("/login");
  if (session.mustChangePassword) redirect("/change-password");
  return (
    <div className="flex min-h-dvh bg-[#f7f8f7] text-[#202123]">
      <div className="hidden sm:block"><PortalSidebar active="review" /></div>
      <ReviewShell username={session.username} />
    </div>
  );
}
