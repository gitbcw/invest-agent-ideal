import { planBackend, portfolioBackend, watchlistBackend } from "../../lib/data-backend.js";
import { getMastraPortfolioRevision, readMastraPortfolioProjection, replaceMastraPortfolioProjection } from "../../lib/mastra-portfolio-backend.js";
import { type PortfolioHolding, type PortfolioWatchItem, type PortfolioYaml } from "../../lib/workspace-store.js";
import type { ServiceToolContext } from "./context.js";
import { normalizeWatchlistBatchItems, audit, stringInput } from "./common.js";
import { planPortfolioChanges } from "./portfolio-changes.js";
import type { WorkspaceArtifactPublication } from "./artifact-publication.js";
import { artifactPublicationFields } from "./artifact-publication.js";
import { prepareBoundConfirmation } from "./confirmation.js";

async function addWatchlist(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const confirmation = await prepareBoundConfirmation(input, context, "watchlist.add");
  const payload = confirmation.payload;
  const name = stringInput(payload.name ?? payload.stockName);
  const code = stringInput(payload.code ?? payload.stockCode);
  if (!code) throw new Error("缺少 6 位股票代码；请先通过外部数据 MCP 或用户确认完成代码解析");
  if (!/^\d{6}$/.test(code)) throw new Error("stockCode 必须是 6 位数字代码（如 600519），不带 sh/sz 前缀");
  const stockCode = code;
  const existing = await watchlistBackend.find(context.userId, context.instanceId, stockCode);
  if (existing) {
    await confirmation.consume();
    return { ok: false, error: `${existing.name}(${stockCode}) 已在自选池中`, userId: context.userId };
  }
  const stockName = name || stockCode;
  const expectedRevision = getMastraPortfolioRevision(context.userId, context.instanceId);
  await watchlistBackend.add(context.userId, context.instanceId, {
    code: stockCode,
    name: stockName,
    reason: normalizeWatchlistReason(stringInput(payload.reason) || "AI 助手根据对话加入"),
    source: "ai_conversation",
    expectedRevision,
  });
  await confirmation.consume();
  await audit(context, {
    operation: "watchlist.add",
    resourceType: "watchlist",
    resourceId: stockCode,
    requestBody: input,
    resultSummary: `added ${stockName}(${stockCode})`,
  });
  const publication: WorkspaceArtifactPublication = { artifacts: [], failures: [] };
  return {
    ok: true,
    userId: context.userId,
    instanceId: context.instanceId,
    message: `已添加 ${stockName}(${stockCode}) 到自选池`,
    stockCode,
    stockName,
    ...artifactPublicationFields(publication),
  };
}

/** 2026-10-09 fresh 微信录入回归：10 只截图录入迫使模型串行登记/执行 19 次单只
 * watchlist.add，两轮撞上交互 maxSteps=20 后以 MASTRA_EMPTY_RESPONSE 死掉（用户
 * 「确认了几次没反应」）。批量操作把 N 只收敛为 1 次登记 + 1 次执行；已在自选池
 * 的条目跳过并在结果里明示，不再让重复条目把整批打回。 */
async function addWatchlistMany(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const confirmation = await prepareBoundConfirmation(input, context, "watchlist.add_many");
  const payload = confirmation.payload;
  const items = normalizeWatchlistBatchItems(payload.items);
  const added: Array<{ code: string; name: string }> = [];
  const skipped: Array<{ code: string; name: string; reason: string }> = [];
  for (const item of items) {
    const existing = await watchlistBackend.find(context.userId, context.instanceId, item.code);
    if (existing) {
      skipped.push({ code: item.code, name: existing.name, reason: "已在自选池" });
      continue;
    }
    // 每只写入前重读版本：watchlist 每次写入都会推进 revision，批量内沿用首读值
    // 会被乐观锁误拒（与单只 add 的时序语义一致）。
    const expectedRevision = getMastraPortfolioRevision(context.userId, context.instanceId);
    await watchlistBackend.add(context.userId, context.instanceId, {
      code: item.code,
      name: item.name,
      reason: normalizeWatchlistReason(item.reason),
      source: "ai_conversation",
      expectedRevision,
    });
    added.push({ code: item.code, name: item.name });
  }
  await confirmation.consume();
  await audit(context, {
    operation: "watchlist.add_many",
    resourceType: "watchlist",
    resourceId: context.instanceId,
    requestBody: input,
    resultSummary: `added=${added.length}; skipped=${skipped.length}`,
  });
  const publication: WorkspaceArtifactPublication = { artifacts: [], failures: [] };
  return {
    ok: true,
    userId: context.userId,
    instanceId: context.instanceId,
    addedCount: added.length,
    skippedCount: skipped.length,
    added,
    skipped,
    message: added.length > 0
      ? `已添加 ${added.length} 只到自选池${skipped.length > 0 ? `；${skipped.length} 只已在自选池，跳过：${skipped.map((item) => `${item.name}(${item.code})`).join("、")}` : ""}`
      : "没有新增：所有条目都已在自选池中",
    ...artifactPublicationFields(publication),
  };
}

