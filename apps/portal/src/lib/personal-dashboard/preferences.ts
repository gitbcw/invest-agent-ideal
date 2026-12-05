import {
  DASHBOARD_SECTION_IDS,
  type DashboardDensity,
  type DashboardPreferences,
  type DashboardProfile,
  type DashboardSectionId
} from "./types";

export const DEFAULT_DASHBOARD_PREFERENCES: DashboardPreferences = {
  hiddenSections: [],
  density: "compact"
};

export function dashboardPreferenceStorageKey(profileId: string): string {
  return `portal:pwa:${profileId}:preferences:v1`;
}

export function normalizeDashboardPreferences(value: unknown): DashboardPreferences {
  if (!value || typeof value !== "object") return { ...DEFAULT_DASHBOARD_PREFERENCES };
  const candidate = value as { hiddenSections?: unknown; density?: unknown };
  const hiddenSections = Array.isArray(candidate.hiddenSections)
    ? Array.from(new Set(candidate.hiddenSections.filter((id): id is DashboardSectionId =>
        typeof id === "string" && DASHBOARD_SECTION_IDS.includes(id as DashboardSectionId)
      )))
    : [];
  const density: DashboardDensity = candidate.density === "comfortable" ? "comfortable" : "compact";
  return { hiddenSections, density };
}

export function parseDashboardPreferences(raw: string | null): DashboardPreferences {
  if (!raw) return { ...DEFAULT_DASHBOARD_PREFERENCES };
  try {
    return normalizeDashboardPreferences(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_DASHBOARD_PREFERENCES };
  }
}

export function isDashboardSectionVisible(
  profile: DashboardProfile,
  preferences: DashboardPreferences,
  sectionId: DashboardSectionId
): boolean {
  return profile.defaultSections.includes(sectionId) && !preferences.hiddenSections.includes(sectionId);
}
