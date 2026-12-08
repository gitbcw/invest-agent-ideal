import { config } from "../../lib/config.js";
import { logger } from "../../lib/logger.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_INSTANCE_ID, DEFAULT_PROJECT_ID, DEFAULT_USER_ID, defaultInstanceIdForUser } from "../../lib/user-context.js";
import { sqlite } from "../connection.js";
import { hasMigration, markMigration, tableColumns, hasTable, hasColumn, indexList, indexColumns } from "../schema-utils.js";

export function normalizeRuntimeBackendToCodex() {
  const migrationKey = "runtime_backend_codex_v1";
  if (hasMigration(migrationKey)) return;
  const legacyBackends = ["hermes", "kimi", "claude"];
  const placeholders = legacyBackends.map(() => "?").join(",");

  const transaction = sqlite.transaction(() => {
    sqlite
      .prepare(`UPDATE settings SET value = 'codex' WHERE key = 'acp_backend' AND value IN (${placeholders})`)
      .run(...legacyBackends);
    for (const table of ["ai_instances", "push_jobs"]) {
      if (!hasTable(table) || !hasColumn(table, "backend")) continue;
      sqlite.prepare(`UPDATE ${table} SET backend = 'codex' WHERE backend IN (${placeholders})`).run(...legacyBackends);
    }
    if (hasTable("channel_identities") && hasColumn("channel_identities", "backend")) {
      sqlite.prepare(`UPDATE channel_identities SET backend = 'codex' WHERE backend IN (${placeholders})`).run(...legacyBackends);
    }
    markMigration(migrationKey);
  });
  transaction();
}

export function migrateAlertSignalStatesForUsers() {
  const columns = tableColumns("alert_signal_states");
  const needsRebuild = !columns.some((c) => c.name === "id") || !columns.some((c) => c.name === "user_id");
  if (!needsRebuild) return;

  const transaction = sqlite.transaction(() => {
    sqlite.exec(`
      ALTER TABLE alert_signal_states RENAME TO alert_signal_states_legacy_user_migration;
      CREATE TABLE alert_signal_states (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL DEFAULT 'primary',
        instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary',
        signal_key TEXT NOT NULL,
        stock_code TEXT NOT NULL,
        stock_name TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        last_price REAL,
        activated_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(user_id, instance_id, signal_key)
      );
      INSERT OR IGNORE INTO alert_signal_states (
        user_id, instance_id, signal_key, stock_code, stock_name, active, last_price, activated_at, updated_at
      )
      SELECT 'primary', 'invest-agent-primary', signal_key, stock_code, stock_name, active, last_price, activated_at, updated_at
      FROM alert_signal_states_legacy_user_migration;
      DROP TABLE alert_signal_states_legacy_user_migration;
    `);
    markMigration("alert_signal_states_user_scope_v1");
  });
  transaction();
}

