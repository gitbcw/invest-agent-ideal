import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "../db/index.js";
import { conversationMessages, onboardingDrafts, pendingSandboxConfirmations } from "../db/schema.js";
import { isOnboardingStep, validateOnboardingPortfolioPayload, validateOnboardingStepPayload } from "./onboarding.js";
import { type OnboardingStepKey } from "../lib/workspace-store.js";
import { createSandboxConfirmation } from "../lib/sandbox-confirmation.js";
import type { SandboxContext } from "../lib/sandbox-context.js";

export type DraftStepKey = Exclude<OnboardingStepKey, "welcome">;
export type DraftStatus = "collecting" | "ready_to_commit" | "queued" | "applying" | "completed" | "failed_retryable" | "cancelled";
export type DraftStepStatus = "drafted" | "awaiting_confirmation" | "accepted" | "superseded" | "skipped";

const DRAFT_STEPS: DraftStepKey[] = ["portfolio", "style", "review_schedule", "market_watch_schedule", "notification", "watch_rules"];
const REQUIRED_STEPS: DraftStepKey[] = DRAFT_STEPS;

export interface OnboardingDraftScope {
  userId: string;
  instanceId: string;
  projectId: string;
  conversationId: string;
}

interface DraftStep {
  revision: number;
  status: DraftStepStatus;
  payload: Record<string, unknown>;
  confirmationId?: string;
  confirmedAt?: string;
  confirmedMessageId?: string;
  supersededRevisions?: Array<{ revision: number; status: DraftStepStatus; confirmationId?: string }>;
}

interface DraftSteps {
  [step: string]: DraftStep | undefined;
}

function parseSteps(value: string): DraftSteps {
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as DraftSteps : {};
  } catch {
    return {};
  }
}

function isDraftStep(value: unknown): value is DraftStepKey {
  return typeof value === "string" && DRAFT_STEPS.includes(value as DraftStepKey);
}

function nowIso() {
  return new Date().toISOString();
}

function draftView(row: typeof onboardingDrafts.$inferSelect) {
  const steps = parseSteps(row.stepsJson);
  return {
    id: row.id,
    userId: row.userId,
    instanceId: row.instanceId,
    conversationId: row.conversationId,
    revision: row.revision,
    status: row.status as DraftStatus,
    steps,
    commitKey: row.commitKey,
    lastError: row.lastError,
    queuedAt: row.queuedAt,
    handoffMessageId: row.handoffMessageId,
    startedAt: row.startedAt,
    completedAt: row.completedAt,
    updatedAt: row.updatedAt,
    nextStep: nextStep(steps),
  };
}

function nextStep(steps: DraftSteps): DraftStepKey | "ready_to_commit" {
  return REQUIRED_STEPS.find((step) => !isStepAccepted(steps[step])) ?? "ready_to_commit";
}

function isStepAccepted(step: DraftStep | undefined) {
  return step?.status === "accepted" || step?.status === "skipped";
}

async function activeDraft(scope: Pick<OnboardingDraftScope, "userId" | "instanceId">) {
  const rows = await db.select().from(onboardingDrafts).where(and(
    eq(onboardingDrafts.userId, scope.userId),
    eq(onboardingDrafts.instanceId, scope.instanceId),
    inArray(onboardingDrafts.status, ["collecting", "ready_to_commit", "queued", "applying", "failed_retryable"]),
  )).orderBy(desc(onboardingDrafts.updatedAt)).limit(1);
  return rows[0] ?? null;
}

export async function getOnboardingDraft(scope: Pick<OnboardingDraftScope, "userId" | "instanceId">) {
  const row = await activeDraft(scope);
  return row ? draftView(row) : null;
}

/**
 * Cancel an accidental, not-yet-committed draft while retaining its row for audit.
 * This is intentionally limited to drafts that cannot have changed workspace state.
 */
export async function cancelOnboardingDraft(scope: Pick<OnboardingDraftScope, "userId" | "instanceId">, draftId: string, reason: string) {
  const row = await scopedDraft(scope, draftId);
  if (!["collecting", "ready_to_commit", "failed_retryable"].includes(row.status)) {
    throw new Error("当前草稿已提交或正在提交，不能取消");
  }
  const now = nowIso();
  const steps = parseSteps(row.stepsJson);
  const confirmationIds = Object.values(steps).map((step) => step?.confirmationId).filter((id): id is string => Boolean(id));
  if (confirmationIds.length > 0) {
    await db.update(pendingSandboxConfirmations).set({ status: "superseded", updatedAt: now }).where(inArray(pendingSandboxConfirmations.id, confirmationIds));
  }
  await db.update(onboardingDrafts).set({
    status: "cancelled",
    lastError: reason.slice(0, 1200),
    updatedAt: now,
  }).where(and(eq(onboardingDrafts.id, row.id), inArray(onboardingDrafts.status, ["collecting", "ready_to_commit", "failed_retryable"])))
  const updated = (await db.select().from(onboardingDrafts).where(eq(onboardingDrafts.id, row.id)).limit(1))[0]!;
  return draftView(updated);
}

