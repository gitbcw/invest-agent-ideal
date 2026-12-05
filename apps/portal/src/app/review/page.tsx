import { redirect } from "next/navigation";

import { getCurrentSession } from "@/lib/auth";
import { ReviewLibrary } from "@/components/review/method/ReviewLibrary";

export const metadata = { title: "澜策 · 复盘" };
export const dynamic = "force-dynamic";

export default async function ReviewPage() {
  const session = await getCurrentSession();
  if (!session) redirect("/login");
  if (session.mustChangePassword) redirect("/change-password");
  return <ReviewLibrary />;
}
