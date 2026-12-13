import { sqlite } from "../db/index.js";
import type { OnboardingStateYaml, PortfolioHolding, PortfolioWatchItem, PortfolioYaml } from "../lib/workspace-store.js";
import { withResourceMutationLock } from "./resource-mutation-lock.js";

type Scope = { userId: string; projectId: string; instanceId: string };
type Projection = PortfolioYaml & { stockPlans?: unknown[] };
type WizardAsset = { name: string; code: string; notes: string; kind: "holding" | "watchlist" };

export class OnboardingWizardPortfolioError extends Error {}

export function parseOnboardingWizardPortfolio(text: string | undefined): WizardAsset[] {
  if (!text?.trim()) return [];
  const assets: WizardAsset[] = [];
  const seen = new Map<string, number>();
  const lines = text.split(/\n+/);
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    const code = line.match(/\b\d{6}\b/)?.[0];
    if (!code) throw new OnboardingWizardPortfolioError(`持仓文本第 ${index + 1} 行缺少 6 位证券代码`);
    const firstLine = seen.get(code);
    if (firstLine !== undefined) throw new OnboardingWizardPortfolioError(`持仓文本第 ${index + 1} 行与第 ${firstLine} 行使用了相同代码 ${code}，请合并后再提交`);
    const withoutCode = line.replace(code, " ").trim();
    const name = (withoutCode.split(/成本|观察|[,，\t]/)[0] ?? "").trim().replace(/\s+/g, " ");
    if (!name) throw new OnboardingWizardPortfolioError(`持仓文本第 ${index + 1} 行缺少证券名称`);
    const notes = withoutCode.slice(name.length).trim();
    seen.set(code, index + 1);
    assets.push({ name, code, notes, kind: /观察/.test(withoutCode) ? "watchlist" : "holding" });
  }
  return assets;
}

export async function saveOnboardingWizardPortfolio(scope: Scope, assets: WizardAsset[]) {
  return withResourceMutationLock(scope, ["onboarding-state", "portfolio"], async () => {
    const now = new Date().toISOString();
    return sqlite.transaction(() => {
      const portfolioRow = sqlite.prepare(
        "SELECT portfolio_json AS value FROM mastra_portfolio_states WHERE user_id=? AND project_id=? AND instance_id=? LIMIT 1",
      ).get(scope.userId, scope.projectId, scope.instanceId) as { value?: string } | undefined;
      const preferenceRow = sqlite.prepare(
        "SELECT preferences_json AS value FROM mastra_runtime_preferences WHERE user_id=? AND project_id=? AND instance_id=? LIMIT 1",
      ).get(scope.userId, scope.projectId, scope.instanceId) as { value?: string } | undefined;
      const projection = parseRecord(portfolioRow?.value, "portfolio") as Projection;
      const preferences = parseRecord(preferenceRow?.value, "runtime preferences");
      const holdings = [...(projection.holdings ?? [])];
      let watchlist = [...(projection.watchlist ?? [])];

      for (const asset of assets) {
        if (asset.kind === "holding") {
          watchlist = watchlist.filter((row) => row.code !== asset.code);
          const index = holdings.findIndex((row) => row.code === asset.code);
          const existing = index >= 0 ? holdings[index] : undefined;
          const next: PortfolioHolding = {
            ...(existing ?? {}),
            name: asset.name,
            code: asset.code,
            account: existing?.account ?? null,
            currency: existing?.currency ?? "CNY",
            cost: existing?.cost ?? null,
            shares: existing?.shares ?? null,
            market_value: existing?.market_value ?? null,
            weight: existing?.weight ?? null,
            status: "open",
            sell_date: null,
            sell_price: null,
            notes: asset.notes || existing?.notes || "",
          };
          if (index >= 0) holdings[index] = next;
          else holdings.push(next);
        } else {
          const holdingIndex = holdings.findIndex((row) => row.code === asset.code);
          if (holdingIndex >= 0) holdings.splice(holdingIndex, 1);
          const index = watchlist.findIndex((row) => row.code === asset.code);
          const existing = index >= 0 ? watchlist[index] : undefined;
          const next: PortfolioWatchItem = {
            ...(existing ?? {}),
            name: asset.name,
            code: asset.code,
            trigger: existing?.trigger ?? "",
            source: existing?.source ?? "manual",
            added_at: existing?.added_at ?? now,
            notes: asset.notes || existing?.notes || "",
          };
          if (index >= 0) watchlist[index] = next;
          else watchlist.push(next);
        }
      }

      const nextProjection: Projection = {
        ...projection,
        holdings,
        watchlist,
        accounts: Array.isArray(projection.accounts) ? projection.accounts : [],
        last_confirmed_at: now,
        last_confirmed_by: "user",
      };
      const currentState = asRecord(preferences.onboardingState) as OnboardingStateYaml;
      const steps = { ...(currentState.steps ?? {}) };
      const covered = ["welcome", "portfolio", "style", "review_schedule", "market_watch_schedule", "notification"] as const;
      for (const key of covered) {
        steps[key] = { done: true, completed_at: steps[key]?.completed_at ?? now };
      }
      const onboardingState: OnboardingStateYaml = {
        ...currentState,
        version: currentState.version ?? 1,
        status: "completed",
        current_step: "completed",
        steps,
        completed_at: currentState.completed_at ?? now,
        updated_at: now,
        notes: currentState.notes ?? "",
      };

      upsertPortfolio(scope, nextProjection, Boolean(portfolioRow), now);
      upsertPreferences(scope, { ...preferences, onboardingState }, Boolean(preferenceRow), now);
      return {
        holdings: assets.filter((asset) => asset.kind === "holding").length,
        watchlist: assets.filter((asset) => asset.kind === "watchlist").length,
        onboardingState,
      };
    })();
  });
}