export async function upsertOnboardingDraftStep(scope: OnboardingDraftScope, input: { draftId?: string; step: DraftStepKey; payload: Record<string, unknown> }) {
  if (!isDraftStep(input.step)) throw new Error("invalid onboarding draft step");
  const now = nowIso();
  let row = input.draftId
    ? (await db.select().from(onboardingDrafts).where(and(eq(onboardingDrafts.id, input.draftId), eq(onboardingDrafts.userId, scope.userId), eq(onboardingDrafts.instanceId, scope.instanceId))).limit(1))[0] ?? null
    : await activeDraft(scope);
  if (row && ["queued", "applying"].includes(row.status)) throw new Error("初始配置正在统一提交，当前草稿不能修改");
  if (!row || ["completed", "cancelled"].includes(row.status)) {
    const id = randomUUID();
    await db.insert(onboardingDrafts).values({
      id,
      userId: scope.userId,
      projectId: scope.projectId,
      instanceId: scope.instanceId,
      conversationId: scope.conversationId,
      revision: 0,
      status: "collecting",
      stepsJson: "{}",
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    });
    row = (await db.select().from(onboardingDrafts).where(eq(onboardingDrafts.id, id)).limit(1))[0]!;
  }
  const steps = parseSteps(row.stepsJson);
  const previous = steps[input.step];
  const payload = mergeDraftPayload(input.step, previous?.payload ?? {}, input.payload);
  validateDraftPayload(input.step, payload);
  if (previous?.confirmationId) {
    await db.update(pendingSandboxConfirmations).set({ status: "superseded", updatedAt: now }).where(eq(pendingSandboxConfirmations.id, previous.confirmationId));
  }
  const nextRevision = row.revision + 1;
  steps[input.step] = {
    revision: nextRevision,
    status: "drafted",
    payload,
    supersededRevisions: previous
      ? [...(previous.supersededRevisions ?? []), { revision: previous.revision, status: previous.status, confirmationId: previous.confirmationId }]
      : [],
  };
  await db.update(onboardingDrafts).set({
    conversationId: scope.conversationId,
    revision: nextRevision,
    status: "collecting",
    stepsJson: JSON.stringify(steps),
    commitSnapshotJson: null,
    commitKey: null,
    lastError: null,
    queuedAt: null,
    startedAt: null,
    updatedAt: now,
  }).where(eq(onboardingDrafts.id, row.id));
  const updated = (await db.select().from(onboardingDrafts).where(eq(onboardingDrafts.id, row.id)).limit(1))[0]!;
  return draftView(updated);
}

export async function requestOnboardingDraftConfirmation(scope: OnboardingDraftScope, input: { draftId: string; step: DraftStepKey; revision: number; sandbox: SandboxContext }) {
  const row = await scopedDraft(scope, input.draftId);
  const steps = parseSteps(row.stepsJson);
  const step = steps[input.step];
  if (!step || step.revision !== input.revision || step.status !== "drafted") throw new Error("当前草稿版本不可确认");
  const pending = await createSandboxConfirmation(input.sandbox, {
    operation: "onboarding.draft.accept_step",
    resourceType: "onboarding_draft_step",
    resourceId: `${row.id}:${input.step}:${input.revision}`,
    requestBody: { draftId: row.id, step: input.step, revision: input.revision, payload: step.payload },
  });
  steps[input.step] = { ...step, status: "awaiting_confirmation", confirmationId: pending.id };
  await db.update(onboardingDrafts).set({ stepsJson: JSON.stringify(steps), updatedAt: nowIso() }).where(eq(onboardingDrafts.id, row.id));
  return { draftId: row.id, step: input.step, revision: input.revision, confirmationId: pending.id, expiresAt: pending.expiresAt };
}

async function scopedDraft(scope: Pick<OnboardingDraftScope, "userId" | "instanceId">, id: string) {
  const [row] = await db.select().from(onboardingDrafts).where(and(
    eq(onboardingDrafts.id, id),
    eq(onboardingDrafts.userId, scope.userId),
    eq(onboardingDrafts.instanceId, scope.instanceId),
  )).limit(1);
  if (!row) throw new Error("onboarding draft not found in current scope");
  return row;
}

function validateDraftPayload(step: DraftStepKey, payload: Record<string, unknown>) {
  if (step === "portfolio") return validateOnboardingPortfolioPayload(payload);
  if (step === "watch_rules") {
    if (payload.skip === true || Array.isArray(payload.rules)) return;
    throw new Error("规则步骤需要明确跳过或提供规则草稿");
  }
  if (!isOnboardingStep(step)) throw new Error("invalid onboarding step");
  validateOnboardingStepPayload(step, payload);
}

function mergeDraftPayload(step: DraftStepKey, previous: Record<string, unknown>, next: Record<string, unknown>) {
  if (step !== "portfolio") return { ...previous, ...next };
  const mergeAssets = (oldValue: unknown, nextValue: unknown) => {
    if (!Array.isArray(nextValue)) return oldValue;
    const oldItems = Array.isArray(oldValue) ? oldValue.filter(isRecord) : [];
    return nextValue.filter(isRecord).map((item) => {
      const old = oldItems.find((candidate) => candidate.code === item.code || candidate.name === item.name) ?? {};
      return { ...old, ...item };
    });
  };
  return {
    ...previous,
    ...next,
    ...(next.holdings === undefined ? {} : { holdings: mergeAssets(previous.holdings, next.holdings) }),
    ...(next.watchlist === undefined ? {} : { watchlist: mergeAssets(previous.watchlist, next.watchlist) }),
    ...(isRecord(previous.cash) || isRecord(next.cash) ? { cash: { ...(isRecord(previous.cash) ? previous.cash : {}), ...(isRecord(next.cash) ? next.cash : {}) } } : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
