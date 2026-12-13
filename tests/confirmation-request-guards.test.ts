import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { ServiceToolContext } from "../src/mcp/service-tools/context.js";

const tempRoot = mkdtempSync(path.join(os.tmpdir(), "invest-agent-confirmation-guards-"));
process.env.NODE_ENV = "test";
process.env.DB_PATH = path.join(tempRoot, "test.db");
process.env.WORKSPACE_ROOT = path.join(tempRoot, "workspaces");
process.env.INVEST_AGENT_SANDBOX_SECRET_FILE = path.join(tempRoot, ".sandbox-secret");

after(() => rm(tempRoot, { recursive: true, force: true }));

type Draft = { ok: boolean; confirmationId: string; reused?: boolean; warning?: string; instruction?: string };
const pingAn = { name: "平安银行", code: "000001", reason: "看看" };

/** 每个场景一个独立的用户与库：登记草案、往会话里放用户消息、查待确认草案与拒绝台账。 */
async function setup(name: string) {
  const { eq } = await import("drizzle-orm");
  const { db, initDb, sqlite } = await import("../src/db/index.js");
  const { confirmationRejections, conversationMessages, conversationSessions, pendingSandboxConfirmations } = await import("../src/db/schema.js");
  const { callServiceTool } = await import("../src/mcp/service-tools-core.js");
  const { ensureWorkspace, resolveWorkspacePath } = await import("../src/lib/workspace.js");
  const suffix = `${name}-${process.pid}-${Date.now()}`;
  const userId = `confirm-guards-${suffix}`;
  const instanceId = `invest-agent-confirm-guards-${suffix}`;
  initDb();
  await ensureWorkspace({ userId, tenantId: userId, projectId: "invest-agent" });
  const workspacePath = resolveWorkspacePath(userId);

  const openConversation = async (conversationId: string) => {
    const now = new Date().toISOString();
    await db.insert(conversationSessions).values({
      conversationId, userId, projectId: "invest-agent", instanceId, assistantId: instanceId,
      channel: "web", title: "confirmation guards", createdAt: now, updatedAt: now,
    });
  };
  const say = async (conversationId: string, content: string, at: Date) => {
    await db.insert(conversationMessages).values({
      messageId: `msg-${conversationId}-${at.getTime()}-${content.length}`, conversationId, userId, projectId: "invest-agent",
      instanceId, assistantId: instanceId, channel: "web", role: "user", content, createdAt: at.toISOString(),
    });
  };
  const register = async (conversationId: string | undefined, payload: Record<string, unknown> = pingAn, operation = "watchlist.add") =>
    callServiceTool("confirmations.request", { operation, payload, summary: "probe" }, {
      userId, instanceId, projectId: "invest-agent", conversationId, workspacePath,
    } as ServiceToolContext) as Promise<Draft>;
  const execute = async (conversationId: string, confirmationId: string) =>
    callServiceTool("watchlist.add", { confirmedByUser: true, confirmationId }, { userId, instanceId, projectId: "invest-agent", conversationId, workspacePath } as ServiceToolContext) as Promise<{ ok: boolean; error?: string }>;
  const executeWith = async (conversationId: string, args: Record<string, unknown>) =>
    callServiceTool("watchlist.add", args, { userId, instanceId, projectId: "invest-agent", conversationId, workspacePath } as ServiceToolContext) as Promise<{ ok: boolean; error?: string }>;
  const pending = async () =>
    (await db.select().from(pendingSandboxConfirmations).where(eq(pendingSandboxConfirmations.userId, userId))).filter((row) => row.status === "pending");
  const ledger = async () => (await db.select().from(confirmationRejections)).filter((row) => row.userId === userId);
  const stampDraft = (confirmationId: string, column: "created_at" | "expires_at", value: string) =>
    sqlite.prepare(`UPDATE pending_sandbox_confirmations SET ${column} = ? WHERE id = ?`).run(value, confirmationId);

  return { openConversation, say, register, execute, executeWith, pending, ledger, stampDraft };
}

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);
// 确认消息放在“现在”之后两秒：登记时间取的是真实时钟，这样保证草案早于确认消息。
const justAfterNow = (seconds = 2) => new Date(Date.now() + seconds * 1000);

// 确认登记里三处关键判断由这里的用例固定，每一条都用变异验证过（把判断改反，这里会变红）：
// 登记入口（哪些操作可确认）、复用已有草案的四个条件、执行入口的已确认检查。
// 登记时逐个操作的可执行性检查（盯盘规则、技能、回测等）与参数裁剪还没有对应测试。
test("不可确认的操作、缺操作名、缺会话 ID：一律拒绝登记，不留下草案", async () => {
  const s = await setup("reject");
  await s.openConversation("guards-reject");
  for (const operation of ["portfolio.read", "not.a.tool", ""]) {
    await assert.rejects(
      () => s.register("guards-reject", {}, operation as string),
      /operation is not confirmable/,
      `operation=${JSON.stringify(operation)}`,
    );
  }
  await assert.rejects(() => s.register(undefined), /conversationId is required for confirmation/);
  assert.equal((await s.pending()).length, 0);
});

