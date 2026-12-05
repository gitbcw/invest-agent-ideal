import { mgDashboardProfile } from "./mg";
import type { DashboardProfile } from "./types";

const profiles: Record<string, DashboardProfile> = {
  [mgDashboardProfile.id]: mgDashboardProfile
};

export function getDashboardProfile(profileId: string): DashboardProfile | null {
  return profiles[profileId] ?? null;
}

export function listDashboardProfiles(): DashboardProfile[] {
  return Object.values(profiles);
}

export function createDashboardManifest(profile: DashboardProfile) {
  return {
    id: `/pwa/${profile.id}`,
    name: `${profile.displayName} · 策略工作台`,
    short_name: profile.shortName,
    description: `${profile.displayName}的专属策略监控实验主页`,
    start_url: `/pwa/${profile.id}`,
    scope: `/pwa/${profile.id}`,
    display: "standalone",
    orientation: "portrait-primary",
    background_color: "#070b12",
    theme_color: "#070b12",
    icons: [
      {
        src: `/pwa/${profile.id}/icon-192.png`,
        sizes: "192x192",
        type: "image/png",
        purpose: "any maskable"
      },
      {
        src: `/pwa/${profile.id}/icon-512.png`,
        sizes: "512x512",
        type: "image/png",
        purpose: "any maskable"
      }
    ]
  } as const;
}
