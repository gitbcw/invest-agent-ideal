import { sqlite } from "../connection.js";
import { hasMigration, markMigration, ensureColumn } from "../schema-utils.js";

/**
 * 失败告知事实与通知偏好。事项由服务拥有、只在自动化终态钩子写入；
 * 用户侧只读，resolved 归档展示。
 */

export function ensureAttentionAndPreferenceTables() {
  const migrationKey = "attention_items_v1";
  if (hasMigration(migrationKey)) return;
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS attention_items (
      item_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      dedup_key TEXT NOT NULL,
      task_id TEXT,
      run_id TEXT,
      title TEXT NOT NULL,
      impact_summary TEXT NOT NULL,
      system_status TEXT NOT NULL,
      error_category TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      failure_count INTEGER NOT NULL DEFAULT 1,
      wechat_notified INTEGER NOT NULL DEFAULT 0,
      first_failed_at TEXT NOT NULL,
      last_failed_at TEXT NOT NULL,
      resolved_at TEXT,
      resolved_run_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_attention_items_dedup
      ON attention_items(user_id, project_id, instance_id, dedup_key);
    CREATE INDEX IF NOT EXISTS idx_attention_items_open
      ON attention_items(user_id, project_id, instance_id, status, last_failed_at DESC);

    CREATE TABLE IF NOT EXISTS notification_preferences (
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      wechat_failure_enabled INTEGER NOT NULL DEFAULT 1,
      wechat_recovery_enabled INTEGER NOT NULL DEFAULT 0,
      quiet_hours_start TEXT,
      quiet_hours_end TEXT,
      categories_json TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, project_id, instance_id)
    );
  `);
  markMigration(migrationKey);
}

/**
 * T-599：待处理分级。交付提醒和需要用户修复的事项不能共用一个红色计数。
 * 这些是服务拥有的告知投影；原始运行、push 与审计事实仍分别存在其所属表。
 */

export function ensureAttentionTriageColumns() {
  const migrationKey = "attention_items_triage_v1";
  if (hasMigration(migrationKey)) return;
  ensureColumn("attention_items", "attention_bucket", "TEXT NOT NULL DEFAULT 'action_required'");
  ensureColumn("attention_items", "delivery_reason", "TEXT");
  ensureColumn("attention_items", "recommended_action", "TEXT NOT NULL DEFAULT 'review'");
  ensureColumn("attention_items", "action_explanation", "TEXT");
  ensureColumn("attention_items", "effective_until", "TEXT");
  ensureColumn("attention_items", "acknowledged_at", "TEXT");
  sqlite.exec(`
    CREATE INDEX IF NOT EXISTS idx_attention_items_triage
      ON attention_items(user_id, project_id, instance_id, status, attention_bucket, last_failed_at DESC);

    UPDATE attention_items
    SET attention_bucket='delivery_notice',
        recommended_action='view_result',
        action_explanation='成果已生成，微信通道未送达。请在网页查看完整内容；系统不会补发过期内容。'
    WHERE kind='delivery_fallback'
      AND EXISTS (
        SELECT 1 FROM push_jobs
        WHERE push_jobs.user_id=attention_items.user_id
          AND push_jobs.project_id=attention_items.project_id
          AND push_jobs.instance_id=attention_items.instance_id
          AND push_jobs.origin_run_id=attention_items.run_id
          AND push_jobs.last_error LIKE '%ret=-2%'
      );

    UPDATE attention_items
    SET attention_bucket='action_required',
        recommended_action='review',
        action_explanation='微信未送达，原因记录不足。请查看详情确认是否需要处理。'
    WHERE kind='delivery_fallback' AND action_explanation IS NULL;
  `);
  markMigration(migrationKey);
}

/** T-565：新建定时任务未声明 delivery 时使用的用户级默认渠道。 */
export function ensureNotificationPreferenceDeliveryMode() {
  const migrationKey = "notification_preferences_delivery_mode_v1";
  if (hasMigration(migrationKey)) return;
  ensureColumn("notification_preferences", "default_delivery_mode", "TEXT NOT NULL DEFAULT 'none'");
  sqlite.exec(`
    UPDATE notification_preferences
    SET default_delivery_mode = 'none'
    WHERE default_delivery_mode IS NULL OR default_delivery_mode NOT IN ('wechat', 'none');
  `);
  markMigration(migrationKey);
}