test("会话里还没有用户消息时照常登记，且不附带“晚于确认”的警告", async () => {
  const s = await setup("silent");
  await s.openConversation("guards-silent");
  const draft = await s.register("guards-silent");
  assert.equal(draft.ok, true);
  assert.ok(draft.confirmationId);
  assert.equal(draft.warning, undefined);
});

test("同会话、未过期、早于确认消息的草案：用户确认后重复登记会复用它", async () => {
  const s = await setup("reuse");
  await s.openConversation("guards-reuse");
  await s.say("guards-reuse", "帮我加一下平安银行", minutesAgo(2));
  const first = await s.register("guards-reuse");
  await s.say("guards-reuse", "确认", justAfterNow());
  const again = await s.register("guards-reuse");
  assert.equal(again.ok, true);
  assert.equal(again.reused, true);
  assert.equal(again.confirmationId, first.confirmationId);
  assert.match(again.instruction ?? "", /请立即调用 watchlist\.add/);
});

test("用户最新一条消息不是确认：不能拿它当作对已有草案的确认", async () => {
  const s = await setup("not-confirmation");
  await s.openConversation("guards-not-confirmation");
  await s.say("guards-not-confirmation", "帮我加一下平安银行", minutesAgo(2));
  const first = await s.register("guards-not-confirmation");
  await s.say("guards-not-confirmation", "再想想，先别动", justAfterNow());
  const again = await s.register("guards-not-confirmation");
  assert.equal(again.reused, undefined, "不是确认消息就不该复用");
  assert.notEqual(again.confirmationId, first.confirmationId, "照常登记成新草案");
});

test("已过期的草案不复用", async () => {
  const s = await setup("expired");
  await s.openConversation("guards-expired");
  await s.say("guards-expired", "帮我加一下平安银行", minutesAgo(2));
  const first = await s.register("guards-expired");
  s.stampDraft(first.confirmationId, "expires_at", "2000-01-01T00:00:00.000Z");
  await s.say("guards-expired", "确认", justAfterNow());
  const again = await s.register("guards-expired");
  assert.equal(again.reused, undefined);
  assert.notEqual(again.confirmationId, first.confirmationId);
});

test("别的会话里登记的草案不复用；回到原会话的确认才复用", async () => {
  const s = await setup("cross");
  await s.openConversation("guards-cross-a");
  await s.openConversation("guards-cross-b");
  await s.say("guards-cross-a", "帮我加一下平安银行", minutesAgo(2));
  const first = await s.register("guards-cross-a");
  await s.say("guards-cross-b", "确认", justAfterNow());
  const elsewhere = await s.register("guards-cross-b");
  assert.equal(elsewhere.reused, undefined, "另一个会话的确认不能执行这个会话的草案");
  assert.notEqual(elsewhere.confirmationId, first.confirmationId);

  await s.say("guards-cross-a", "确认", justAfterNow(4));
  const home = await s.register("guards-cross-a");
  assert.equal(home.reused, true);
  assert.equal(home.confirmationId, first.confirmationId);
});

test("登记时间不早于确认消息的草案不复用（必须严格早于）", async () => {
  const s = await setup("late");
  await s.openConversation("guards-late");
  const confirmation = minutesAgo(1);
  await s.say("guards-late", "确认", confirmation);
  const late = await s.register("guards-late");
  assert.match(late.warning ?? "", /注册晚于用户当前已发送的确认消息/, "晚于确认消息的草案要提示模型不能直接执行");
  // 把登记时间改成与确认消息同一毫秒：仍然不算“早于”。
  s.stampDraft(late.confirmationId, "created_at", confirmation.toISOString());
  const again = await s.register("guards-late");
  assert.equal(again.reused, undefined);
  assert.notEqual(again.confirmationId, late.confirmationId);
});

test("业务上不可执行的登记被拒绝，并记一条 business_invalid 的拒绝台账", async () => {
  const s = await setup("duplicate");
  await s.openConversation("guards-duplicate");
  await s.say("guards-duplicate", "帮我加一下平安银行", minutesAgo(2));
  const first = await s.register("guards-duplicate");
  await s.say("guards-duplicate", "确认", justAfterNow());
  const applied = await s.execute("guards-duplicate", first.confirmationId);
  assert.equal(applied.ok, true, applied.error);

  await assert.rejects(() => s.register("guards-duplicate"), /已在自选池中/);
  assert.deepEqual(
    (await s.ledger()).map((row) => ({ stage: row.stage, reasonCode: row.reasonCode, operation: row.operation })),
    [{ stage: "register", reasonCode: "business_invalid", operation: "watchlist.add" }],
  );
});