function parseRecord(raw: string | undefined, label: string): Record<string, unknown> {
  if (!raw) return {};
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    throw new Error(`MASTRA_PROJECTION_INVALID: ${label}: ${(error as Error).message}`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`MASTRA_PROJECTION_INVALID: ${label} is not an object`);
  return value as Record<string, unknown>;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function upsertPortfolio(scope: Scope, projection: Projection, exists: boolean, now: string) {
  const value = JSON.stringify(projection);
  if (exists) {
    sqlite.prepare(
      "UPDATE mastra_portfolio_states SET portfolio_json=?, source_path=COALESCE(source_path,'service-owned://onboarding'), source_checksum=COALESCE(source_checksum,?), source_revision=?, migration_batch_id=?, updated_at=? WHERE user_id=? AND project_id=? AND instance_id=?",
    ).run(value, `service:${now}`, now, "service-owned", now, scope.userId, scope.projectId, scope.instanceId);
    return;
  }
  sqlite.prepare(
    "INSERT INTO mastra_portfolio_states (user_id,project_id,instance_id,portfolio_json,source_path,source_checksum,source_revision,migration_batch_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
  ).run(scope.userId, scope.projectId, scope.instanceId, value, "service-owned://onboarding", `service:${now}`, now, "service-owned", now, now);
}

function upsertPreferences(scope: Scope, preferences: Record<string, unknown>, exists: boolean, now: string) {
  const value = JSON.stringify(preferences);
  if (exists) {
    sqlite.prepare(
      "UPDATE mastra_runtime_preferences SET preferences_json=?, source_revision=?, migration_batch_id=?, updated_at=? WHERE user_id=? AND project_id=? AND instance_id=?",
    ).run(value, now, "service-owned", now, scope.userId, scope.projectId, scope.instanceId);
    return;
  }
  sqlite.prepare(
    "INSERT INTO mastra_runtime_preferences (user_id,project_id,instance_id,preferences_json,source_checksums_json,source_revision,migration_batch_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(scope.userId, scope.projectId, scope.instanceId, value, "{}", now, "service-owned", now, now);
}