async function setPlan(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const confirmation = await prepareBoundConfirmation(input, context, "plans.set");
  const payload = confirmation.payload;
  const stockCode = stringInput(payload.stockCode ?? payload.code);
  if (!stockCode) throw new Error("缺少股票代码");
  if (!/^\d{6}$/.test(stockCode)) throw new Error("stockCode 必须是 6 位数字代码（如 600519），不带 sh/sz 前缀");
  const stockName = stringInput(payload.stockName ?? payload.name) || stockCode;
  const existing = await planBackend.find(context.userId, context.instanceId, stockCode);
  const expectedRevision = getMastraPortfolioRevision(context.userId, context.instanceId);
  await planBackend.upsert(context.userId, context.instanceId, {
    code: stockCode,
    name: stockName,
    support: numberOrExisting(payload.support, existing?.support),
    resistance: numberOrExisting(payload.resistance, existing?.resistance),
    targetPrice: numberOrExisting(payload.targetPrice, existing?.targetPrice),
    stopLoss: numberOrExisting(payload.stopLoss, existing?.stopLoss),
    notes: payload.notes !== undefined ? stringInput(payload.notes) ?? null : existing?.notes ?? null,
    watchConditions: Array.isArray(payload.watchConditions) ? payload.watchConditions : existing?.watchConditions,
    linkedAlertRuleIds: Array.isArray(payload.linkedAlertRuleIds) ? payload.linkedAlertRuleIds.map(String) : existing?.linkedAlertRuleIds,
    planType: stringInput(payload.planType) || existing?.planType || "manual",
    strategyKey: payload.strategyKey !== undefined ? stringInput(payload.strategyKey) : existing?.strategyKey ?? null,
    expectedRevision,
  });
  await confirmation.consume();
  await audit(context, {
    operation: "plans.set",
    resourceType: "stock_plan",
    resourceId: stockCode,
    requestBody: input,
    resultSummary: `${existing ? "updated" : "created"} ${stockName}(${stockCode})`,
  });
  const publication: WorkspaceArtifactPublication = { artifacts: [], failures: [] };
  return {
    ok: true,
    userId: context.userId,
    instanceId: context.instanceId,
    message: `${stockName}(${stockCode}) 预案已${existing ? "更新" : "创建"}`,
    ...artifactPublicationFields(publication),
  };
}

async function applyPortfolioChanges(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const confirmation = await prepareBoundConfirmation(input, context, "portfolio.apply_changes");
  const existing = readMastraPortfolioProjection(context.userId, context.instanceId);
  const confirmationId = stringInput(input?.confirmationId)!;
  if (existing?.last_confirmation_id === confirmationId) {
    await confirmation.consume();
    return portfolioChangeResult(context, existing, getMastraPortfolioRevision(context.userId, context.instanceId), [], [], [], []);
  }

  const plan = await planPortfolioChanges(confirmation.payload, context);
  const now = new Date().toISOString();
  const saved: PortfolioYaml = {
    ...plan.next,
    last_confirmed_at: now,
    last_confirmed_by: "user",
    last_confirmation_id: confirmationId,
  };
  // E8: mastra projection is the only portfolio write path; the workspace
  // change-log append retired with the backend (audit entry below is the record).
  // 返回的修订号取落库的那一个：它与 last_confirmed_at 是两次取时，跨毫秒时会差 1 毫秒，
  // 调用方下次拿它做乐观并发校验就会被误判为“持仓已被修改”。
  const storedRevision = replaceMastraPortfolioProjection(context.userId, context.instanceId, saved, plan.expectedLastConfirmedAt);
  await confirmation.consume();
  await audit(context, {
    operation: "portfolio.apply_changes",
    resourceType: "portfolio",
    resourceId: context.instanceId,
    requestBody: input,
    resultSummary: `removedHoldings=${plan.removedHoldings.length}; upsertedHoldings=${plan.upsertedHoldings.length}; removedWatchlist=${plan.removedWatchlist.length}; totalPercent=${plan.allocation.totalPercent ?? "unknown"}`,
  });
  return portfolioChangeResult(
    context,
    saved,
    storedRevision,
    plan.removedHoldings,
    plan.upsertedHoldings,
    plan.removedWatchlist,
    plan.keptWatchlistCodes,
  );
}

