import { config } from "../lib/config.js";
import { logger } from "../lib/logger.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { DEFAULT_INSTANCE_ID, DEFAULT_PROJECT_ID, DEFAULT_USER_ID } from "../lib/user-context.js";
import { hashPlatformPassword } from "../lib/platform-password.js";
import { sqlite } from "./connection.js";
import { hasMigration, markMigration } from "./schema-utils.js";

export function ensureDefaultUser() {
  const now = new Date().toISOString();
  sqlite
    .prepare(
      `INSERT OR IGNORE INTO users (id, display_name, status, created_at, updated_at)
       VALUES (?, ?, 'active', ?, ?)`
    )
    .run(DEFAULT_USER_ID, "默认测试用户", now, now);
}

export function ensureDefaultAiInstance() {
  const now = new Date().toISOString();
  sqlite
    .prepare(
      `INSERT OR IGNORE INTO ai_projects (id, name, type, status, description, created_at, updated_at)
       VALUES (?, ?, ?, 'active', ?, ?, ?)`
    )
    .run(DEFAULT_PROJECT_ID, "投资助手", "investment-assistant", "默认投资助手项目类型", now, now);

  sqlite
    .prepare(
      `INSERT OR IGNORE INTO ai_instances (
        id, project_id, owner_user_id, name, status, backend, skill_bundle_id, config, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'active', 'codex', ?, ?, ?, ?)`
    )
    .run(
      DEFAULT_INSTANCE_ID,
      DEFAULT_PROJECT_ID,
      DEFAULT_USER_ID,
      "默认测试投资助手",
      "invest-agent-default",
      JSON.stringify({ autoCreated: true, role: "default_test_instance" }),
      now,
      now
    );
}

export function ensurePlatformAuthSeed() {
  const now = new Date().toISOString();
  if (!hasMigration("platform_auth_v1")) markMigration("platform_auth_v1");
  const ownerPermissions = JSON.stringify(["*"]);
  const partnerPermissions = JSON.stringify(["overview.read", "customers.read", "quality.read", "operations.read", "cost.read"]);
  sqlite
    .prepare(
      "INSERT OR IGNORE INTO platform_roles (id, name, permissions_json, created_at, updated_at) " +
      "VALUES (?, ?, ?, ?, ?), (?, ?, ?, ?, ?)"
    )
    .run("owner", "Owner", ownerPermissions, now, now, "partner", "Partner", partnerPermissions, now, now);
  // v2: 升级既有 partner 角色权限（加入 cost.read，供成本总览只读）。
  if (!hasMigration("platform_partner_cost_read_v2")) {
    markMigration("platform_partner_cost_read_v2");
    sqlite.prepare("UPDATE platform_roles SET permissions_json=?, updated_at=? WHERE id='partner'")
      .run(partnerPermissions, now);
  }

  const existingUser = sqlite.prepare("SELECT id FROM platform_users LIMIT 1").get() as { id?: string } | undefined;
  if (existingUser?.id) return;

  const username = (process.env.PLATFORM_BOOTSTRAP_USERNAME || "owner").trim();
  let password = process.env.PLATFORM_BOOTSTRAP_PASSWORD?.trim();
  const passwordFile = process.env.PLATFORM_BOOTSTRAP_PASSWORD_FILE || join(config.runtimeData.root, ".platform-bootstrap-password");

  if (!password && existsSync(passwordFile)) {
    password = readFileSync(passwordFile, "utf8").trim();
  }
  if (!password && config.nodeEnv !== "production") {
    password = randomBytes(24).toString("base64url");
    mkdirSync(dirname(passwordFile), { recursive: true });
    writeFileSync(passwordFile, password + "\n", { mode: 0o600 });
    logger.warn("Platform bootstrap 密码已生成并保存到 " + passwordFile + "，不会在日志中打印明文。");
  }
  if (!password) {
    logger.warn("Platform 尚未创建 Owner 账号：请设置 PLATFORM_BOOTSTRAP_PASSWORD 后重启。");
    return;
  }

  const userId = "platform-" + randomBytes(12).toString("hex");
  sqlite
    .prepare(
      "INSERT INTO platform_users (" +
      "id, username, display_name, password_hash, status, must_change_password, " +
      "failed_login_count, created_at, updated_at" +
      ") VALUES (?, ?, ?, ?, 'active', 1, 0, ?, ?)"
    )
    .run(userId, username, "Platform Owner", hashPlatformPassword(password), now, now);
  sqlite
    .prepare(
      "INSERT INTO platform_user_roles (platform_user_id, role_id, created_at) " +
      "VALUES (?, 'owner', ?)"
    )
    .run(userId, now);
  logger.info("Platform Owner 账号已初始化 username=" + username);
}