test("执行已确认的草案：必须显式带 confirmedByUser 与 confirmationId，且用户在草案之后发过明确的确认", async () => {
  const s = await setup("execute");
  const conversationId = "guards-execute";
  await s.openConversation(conversationId);
  await s.say(conversationId, "帮我加一下平安银行", minutesAgo(2));
  const draft = await s.register(conversationId);

  // 草案登记之后用户还没有说话：最新一条是请求本身。
  await assert.rejects(() => s.executeWith(conversationId, { confirmedByUser: true, confirmationId: draft.confirmationId }), /recent user confirmation predates the draft/);
  await assert.rejects(() => s.executeWith(conversationId, { confirmationId: draft.confirmationId }), /confirmedByUser=true is required/);
  await assert.rejects(() => s.executeWith(conversationId, { confirmedByUser: true }), /confirmationId is required/);
  await assert.rejects(() => s.executeWith(conversationId, { confirmedByUser: true, confirmationId: "no-such-confirmation" }), /pending confirmation is unavailable/);

  // 用户说了话，但不是确认。包含“确认”的否定、疑问和核对请求同样不能授权写入。
  const nonConfirmations = ["再想想，先别动", "不确认", "先别确认", "我还没确认", "确认吗？", "请你确认一下草案"];
  for (const [index, text] of nonConfirmations.entries()) {
    await s.say(conversationId, text, justAfterNow(index));
    await assert.rejects(
      () => s.executeWith(conversationId, { confirmedByUser: true, confirmationId: draft.confirmationId }),
      /recent user message is not an explicit confirmation/,
      JSON.stringify(text),
    );
    assert.equal((await s.pending()).length, 1, "被拒绝的执行不消耗草案");
  }

  // 最新一条用户消息是空白：不算确认，也不能拿来执行。
  await s.say(conversationId, "   ", justAfterNow(6));
  await assert.rejects(() => s.executeWith(conversationId, { confirmedByUser: true, confirmationId: draft.confirmationId }), /recent user confirmation is unavailable/);

  await s.say(conversationId, "确认", justAfterNow(7));
  const applied = await s.executeWith(conversationId, { confirmedByUser: true, confirmationId: draft.confirmationId });
  assert.equal(applied.ok, true, applied.error);
  assert.equal((await s.pending()).length, 0, "执行后草案不再是待确认");
});

test("否定、疑问和请求核对的文案不能复用已有草案", async () => {
  const s = await setup("ambiguous-reuse");
  for (const [index, text] of ["不确认", "不需要确认", "先别确认", "我还没确认", "确认吗？", "请你确认一下草案"].entries()) {
    const conversationId = `guards-ambiguous-reuse-${index}`;
    await s.openConversation(conversationId);
    await s.say(conversationId, "帮我加一下平安银行", minutesAgo(2));
    const first = await s.register(conversationId);
    await s.say(conversationId, text, justAfterNow());
    const again = await s.register(conversationId);
    assert.equal(again.reused, undefined, JSON.stringify(text));
    assert.notEqual(again.confirmationId, first.confirmationId, JSON.stringify(text));
  }
});

test("显式确认文案：接受明确授权，拒绝空白、无关、超长、否定、疑问和请求核对", async () => {
  const { isExplicitConfirmationText } = await import("../src/mcp/service-tools/confirmation.js");
  for (const text of ["确认", "确认保存", "确认写入", "确认执行", "我确认", "确认无误", "确认按这个组合更新", "同意", "好的", "可以", "没问题", "ok", "OK", "就这样", " 确 认 ", "确认，就这样执行", "确认" + "a".repeat(18)]) {
    assert.equal(isExplicitConfirmationText(text), true, JSON.stringify(text));
  }
  for (const text of ["", "   ", "再想想", "取消", "先不用", "帮我加一下平安银行", "确认" + "a".repeat(19), "确认一下这个方案的第三步和第四步的风险之后再执行好吗", "不确认", "不需要确认", "先别确认", "我还没确认", "我还没有确认", "尚未确认", "待确认", "暂不确认", "确认不了", "确认吗？", "确认吗", "是否确认", "能否确认", "可以确认么", "确认不确认", "请你确认一下草案", "帮我确认这份草案"]) {
    assert.equal(isExplicitConfirmationText(text), false, JSON.stringify(text));
  }
});
