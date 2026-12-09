import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

// 微信号换绑到专属项目时的归档：旧会话改名留在原账号，这个微信号以项目属主的身份重新开始。
// 这条分支此前没有测试覆盖，写成“把数据库连接对象当函数调用”，一执行到就抛错。
const root = mkdtempSync(path.join(os.tmpdir(), "invest-agent-rebind-"));
process.env.NODE_ENV = "test";
process.env.DB_PATH = path.join(root, "rebind.db");
process.env.WORKSPACE_ROOT = path.join(root, "workspaces");
process.env.RUNTIME_DATA_ROOT = path.join(root, "runtime");
process.env.MASTRA_PROJECTS_ROOT = path.join(root, "projects");
process.env.INVEST_AGENT_SANDBOX_SECRET_FILE = path.join(root, ".sandbox-secret");
mkdirSync(process.env.WORKSPACE_ROOT, { recursive: true });

let closeDatabase: (() => void) | undefined;
after(() => {
  closeDatabase?.();
  rmSync(root, { recursive: true, force: true });
});

test("微信号换绑到他人的专属项目：旧会话归档在原账号名下，身份换到项目属主", async () => {
  const { initDb, sqlite } = await import("../src/db/index.js");
  initDb();
  closeDatabase = () => sqlite.close();
  const { ensureDefaultAiInstanceForUser, resolveOrCreateChannelUser } = await import("../src/lib/user-identity.js");

  const stamp = `${process.pid}-${Date.now()}`;
  const externalUserId = `wx-rebind-${stamp}`;
  const previousUserId = `rebind-previous-${stamp}`;
  const ownerUserId = `rebind-owner-${stamp}`;
  const previous = await ensureDefaultAiInstanceForUser(previousUserId, "mastra", "原账号");
  const owner = await ensureDefaultAiInstanceForUser(ownerUserId, "mastra", "专属项目");
  const now = new Date().toISOString();

  // 换绑之前：这个微信号属于原账号，名下有一个带消息的会话。
  sqlite.prepare(`
    INSERT INTO channel_identities (user_id, channel, backend, external_user_id, last_conversation_id, created_at, updated_at)
    VALUES (?, 'weixin-mobile', 'mastra', ?, ?, ?, ?)
  `).run(previousUserId, externalUserId, externalUserId, now, now);
  sqlite.prepare(`
    INSERT INTO conversation_sessions (conversation_id, user_id, project_id, instance_id, assistant_id, channel, title, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'weixin-mobile', '换绑前的会话', ?, ?)
  `).run(externalUserId, previousUserId, previous.projectId, previous.instanceId, previous.instanceId, now, now);
  sqlite.prepare(`
    INSERT INTO conversation_messages (message_id, conversation_id, user_id, project_id, instance_id, assistant_id, channel, role, content, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'weixin-mobile', 'user', '换绑前的一条消息', ?)
  `).run(`msg-${stamp}`, externalUserId, previousUserId, previous.projectId, previous.instanceId, previous.instanceId, now);

  // 这个微信号的监听现在挂在专属项目上（sharedUsers 为 false）：身份换到项目属主。
  const context = await resolveOrCreateChannelUser({
    channel: "weixin-mobile",
    backend: "mastra",
    externalUserId,
    conversationId: externalUserId,
    projectBinding: { projectId: owner.projectId, instanceId: owner.instanceId, ownerUserId, ownerDisplayName: "专属项目", sharedUsers: false },
  });

  assert.equal(context.userId, ownerUserId);
  assert.equal(context.instanceId, owner.instanceId);

  // 旧会话连同消息改名归档在原账号名下，新账号名下没有这个旧会话。
  const archivedId = `${externalUserId}#prev-${previousUserId}`;
  const sessions = sqlite
    .prepare("SELECT conversation_id, user_id FROM conversation_sessions WHERE conversation_id LIKE ? ORDER BY conversation_id")
    .all(`${externalUserId}%`) as Array<{ conversation_id: string; user_id: string }>;
  assert.deepEqual(sessions, [{ conversation_id: archivedId, user_id: previousUserId }]);
  const message = sqlite.prepare("SELECT conversation_id FROM conversation_messages WHERE message_id = ?").get(`msg-${stamp}`) as { conversation_id: string } | undefined;
  assert.equal(message?.conversation_id, archivedId);

  // 身份本身换到项目属主名下，下一条消息从新会话开始。
  const identity = sqlite
    .prepare("SELECT user_id, last_conversation_id FROM channel_identities WHERE external_user_id = ?")
    .get(externalUserId) as { user_id: string; last_conversation_id: string | null } | undefined;
  assert.equal(identity?.user_id, ownerUserId);
  assert.equal(identity?.last_conversation_id, externalUserId);
});