export function migrateConversationIdempotencyScope() {
  const migrationKey = "conversation_idempotency_scope_v1";
  if (hasMigration(migrationKey)) return;
  const transaction = sqlite.transaction(() => {
    sqlite.exec("DROP INDEX IF EXISTS idx_conversation_messages_idempotency");
    sqlite.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_conversation_messages_idempotency
      ON conversation_messages(user_id, instance_id, conversation_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL
    `);
    markMigration(migrationKey);
  });
  transaction();
}

export function migrateAlertSignalStatesForInstances() {
  const columns = tableColumns("alert_signal_states");
  if (!columns.some((c) => c.name === "instance_id")) {
    sqlite.exec(`ALTER TABLE alert_signal_states ADD COLUMN instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary'`);
  }
  const indexes = indexList("alert_signal_states");
  const hasInstanceUnique = indexes.some((idx) => idx.unique && indexColumns(idx.name).join(",") === "user_id,instance_id,signal_key");
  if (hasInstanceUnique) {
    backfillInstanceIds("alert_signal_states");
    return;
  }
  sqlite.exec(`
    ALTER TABLE alert_signal_states RENAME TO alert_signal_states_legacy_instance_migration;
    CREATE TABLE alert_signal_states (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL DEFAULT 'primary',
      instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary',
      signal_key TEXT NOT NULL,
      stock_code TEXT NOT NULL,
      stock_name TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      last_price REAL,
      activated_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(user_id, instance_id, signal_key)
    );
    INSERT OR IGNORE INTO alert_signal_states (
      id, user_id, instance_id, signal_key, stock_code, stock_name, active, last_price, activated_at, updated_at
    )
    SELECT id, user_id, instance_id, signal_key, stock_code, stock_name, active, last_price, activated_at, updated_at
    FROM alert_signal_states_legacy_instance_migration;
    DROP TABLE alert_signal_states_legacy_instance_migration;
  `);
  backfillInstanceIds("alert_signal_states");
  markMigration("alert_signal_states_instance_scope_v1");
}

function backfillInstanceIds(table: string) {
  const rows = sqlite.prepare(`SELECT DISTINCT user_id AS userId FROM ${table}`).all() as Array<{ userId: string }>;
  const update = sqlite.prepare(`UPDATE ${table} SET instance_id = ? WHERE user_id = ? AND instance_id = 'invest-agent-primary'`);
  for (const row of rows) {
    update.run(defaultInstanceIdForUser(row.userId), row.userId);
  }
}

export function backfillHistoricalInstanceAssignments() {
  const migrationKey = "historical_instance_assignment_v1";
  if (hasMigration(migrationKey)) return;

  const scopedTables = [
    "alert_rules",
    "chat_history",
    "alert_events",
    "alert_signal_states",
    "codex_acp_traces",
    "sandbox_audit_logs",
    "pending_sandbox_confirmations",
    "push_jobs",
  ].filter((table) => hasTable(table) && hasColumn(table, "user_id") && hasColumn(table, "instance_id"));

  const affectedUsers = new Set<string>();
  for (const table of scopedTables) {
    const rows = sqlite
      .prepare(`SELECT DISTINCT user_id AS userId FROM ${table} WHERE user_id <> ? AND instance_id = ?`)
      .all(DEFAULT_USER_ID, DEFAULT_INSTANCE_ID) as Array<{ userId: string }>;
    for (const row of rows) {
      if (row.userId) affectedUsers.add(row.userId);
    }
  }

  if (affectedUsers.size === 0) {
    markMigration(migrationKey);
    return;
  }

  const now = new Date().toISOString();
  const insertUser = sqlite.prepare(
    `INSERT OR IGNORE INTO users (id, display_name, status, created_at, updated_at)
     VALUES (?, ?, 'active', ?, ?)`
  );
  const insertInstance = sqlite.prepare(
    `INSERT OR IGNORE INTO ai_instances (
      id, project_id, owner_user_id, name, status, backend, skill_bundle_id, config, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'active', 'hermes', ?, ?, ?, ?)`
  );

  const transaction = sqlite.transaction(() => {
    for (const userId of affectedUsers) {
      const instanceId = defaultInstanceIdForUser(userId);
      insertUser.run(userId, userId, now, now);
      insertInstance.run(
        instanceId,
        DEFAULT_PROJECT_ID,
        userId,
        `投资助手 ${userId.replace(/[^a-zA-Z0-9]/g, "").slice(-8) || userId}`,
        "invest-agent-default",
        JSON.stringify({ migratedFromUserId: userId, migration: migrationKey }),
        now,
        now
      );
    }

    for (const table of scopedTables) {
      const update = sqlite.prepare(`UPDATE ${table} SET instance_id = ? WHERE user_id = ? AND instance_id = ?`);
      for (const userId of affectedUsers) {
        update.run(defaultInstanceIdForUser(userId), userId, DEFAULT_INSTANCE_ID);
      }
    }

    markMigration(migrationKey);
  });

  transaction();
  logger.info(`历史实例归位完成 users=${affectedUsers.size} tables=${scopedTables.length}`);
}

/**
 * One-time cleanup (investment profile retirement, 2026-08-14): the retired
 * HTTP surface wrote camelCase investment-profile keys directly into
 * mastra_project_profiles.profile_json. Strip exactly those keys; keep
 * StrategyYaml-equivalent fields (snake_case / nested profile object) and the
 * tradingStrategies sibling key untouched. Key names that collide with
 * StrategyYaml fields (allocation/notes/markets) are deliberately kept —
 * their provenance cannot be distinguished, so removal would risk data loss.
 * Idempotent: json_remove on absent keys is a no-op.
 */

export function stripRetiredInvestmentProfileProjectionKeys() {
  if (!hasTable("mastra_project_profiles")) return;
  sqlite.exec(`
    UPDATE mastra_project_profiles
    SET profile_json = json_remove(
      profile_json,
      '$.style',
      '$.selectedStylePack',
      '$.riskPreference',
      '$.investmentHorizon',
      '$.positionRoles',
      '$.buyRules',
      '$.sellRules',
      '$.rebalanceRules',
      '$.riskRules',
      '$.sourceRevision'
    )
    WHERE json_type(profile_json, '$.style') IS NOT NULL
       OR json_type(profile_json, '$.selectedStylePack') IS NOT NULL
       OR json_type(profile_json, '$.riskPreference') IS NOT NULL
       OR json_type(profile_json, '$.investmentHorizon') IS NOT NULL
       OR json_type(profile_json, '$.positionRoles') IS NOT NULL
       OR json_type(profile_json, '$.buyRules') IS NOT NULL
       OR json_type(profile_json, '$.sellRules') IS NOT NULL
       OR json_type(profile_json, '$.rebalanceRules') IS NOT NULL
       OR json_type(profile_json, '$.riskRules') IS NOT NULL
       OR json_type(profile_json, '$.sourceRevision') IS NOT NULL
  `);
}

export function prepareAgentTracesTable() {
  if (hasTable("agent_traces") && !hasColumn("agent_traces", "conversation_id")) {
    const legacyTable = "agent_traces_legacy_runtime_v1";
    if (hasTable(legacyTable)) {
      throw new Error(`Cannot migrate legacy agent traces: ${legacyTable} already exists`);
    }
    // The historical index name is reused by the neutral table below.
    sqlite.exec("DROP INDEX IF EXISTS idx_agent_traces_user");
    sqlite.exec(`ALTER TABLE agent_traces RENAME TO ${legacyTable}`);
  }
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS agent_traces (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL DEFAULT 'primary',
      project_id TEXT NOT NULL DEFAULT 'invest-agent',
      instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary',
      conversation_id TEXT NOT NULL,
      message_id TEXT,
      channel TEXT NOT NULL,
      user_text TEXT NOT NULL,
      prompt_text TEXT,
      reply_text_raw TEXT,
      reply_text_sanitized TEXT,
      mode TEXT NOT NULL,
      review_context_summary TEXT,
      sandbox_token_id TEXT,
      sandbox_permissions TEXT,
      agent_backend TEXT,
      agent_model TEXT,
      tool_manifest TEXT,
      tool_calls TEXT,
      prompt_chars INTEGER,
      reply_chars INTEGER,
      status TEXT NOT NULL,
      error_message TEXT,
      elapsed_ms INTEGER,
      input_tokens INTEGER,
      output_tokens INTEGER,
      thought_tokens INTEGER,
      cached_read_tokens INTEGER,
      cached_write_tokens INTEGER,
      total_tokens INTEGER,
      context_window_used INTEGER,
      context_window_size INTEGER,
      cost_amount REAL,
      cost_currency TEXT,
      usage_source TEXT,
      usage_raw TEXT,
      created_at TEXT NOT NULL
    );
  `);
}

export function dropLegacyAlertsTable() {
  const migrationKey = "drop_legacy_alerts_table_v1";
  if (hasMigration(migrationKey)) return;
  if (!hasTable("alerts")) {
    markMigration(migrationKey);
    return;
  }
  const rowCount = (
    sqlite.prepare("SELECT COUNT(*) AS n FROM alerts").get() as { n: number }
  ).n;
  if (rowCount > 0) {
    const dumpedRows = archiveLegacyAlerts();
    if (dumpedRows !== rowCount) {
      logger.warn(
        `legacy alerts 归档不完整:表行数 ${rowCount},导出行数 ${dumpedRows};本次保留表结构,请人工核对后重试。`
      );
      return;
    }
    logger.info(
      `legacy alerts 已归档 ${dumpedRows} 行到 ${config.runtimeData.archiveDir},继续 DROP。`
    );
  }
  sqlite.exec("DROP TABLE IF EXISTS alerts");
  markMigration(migrationKey);
  logger.info("legacy alerts 表已迁移删除");
}

function archiveLegacyAlerts(): number {
  const archiveDir = config.runtimeData.archiveDir;
  mkdirSync(archiveDir, { recursive: true });
  const rows = sqlite.prepare("SELECT * FROM alerts").all() as Record<string, unknown>[];
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const filePath = join(archiveDir, `alerts-${stamp}.json`);
  writeFileSync(filePath, JSON.stringify(rows, null, 2), "utf-8");
  return rows.length;
}

/** 回测判断表补 decision_date（QSSE 契约要求判断带决策日）。
 *  只影响用早期骨架建过这张表的本地库——生产库从未有过旧形状。表是 append-only 的，
 *  一次性回填要临时摘掉触发器再装回；valid_to 在旧形状里是 NOT NULL，读写两端把空串视为“持续有效”。 */

export function migrateBacktestJudgmentDecisionDate() {
  if (!hasTable("backtest_judgments") || tableColumns("backtest_judgments").some((c) => c.name === "decision_date")) return;
  sqlite.exec(`
    ALTER TABLE backtest_judgments ADD COLUMN decision_date TEXT NOT NULL DEFAULT '';
    DROP TRIGGER IF EXISTS backtest_judgments_append_only_update;
    UPDATE backtest_judgments SET decision_date = valid_from WHERE decision_date = '';
    CREATE TRIGGER IF NOT EXISTS backtest_judgments_append_only_update
      BEFORE UPDATE ON backtest_judgments BEGIN SELECT RAISE(ABORT, 'backtest judgment is append-only'); END;
  `);
  logger.info("迁移:backtest_judgments 补 decision_date 并按 valid_from 回填");
}
