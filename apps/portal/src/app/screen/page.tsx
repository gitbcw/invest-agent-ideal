import { redirect } from "next/navigation";

import { getCurrentSession } from "@/lib/auth";
import { ScreenLibrary } from "@/components/screen/ScreenLibrary";

export const metadata = { title: "澜策 · 选股" };
export const dynamic = "force-dynamic";

export default async function ScreenPage() {
  const session = await getCurrentSession();
  if (!session) redirect("/login");
  if (session.mustChangePassword) redirect("/change-password");
  return <ScreenLibrary />;
}
