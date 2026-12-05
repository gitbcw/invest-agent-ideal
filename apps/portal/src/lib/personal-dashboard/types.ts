export const DASHBOARD_SECTION_IDS = [
  "strategies",
  "pipeline",
  "focus",
  "performance",
  "logs",
  "signals"
] as const;

export type DashboardSectionId = (typeof DASHBOARD_SECTION_IDS)[number];
export type DashboardDensity = "compact" | "comfortable";

export interface DashboardPreferences {
  hiddenSections: DashboardSectionId[];
  density: DashboardDensity;
}

export interface StrategySummary {
  id: string;
  name: string;
  shortName: string;
  badge: string;
  tagline: string;
  rule: string;
  condition: string;
  signalCount: number;
  processed: number;
  status: "scanning" | "standby";
  color: string;
}

export interface CandidateSummary {
  id: string;
  name: string;
  strategyId: string;
  strategyLabel: string;
  score: number;
}

export interface FactorSummary {
  name: string;
  score: number;
  max: number;
  color: string;
}

export interface SignalSummary {
  id: string;
  time: string;
  name: string;
  strategyId: string;
  strategyLabel: string;
  score: number;
  basis: string[];
}

export interface DashboardProfile {
  id: string;
  displayName: string;
  shortName: string;
  avatarText: string;
  market: string;
  marketStatus: string;
  statusTime: string;
  activeStrategyId: string;
  activeStrategyLabel: string;
  snapshotDate: string;
  sourceLabel: string;
  workspaceLabel: string;
  summary: {
    matchedCount: number;
    candidateCount: number;
    signalCount: number;
    resonanceCount: number;
    removedCount: number;
    poolCount: number;
    standardPoolCount: number;
  };
  strategies: StrategySummary[];
  candidates: CandidateSummary[];
  focus: {
    name: string;
    strategyId: string;
    strategyLabel: string;
    theme: string;
    factors: FactorSummary[];
    totalScore: number;
    matchedRules: number;
  };
  performance: {
    startedAt: string;
    filteredCount: number;
    curveLabel: string;
  };
  logs: Array<{
    id: string;
    time: string;
    message: string;
  }>;
  signals: SignalSummary[];
  defaultSections: DashboardSectionId[];
}