function portfolioChangeResult(
  context: ServiceToolContext,
  portfolio: PortfolioYaml,
  revision: string | null,
  removedHoldings: PortfolioHolding[],
  upsertedHoldings: PortfolioHolding[],
  removedWatchlist: PortfolioWatchItem[],
  keptWatchlistCodes: string[],
) {
  const writtenHoldings = upsertedHoldings.map((holding) => ({
    code: holding.code,
    name: holding.name,
    shares: holding.shares ?? null,
    cost: holding.cost ?? null,
    weight: holding.weight ?? null,
  }));
  // 2026-10-09 fresh 回归：模型执行后凭记忆汇报「数量成本已记账」，实际写入为
  // 空。回读明细 + 显式指令把汇报锚定在真实写入值上（null 即未录入）。
  const missingQuantity = writtenHoldings.filter((holding) => holding.shares === null && holding.weight === null && holding.cost === null);
  return {
    ok: true,
    userId: context.userId,
    instanceId: context.instanceId,
    revision,
    holdings: portfolio.holdings ?? [],
    watchlist: portfolio.watchlist ?? [],
    cash: portfolio.cash ?? null,
    applied: {
      removedHoldingCodes: removedHoldings.map((item) => item.code),
      upsertedHoldingCodes: upsertedHoldings.map((item) => item.code),
      upsertedHoldings: writtenHoldings,
      removedWatchlistCodes: removedWatchlist.map((item) => item.code),
      keptWatchlistCodes,
    },
    reportInstruction: missingQuantity.length > 0
      ? `向用户汇报时必须以下方回读值为准：${missingQuantity.map((holding) => `${holding.name}(${holding.code})`).join("、")} 的 shares/cost/weight 均为 null（未录入）。不要声称数量或成本价已记录；应告知用户这些值仍为空，并请用户提供后再补录。`
      : "向用户汇报写入结果时，必须以 applied.upsertedHoldings 回读的 shares/cost/weight 实际值为准，null 表示未录入。",
  };
}

function numberOrExisting(value: unknown, existing: number | null | undefined) {
  return typeof value === "number" && Number.isFinite(value) ? value : existing ?? null;
}

function normalizeWatchlistReason(reason: string) {
  return reason.replace(/观察池/g, "自选池").trim();
}

export async function dispatchHoldings(name: string, input: Record<string, unknown> | undefined, context: ServiceToolContext): Promise<unknown> {
  switch (name) {
    case "portfolio.read": {
      const rows = await portfolioBackend.listActive(context.userId, context.instanceId);
      const portfolio = readMastraPortfolioProjection(context.userId, context.instanceId);
      const revision = getMastraPortfolioRevision(context.userId, context.instanceId);
      await audit(context, {
        operation: "portfolio.read",
        resourceType: "portfolio",
        resourceId: context.instanceId,
        resultSummary: `holdings=${rows.length}; revision=${revision ?? "null"}`,
      });
      return {
        ok: true,
        userId: context.userId,
        instanceId: context.instanceId,
        count: rows.length,
        revision,
        cash: portfolio?.cash ?? null,
        items: rows.map((row) => {
          const holding = portfolio?.holdings?.find((item) => item.code === row.code);
          return {
            id: row.rowId ?? null,
            stockCode: row.code,
            stockName: row.name,
            buyDate: row.buyDate,
            costPrice: holding?.cost ?? row.costPrice ?? null,
            shares: holding?.shares ?? null,
            weight: holding?.weight ?? null,
            notes: holding?.notes ?? null,
            sellPrice: row.sellPrice ?? null,
            sellDate: row.sellDate ?? null,
            status: row.status,
          };
        }),
      };
    }
    case "watchlist.read": {
      const rows = await watchlistBackend.list(context.userId, context.instanceId);
      await audit(context, {
        operation: "watchlist.read",
        resourceType: "watchlist",
        resourceId: context.instanceId,
        resultSummary: `watchlist=${rows.length}`,
      });
      return {
        ok: true,
        userId: context.userId,
        instanceId: context.instanceId,
        count: rows.length,
        items: rows.map((row) => ({
          id: row.rowId ?? null,
          stockCode: row.code,
          stockName: row.name,
          addedAt: row.addedAt ?? null,
          reason: row.reason ?? null,
          source: row.source ?? "manual",
        })),
      };
    }
    case "plans.read": {
      const rows = await planBackend.list(context.userId, context.instanceId);
      await audit(context, {
        operation: "plans.read",
        resourceType: "stock_plans",
        resourceId: context.instanceId,
        resultSummary: `plans=${rows.length}`,
      });
      return {
        ok: true,
        userId: context.userId,
        instanceId: context.instanceId,
        count: rows.length,
        items: rows.map((row) => ({
          id: row.rowId ?? null,
          stockCode: row.code,
          stockName: row.name,
          support: row.support ?? null,
          resistance: row.resistance ?? null,
          targetPrice: row.targetPrice ?? null,
          stopLoss: row.stopLoss ?? null,
          notes: row.notes ?? null,
          planType: row.planType ?? "manual",
          strategyKey: row.strategyKey ?? null,
          updatedAt: row.updatedAt,
        })),
      };
    }
    case "portfolio.apply_changes":
      return applyPortfolioChanges(input, context);
    case "watchlist.add":
      return addWatchlist(input, context);
    case "watchlist.add_many":
      return addWatchlistMany(input, context);
    case "plans.set":
      return setPlan(input, context);
    default:
      throw new Error(`Unknown service tool: ${name}`);
  }
}
