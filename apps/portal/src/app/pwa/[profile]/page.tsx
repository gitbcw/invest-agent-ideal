import type { Metadata, Viewport } from "next";
import { notFound } from "next/navigation";

import { PersonalDashboard } from "@/components/personal-dashboard/PersonalDashboard";
import { getDashboardProfile, listDashboardProfiles } from "@/lib/personal-dashboard/registry";

interface PageProps {
  params: { profile: string };
}

export function generateStaticParams() {
  return listDashboardProfiles().map((profile) => ({ profile: profile.id }));
}

export function generateMetadata({ params }: PageProps): Metadata {
  const profile = getDashboardProfile(params.profile);
  if (!profile) return { title: "专属工作台不存在" };
  return {
    title: `${profile.displayName} · 策略工作台`,
    description: `${profile.displayName}的专属策略监控实验主页，样例数据，非实时行情。`,
    manifest: `/pwa/${profile.id}/manifest.webmanifest`,
    applicationName: `${profile.displayName}策略工作台`,
    appleWebApp: {
      capable: true,
      title: profile.shortName,
      statusBarStyle: "black-translucent"
    },
    icons: {
      icon: `/pwa/${profile.id}/icon-192.png`,
      apple: `/pwa/${profile.id}/icon-192.png`
    }
  };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#070b12",
  colorScheme: "dark"
};

export default function PersonalDashboardPage({ params }: PageProps) {
  const profile = getDashboardProfile(params.profile);
  if (!profile) notFound();
  return <PersonalDashboard profile={profile} />;
}
