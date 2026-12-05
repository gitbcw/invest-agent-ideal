import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "./schema.js";
import { config } from "../lib/config.js";
import { logger } from "../lib/logger.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { DEFAULT_INSTANCE_ID, DEFAULT_PROJECT_ID, DEFAULT_USER_ID, defaultInstanceIdForUser } from "../lib/user-context.js";
import { hashPlatformPassword } from "../lib/platform-password.js";

// 确保数据库目录存在
mkdirSync(dirname(config.db.path), { recursive: true });

export const sqlite: any = new Database(config.db.path);
sqlite.pragma("journal_mode = WAL");
sqlite.pragma("foreign_keys = ON");

export const db = drizzle(sqlite, { schema });

// 初始化表
export function initDb() {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      key TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS user_storage_quotas (
      user_id TEXT NOT NULL, project_id TEXT NOT NULL, instance_id TEXT NOT NULL,
      used_bytes INTEGER NOT NULL DEFAULT 0, reserved_bytes INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL, PRIMARY KEY (user_id, project_id, instance_id)
    );
    CREATE TABLE IF NOT EXISTS report_asset_mappings (
      mapping_id TEXT PRIMARY KEY, report_id TEXT NOT NULL, user_id TEXT NOT NULL,
      project_id TEXT NOT NULL, instance_id TEXT NOT NULL, title TEXT NOT NULL,
      file_name TEXT NOT NULL, mime_type TEXT NOT NULL, size_bytes INTEGER NOT NULL,
      backing_asset_id TEXT, backing_version_id TEXT, read_path TEXT, created_at TEXT NOT NULL,
      UNIQUE(user_id, project_id, instance_id, report_id)
    );
    CREATE TABLE IF NOT EXISTS user_storage_reservations (
      reservation_token TEXT PRIMARY KEY, user_id TEXT NOT NULL, project_id TEXT NOT NULL,
      instance_id TEXT NOT NULL, requested_bytes INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL, expires_at TEXT NOT NULL, settled_at TEXT
    );
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS channel_accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel TEXT NOT NULL,
      backend TEXT NOT NULL DEFAULT 'hermes',
      external_account_id TEXT NOT NULL,
      state_dir TEXT,
      display_name TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS channel_identities (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      channel TEXT NOT NULL,
      backend TEXT,
      external_user_id TEXT NOT NULL,
      external_account_id TEXT,
      last_conversation_id TEXT,
      last_context_token TEXT,
      welcomed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY(user_id) REFERENCES users(id)
    );
    CREATE TABLE IF NOT EXISTS ai_projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      description TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ai_instances (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      owner_user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      backend TEXT NOT NULL DEFAULT 'hermes',
      skill_bundle_id TEXT,
      config TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY(project_id) REFERENCES ai_projects(id),
      FOREIGN KEY(owner_user_id) REFERENCES users(id)
    );
    CREATE TABLE IF NOT EXISTS channel_identity_instances (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel_identity_id INTEGER NOT NULL,
      project_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      is_default INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY(channel_identity_id) REFERENCES channel_identities(id),
      FOREIGN KEY(project_id) REFERENCES ai_projects(id),
      FOREIGN KEY(instance_id) REFERENCES ai_instances(id)
    );
    CREATE TABLE IF NOT EXISTS watchlist (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL DEFAULT 'primary',
      instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary',
      stock_code TEXT NOT NULL,
      stock_name TEXT NOT NULL,
      added_at TEXT NOT NULL,
      reason TEXT,
      source TEXT NOT NULL DEFAULT 'manual',
      UNIQUE(user_id, instance_id, stock_code)
    );
    CREATE TABLE IF NOT EXISTS portfolio (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL DEFAULT 'primary',
      instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary',
      stock_code TEXT NOT NULL,
      stock_name TEXT NOT NULL,
      buy_date TEXT NOT NULL,
      buy_price REAL,
      sell_price REAL,
      sell_date TEXT,
      status TEXT NOT NULL DEFAULT 'open'
    );
    CREATE TABLE IF NOT EXISTS stock_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL DEFAULT 'primary',
      instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary',
      stock_code TEXT NOT NULL,
      stock_name TEXT NOT NULL,
      support REAL,
      resistance REAL,
      target_price REAL,
      stop_loss REAL,
      notes TEXT,
      watch_conditions TEXT,
      linked_alert_rule_ids TEXT,
      plan_type TEXT NOT NULL DEFAULT 'manual',
      strategy_key TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE(user_id, instance_id, stock_code)
    );
    CREATE TABLE IF NOT EXISTS chat_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL DEFAULT 'primary',
      instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary',
      conversation_id TEXT,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS conversation_sessions (
      conversation_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT 'primary',
      project_id TEXT NOT NULL DEFAULT 'invest-agent',
      instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary',
      assistant_id TEXT NOT NULL DEFAULT 'invest-agent-primary',
      channel TEXT NOT NULL DEFAULT 'web',
      title TEXT NOT NULL,
      last_message_preview TEXT,
      message_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      metadata TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS conversation_messages (
      message_id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      user_id TEXT NOT NULL DEFAULT 'primary',
      project_id TEXT NOT NULL DEFAULT 'invest-agent',
      instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary',
      assistant_id TEXT NOT NULL DEFAULT 'invest-agent-primary',
      channel TEXT NOT NULL DEFAULT 'web',
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'sent',
      trace_id TEXT,
      request_id TEXT,
      idempotency_key TEXT,
      metadata TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      FOREIGN KEY(conversation_id) REFERENCES conversation_sessions(conversation_id)
    );
    CREATE TABLE IF NOT EXISTS conversation_task_runs (
      run_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      request_id TEXT NOT NULL,
      channel TEXT NOT NULL,
      status TEXT NOT NULL,
      attempt INTEGER NOT NULL DEFAULT 1,
      response_deadline_at TEXT NOT NULL,
      execution_deadline_at TEXT NOT NULL,
      error_category TEXT,
      retryable INTEGER,
      result_message_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      finished_at TEXT
    );
    CREATE TABLE IF NOT EXISTS daily_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL DEFAULT 'primary',
      instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary',
      plan_date TEXT NOT NULL,
      generated_at TEXT NOT NULL,
      summary TEXT,
      content TEXT NOT NULL,
      data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS methodology_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL DEFAULT 'primary',
      instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary',
      fundamental_method TEXT NOT NULL DEFAULT '',
      technical_method TEXT NOT NULL DEFAULT '',
      macro_method TEXT NOT NULL DEFAULT '',
      risk_method TEXT NOT NULL DEFAULT '',
      source_policy TEXT NOT NULL DEFAULT '{}',
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(user_id, instance_id)
    );
    CREATE TABLE IF NOT EXISTS mastra_project_profiles (
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      profile_json TEXT NOT NULL,
      source_path TEXT NOT NULL,
      source_checksum TEXT NOT NULL,
      source_revision TEXT,
      migration_batch_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, project_id, instance_id)
    );
    CREATE TABLE IF NOT EXISTS mastra_portfolio_states (
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      portfolio_json TEXT NOT NULL,
      source_path TEXT NOT NULL,
      source_checksum TEXT NOT NULL,
      source_revision TEXT,
      migration_batch_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, project_id, instance_id)
    );
    CREATE TABLE IF NOT EXISTS mastra_runtime_preferences (
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      preferences_json TEXT NOT NULL,
      source_checksums_json TEXT NOT NULL,
      source_revision TEXT,
      migration_batch_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, project_id, instance_id)
    );
    CREATE TABLE IF NOT EXISTS mastra_review_memory_records (
      record_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      record_type TEXT NOT NULL,
      business_key TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      source_path TEXT NOT NULL,
      source_line INTEGER,
      source_checksum TEXT NOT NULL,
      migration_batch_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mastra_workspace_asset_records (
      record_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      source_path TEXT NOT NULL,
      disposition TEXT NOT NULL,
      retention_class TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      checksum TEXT NOT NULL,
      target_path TEXT NOT NULL,
      executable INTEGER NOT NULL DEFAULT 0,
      migration_batch_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS method_change_candidates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL DEFAULT 'primary',
      instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary',
      source_review_id TEXT,
      source_type TEXT NOT NULL DEFAULT 'review',
      proposed_change TEXT NOT NULL,
      reason TEXT NOT NULL,
      affected_resource TEXT NOT NULL DEFAULT 'methodology_profile',
      status TEXT NOT NULL DEFAULT 'proposed',
      decision_note TEXT,
      confirmed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS review_viewpoints (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL DEFAULT 'primary',
      instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary',
      source_date TEXT NOT NULL,
      viewpoint_id TEXT NOT NULL,
      view TEXT NOT NULL,
      reason TEXT NOT NULL,
      action TEXT NOT NULL,
      validation TEXT NOT NULL,
      expected_review_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      resolution TEXT,
      resolved_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(user_id, instance_id, source_date, viewpoint_id)
    );
    CREATE TABLE IF NOT EXISTS alert_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL DEFAULT 'primary',
      instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary',
      stock_code TEXT NOT NULL,
      stock_name TEXT NOT NULL,
      event_date TEXT NOT NULL,
      event_type TEXT NOT NULL,
      signal_key TEXT NOT NULL,
      message TEXT NOT NULL,
      relation_to_plan TEXT NOT NULL DEFAULT '未找到预案',
      severity TEXT NOT NULL DEFAULT 'medium',
      price REAL,
      status TEXT NOT NULL DEFAULT 'pending',
      feedback TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS alert_signal_states (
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
    CREATE TABLE IF NOT EXISTS trade_actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL DEFAULT 'primary',
      instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary',
      stock_code TEXT NOT NULL,
      action TEXT NOT NULL,
      price REAL,
      quantity INTEGER,
      notes TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS codex_acp_traces (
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
      acp_backend TEXT,
      acp_model TEXT,
      mcp_manifest TEXT,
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
    CREATE TABLE IF NOT EXISTS agent_traces (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trace_id TEXT,
      run_id TEXT,
      task_id TEXT,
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
      model_source TEXT,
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
    CREATE TABLE IF NOT EXISTS external_mcp_tool_calls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL DEFAULT 'invest-agent',
      instance_id TEXT NOT NULL,
      conversation_id TEXT,
      run_id TEXT,
      server_id TEXT NOT NULL,
      tool_name TEXT NOT NULL,
      request_id TEXT,
      status TEXT NOT NULL,
      elapsed_ms INTEGER NOT NULL,
      input_chars INTEGER,
      output_chars INTEGER,
      error_class TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mcp_server_overrides (
      server_id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL,
      reason TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS automation_tool_payloads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trace_id TEXT,
      run_id TEXT NOT NULL,
      task_id TEXT,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL DEFAULT 'invest-agent',
      instance_id TEXT NOT NULL,
      tool_call_id TEXT NOT NULL,
      server_id TEXT,
      tool_name TEXT,
      status TEXT,
      input_payload TEXT,
      input_truncated INTEGER NOT NULL DEFAULT 0,
      input_total_chars INTEGER,
      output_payload TEXT,
      output_truncated INTEGER NOT NULL DEFAULT 0,
      output_total_chars INTEGER,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_automation_tool_payloads_run ON automation_tool_payloads(run_id);
    CREATE INDEX IF NOT EXISTS idx_automation_tool_payloads_trace ON automation_tool_payloads(trace_id);
    CREATE INDEX IF NOT EXISTS idx_automation_tool_payloads_created ON automation_tool_payloads(created_at);
    CREATE TABLE IF NOT EXISTS indicator_definitions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT 'stock',
      timeframe TEXT NOT NULL,
      formula_type TEXT NOT NULL,
      formula TEXT NOT NULL,
      params_schema TEXT NOT NULL DEFAULT '{}',
      output_schema TEXT NOT NULL DEFAULT '{}',
      data_requirements TEXT NOT NULL DEFAULT '[]',
      reliability TEXT NOT NULL DEFAULT 'stable',
      enabled INTEGER NOT NULL DEFAULT 1,
      owner TEXT NOT NULL DEFAULT 'system',
      description TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS indicator_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL DEFAULT 'primary',
      instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary',
      indicator_key TEXT NOT NULL,
      stock_code TEXT NOT NULL,
      stock_name TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      calculated_at TEXT NOT NULL,
      data_time TEXT NOT NULL,
      value TEXT NOT NULL,
      level TEXT,
      confidence TEXT,
      explanation TEXT,
      source_snapshot TEXT NOT NULL DEFAULT '{}',
      missing_data TEXT NOT NULL DEFAULT '[]'
    );
    CREATE TABLE IF NOT EXISTS alert_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL DEFAULT 'primary',
      instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary',
      stock_code TEXT NOT NULL,
      stock_name TEXT NOT NULL,
      indicator_key TEXT NOT NULL,
      condition TEXT NOT NULL,
      params TEXT NOT NULL DEFAULT '{}',
      schedule TEXT NOT NULL DEFAULT 'intraday',
      dedupe_policy TEXT NOT NULL DEFAULT '{}',
      severity TEXT NOT NULL DEFAULT 'medium',
      relation_to_plan TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sandbox_audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL DEFAULT 'invest-agent',
      instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary',
      role TEXT NOT NULL,
      channel TEXT NOT NULL,
      backend TEXT,
      conversation_id TEXT,
      token_id TEXT,
      operation TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT,
      request_body TEXT NOT NULL DEFAULT '{}',
      result_summary TEXT,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pending_sandbox_confirmations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL DEFAULT 'invest-agent',
      instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary',
      role TEXT NOT NULL,
      channel TEXT NOT NULL,
      backend TEXT,
      conversation_id TEXT,
      requested_token_id TEXT,
      confirmed_token_id TEXT,
      operation TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT,
      request_body TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending',
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS confirmation_rejections (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL DEFAULT 'invest-agent',
      instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary',
      conversation_id TEXT,
      operation TEXT NOT NULL,
      stage TEXT NOT NULL,
      reason_code TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS onboarding_drafts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL DEFAULT 'invest-agent',
      instance_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'collecting',
      steps_json TEXT NOT NULL DEFAULT '{}',
      commit_snapshot_json TEXT,
      commit_key TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      queued_at TEXT,
      handoff_message_id TEXT,
      started_at TEXT,
      completed_at TEXT,
      notified_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS conversation_tasks (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL DEFAULT 'invest-agent',
      instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary',
      conversation_id TEXT NOT NULL,
      channel TEXT NOT NULL DEFAULT 'weixin-mobile',
      backend TEXT,
      type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      title TEXT NOT NULL,
      summary TEXT,
      draft_payload TEXT NOT NULL DEFAULT '{}',
      target_operation TEXT NOT NULL,
      result_summary TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS push_jobs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT 'primary',
      project_id TEXT NOT NULL DEFAULT 'invest-agent',
      instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary',
      channel TEXT NOT NULL DEFAULT 'weixin-mobile',
      backend TEXT NOT NULL DEFAULT 'hermes',
      source TEXT NOT NULL DEFAULT 'scheduler',
      idempotency_key TEXT,
      message_kind TEXT,
      expires_at TEXT,
      origin_task_key TEXT,
      origin_run_id TEXT,
      retry_policy TEXT,
      terminal_reason TEXT,
      message TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 5,
      next_retry_at TEXT NOT NULL,
      last_attempt_at TEXT,
      sent_at TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS weixin_delivery_attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      external_account_id TEXT,
      push_job_id TEXT,
      source TEXT NOT NULL,
      probe INTEGER NOT NULL DEFAULT 0,
      result TEXT NOT NULL,
      reason TEXT NOT NULL,
      error_message TEXT,
      conversation_id TEXT,
      last_inbound_at TEXT,
      elapsed_since_last_inbound_ms INTEGER,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS market_watch_snapshots (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, project_id TEXT NOT NULL DEFAULT 'invest-agent',
      instance_id TEXT NOT NULL, trading_date TEXT NOT NULL DEFAULT '', window_key TEXT NOT NULL, captured_at TEXT NOT NULL,
      snapshot_json TEXT NOT NULL, delta_json TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS scheduled_task_runs (
      task_key TEXT PRIMARY KEY,
      task_type TEXT NOT NULL,
      user_id TEXT NOT NULL DEFAULT 'primary',
      project_id TEXT NOT NULL DEFAULT 'invest-agent',
      instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary',
      scheduled_for TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'claimed',
      claimed_at TEXT NOT NULL,
      finished_at TEXT,
      error_message TEXT,
      push_job_id TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 1,
      next_retry_at TEXT,
      lease_expires_at TEXT,
      expires_at TEXT,
      error_class TEXT,
      artifact_ref TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS platform_users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      must_change_password INTEGER NOT NULL DEFAULT 1,
      failed_login_count INTEGER NOT NULL DEFAULT 0,
      locked_until TEXT,
      last_login_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS platform_roles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      permissions_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS platform_user_roles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      platform_user_id TEXT NOT NULL,
      role_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS platform_sessions (
      id TEXT PRIMARY KEY,
      platform_user_id TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      revoked_at TEXT,
      ip_address TEXT,
      user_agent TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS platform_login_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      platform_user_id TEXT,
      username TEXT NOT NULL,
      result TEXT NOT NULL,
      reason TEXT,
      ip_address TEXT,
      user_agent TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS platform_admin_audit_logs (
      id TEXT PRIMARY KEY,
      platform_user_id TEXT,
      role TEXT,
      action TEXT NOT NULL,
      route TEXT NOT NULL,
      permission TEXT,
      target_customer_key TEXT,
      request_id TEXT,
      ip_address TEXT,
      user_agent TEXT,
      status TEXT NOT NULL,
      summary_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS conversation_artifacts (
      artifact_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      project_id TEXT NOT NULL DEFAULT 'invest-agent',
      assistant_id TEXT NOT NULL,
      conversation_id TEXT,
      message_id TEXT,
      turn_id TEXT,
      source TEXT NOT NULL,
      kind TEXT NOT NULL,
      preview_mode TEXT NOT NULL,
      title TEXT NOT NULL,
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      relative_path TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      checksum TEXT,
      asset_id TEXT,
      version_id TEXT,
      idempotency_key TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS conversation_artifact_events (
      id TEXT PRIMARY KEY,
      artifact_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      instance_id TEXT,
      event TEXT NOT NULL,
      status TEXT,
      reason TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS conversation_turn_active (
      user_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      turn_id TEXT NOT NULL,
      started_at TEXT NOT NULL,
      PRIMARY KEY (user_id, instance_id, conversation_id)
    );
    CREATE TABLE IF NOT EXISTS conversation_attachments (
      attachment_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL DEFAULT 'invest-agent',
      instance_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      message_id TEXT,
      source TEXT NOT NULL,
      kind TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_name TEXT NOT NULL,
      relative_path TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      checksum TEXT,
      retention_class TEXT NOT NULL DEFAULT 'transient_upload',
      stored_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      deleted_at TEXT,
      delete_reason TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS file_lifecycle_events (
      id TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      instance_id TEXT,
      event TEXT NOT NULL,
      status TEXT NOT NULL,
      reason TEXT,
      summary_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS artifact_delete_confirmations (
      token_id TEXT PRIMARY KEY,
      artifact_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      relative_path TEXT NOT NULL,
      checksum TEXT,
      issued_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'prepared',
      trash_relative_path TEXT,
      purge_at TEXT,
      deleted_versions INTEGER,
      error_code TEXT,
      completed_at TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS user_asset_folders (
      folder_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      parent_folder_id TEXT,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS user_assets (
      asset_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      folder_id TEXT,
      name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      current_version_id TEXT,
      archived_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS user_asset_versions (
      version_id TEXT PRIMARY KEY,
      asset_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      version_number INTEGER NOT NULL DEFAULT 1,
      file_name TEXT NOT NULL,
      format TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      checksum TEXT NOT NULL,
      storage_path TEXT NOT NULL,
      source TEXT NOT NULL,
      conversation_id TEXT,
      task_id TEXT,
      run_id TEXT,
      parent_version_id TEXT,
      idempotency_key TEXT,
      idempotency_fingerprint TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS method_asset_working_copies (
      asset_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'other',
      draft_text TEXT,
      base_version_id TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS automation_tasks (
      task_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      task_type TEXT,
      status TEXT NOT NULL DEFAULT 'paused',
      current_revision INTEGER NOT NULL DEFAULT 1,
      current_revision_id TEXT,
      next_run_at TEXT,
      consecutive_failures INTEGER NOT NULL DEFAULT 0,
      active_run_id TEXT,
      active_run_lease_token TEXT,
      active_run_lease_expires_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS automation_task_revisions (
      revision_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      name TEXT NOT NULL,
      description TEXT,
      instruction TEXT,
      schedule_json TEXT NOT NULL,
      inputs_json TEXT,
      output_json TEXT,
      delivery_json TEXT,
      source_asset_id TEXT,
      working_asset_id TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(task_id, revision)
    );
    CREATE TABLE IF NOT EXISTS automation_task_assets (
      asset_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      revision_id TEXT,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      asset_role TEXT NOT NULL,
      file_name TEXT NOT NULL,
      relative_path TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      extension TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      checksum TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(task_id, asset_role, relative_path)
    );
    CREATE TABLE IF NOT EXISTS automation_task_runs (
      run_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      revision_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      origin TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      idempotency_base_key TEXT,
      attempt INTEGER NOT NULL DEFAULT 1,
      scheduled_for TEXT,
      execution_deadline_at TEXT,
      status TEXT NOT NULL DEFAULT 'running',
      claimed_at TEXT NOT NULL,
      started_at TEXT,
      finished_at TEXT,
      input_asset_id TEXT,
      input_versions_json TEXT,
      output_asset_id TEXT,
      output_version_id TEXT,
      output_checksum TEXT,
      delivery_status TEXT,
      push_job_id TEXT,
      result_summary TEXT,
      error_message TEXT,
      error_category TEXT,
      retryable INTEGER,
      trace_id TEXT,
      conversation_id TEXT,
      lease_token TEXT,
      lease_expires_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(task_id, idempotency_key)
    );
    CREATE TABLE IF NOT EXISTS automation_task_audit_logs (
      audit_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      revision_id TEXT,
      run_id TEXT,
      asset_id TEXT,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      action TEXT NOT NULL,
      status TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS automation_task_asset_bindings (
      binding_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      revision_id TEXT NOT NULL,
      asset_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      role TEXT NOT NULL,
      version_policy TEXT NOT NULL DEFAULT 'latest',
      version_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS backtest_protocols (
      protocol_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL, project_id TEXT NOT NULL, instance_id TEXT NOT NULL,
      strategy_id TEXT NOT NULL, strategy_version_id TEXT NOT NULL,
      protocol_version INTEGER NOT NULL, engine TEXT NOT NULL, schema_version TEXT NOT NULL,
      canonical_json TEXT NOT NULL, protocol_hash TEXT NOT NULL,
      provenance_json TEXT NOT NULL, confirmation_id TEXT NOT NULL, created_at TEXT NOT NULL,
      UNIQUE(user_id, project_id, instance_id, strategy_id, strategy_version_id, protocol_hash)
    );
    CREATE TABLE IF NOT EXISTS backtest_runs (
      run_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL, project_id TEXT NOT NULL, instance_id TEXT NOT NULL,
      protocol_id TEXT NOT NULL, protocol_hash TEXT NOT NULL,
      request_json TEXT NOT NULL, request_hash TEXT NOT NULL, judgment_bundle_hash TEXT NOT NULL,
      qsse_run_id TEXT, snapshot_id TEXT, replay_of_run_id TEXT,
      idempotency_key TEXT NOT NULL, status TEXT NOT NULL,
      preflight_json TEXT, result_json TEXT, result_hash TEXT,
      error_code TEXT, error_message TEXT, trace_id TEXT, conversation_id TEXT,
      artifact_id TEXT, artifact_path TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      started_at TEXT, finished_at TEXT, published_at TEXT,
      UNIQUE(user_id, project_id, instance_id, idempotency_key),
      CHECK(status IN ('queued','preflighting','running','succeeded','degraded','blocked','failed','interrupted'))
    );
    CREATE TABLE IF NOT EXISTS backtest_judgments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL, project_id TEXT NOT NULL, instance_id TEXT NOT NULL,
      run_id TEXT NOT NULL, judgment_id TEXT NOT NULL, rule_key TEXT NOT NULL,
      decision_date TEXT NOT NULL, as_of TEXT NOT NULL, valid_from TEXT NOT NULL, valid_to TEXT,
      instruments_json TEXT NOT NULL, action TEXT NOT NULL CHECK(action IN ('include','exclude','hold','target_weight')),
      value_json TEXT, rationale TEXT NOT NULL, evidence_refs_json TEXT NOT NULL,
      provenance_json TEXT NOT NULL, unknowns_json TEXT NOT NULL, metadata_json TEXT NOT NULL,
      created_at TEXT NOT NULL, UNIQUE(run_id, judgment_id)
    );
    CREATE INDEX IF NOT EXISTS idx_backtest_protocols_strategy
      ON backtest_protocols(user_id, project_id, instance_id, strategy_id, strategy_version_id, protocol_version);
    CREATE INDEX IF NOT EXISTS idx_backtest_runs_scope_created
      ON backtest_runs(user_id, project_id, instance_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_backtest_runs_status ON backtest_runs(status, updated_at);
    CREATE INDEX IF NOT EXISTS idx_backtest_runs_qsse ON backtest_runs(qsse_run_id);
    CREATE INDEX IF NOT EXISTS idx_backtest_judgments_scope_run
      ON backtest_judgments(user_id, project_id, instance_id, run_id, rule_key, as_of);
    CREATE TRIGGER IF NOT EXISTS backtest_protocols_immutable_update
      BEFORE UPDATE ON backtest_protocols BEGIN SELECT RAISE(ABORT, 'backtest protocol is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS backtest_protocols_immutable_delete
      BEFORE DELETE ON backtest_protocols BEGIN SELECT RAISE(ABORT, 'backtest protocol is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS backtest_judgments_append_only_update
      BEFORE UPDATE ON backtest_judgments BEGIN SELECT RAISE(ABORT, 'backtest judgment is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS backtest_judgments_append_only_delete
      BEFORE DELETE ON backtest_judgments BEGIN SELECT RAISE(ABORT, 'backtest judgment is append-only'); END;
    -- 复盘方法与结果（T-837，2026-12-05）。方法是用户资产：契约按版本冻结、不可变；
    -- 结果按「方法 + 周期」归档，同一周期重复保存时整体替换。全部 additive、不回填。
    CREATE TABLE IF NOT EXISTS review_methods (
      method_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL, project_id TEXT NOT NULL, instance_id TEXT NOT NULL,
      name TEXT NOT NULL, status TEXT NOT NULL,
      current_version_id TEXT, task_id TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      CHECK(status IN ('active','paused'))
    );
    CREATE TABLE IF NOT EXISTS review_method_versions (
      version_id TEXT PRIMARY KEY,
      method_id TEXT NOT NULL, user_id TEXT NOT NULL, project_id TEXT NOT NULL, instance_id TEXT NOT NULL,
      version INTEGER NOT NULL, contract_json TEXT NOT NULL, provenance_json TEXT NOT NULL, created_at TEXT NOT NULL,
      UNIQUE(method_id, version)
    );
    CREATE TABLE IF NOT EXISTS review_results (
      result_id TEXT PRIMARY KEY,
      method_id TEXT NOT NULL, version_id TEXT NOT NULL,
      user_id TEXT NOT NULL, project_id TEXT NOT NULL, instance_id TEXT NOT NULL,
      period_key TEXT NOT NULL, run_id TEXT, trace_id TEXT, model TEXT,
      status TEXT NOT NULL CHECK(status IN ('succeeded','degraded')),
      as_of TEXT NOT NULL, note TEXT, created_at TEXT NOT NULL,
      UNIQUE(method_id, period_key)
    );
    CREATE TABLE IF NOT EXISTS review_result_tables (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      result_id TEXT NOT NULL, item_id TEXT NOT NULL,
      entity_json TEXT NOT NULL, date_key TEXT, values_json TEXT NOT NULL, texts_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS review_result_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      result_id TEXT NOT NULL, item_id TEXT NOT NULL, entry_id TEXT NOT NULL,
      fields_json TEXT NOT NULL, status TEXT, date_key TEXT, verified_at TEXT, note TEXT
    );
    CREATE TABLE IF NOT EXISTS review_result_texts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      result_id TEXT NOT NULL, item_id TEXT NOT NULL, text TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_review_methods_scope ON review_methods(user_id, project_id, instance_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_review_methods_task ON review_methods(task_id);
    CREATE INDEX IF NOT EXISTS idx_review_results_scope_period ON review_results(method_id, period_key);
    CREATE INDEX IF NOT EXISTS idx_review_result_tables_result ON review_result_tables(result_id, item_id, date_key);
    CREATE INDEX IF NOT EXISTS idx_review_result_entries_result ON review_result_entries(result_id, item_id);
    CREATE TRIGGER IF NOT EXISTS review_method_versions_immutable_update
      BEFORE UPDATE ON review_method_versions BEGIN SELECT RAISE(ABORT, 'review method version is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS review_method_versions_immutable_delete
      BEFORE DELETE ON review_method_versions BEGIN SELECT RAISE(ABORT, 'review method version is immutable'); END;
  `);
  ensureDefaultUser();
  ensureDefaultAiInstance();
  ensurePlatformAuthSeed();
  normalizeRuntimeBackendToCodex();
  migrateWatchlistForUsers();
  migrateStockPlansForUsers();
  migrateAlertSignalStatesForUsers();
  migrateWatchlistForInstances();
  migrateStockPlansForInstances();
  migrateAlertSignalStatesForInstances();
  ensureColumn("watchlist", "source", "TEXT NOT NULL DEFAULT 'manual'");
  migrateBacktestJudgmentDecisionDate();
  ensureColumn("automation_task_revisions", "edit_source", "TEXT");
  ensureColumn("automation_task_revisions", "edit_source_ref", "TEXT");
  ensureColumn("portfolio", "user_id", "TEXT NOT NULL DEFAULT 'primary'");
  ensureColumn("portfolio", "instance_id", "TEXT NOT NULL DEFAULT 'invest-agent-primary'");
  ensureColumn("portfolio", "status", "TEXT NOT NULL DEFAULT 'open'");
  ensureColumn("portfolio", "buy_price", "REAL");
  ensureColumn("alert_rules", "user_id", "TEXT NOT NULL DEFAULT 'primary'");
  ensureColumn("alert_rules", "instance_id", "TEXT NOT NULL DEFAULT 'invest-agent-primary'");
  ensureColumn("alert_events", "feedback", "TEXT");
  ensureColumn("alert_events", "user_id", "TEXT NOT NULL DEFAULT 'primary'");
  ensureColumn("alert_events", "instance_id", "TEXT NOT NULL DEFAULT 'invest-agent-primary'");
  ensureColumn("chat_history", "user_id", "TEXT NOT NULL DEFAULT 'primary'");
  ensureColumn("chat_history", "instance_id", "TEXT NOT NULL DEFAULT 'invest-agent-primary'");
  ensureColumn("chat_history", "conversation_id", "TEXT");
  ensureColumn("conversation_sessions", "project_id", "TEXT NOT NULL DEFAULT 'invest-agent'");
  ensureColumn("conversation_sessions", "assistant_id", "TEXT NOT NULL DEFAULT 'invest-agent-primary'");
  ensureColumn("conversation_sessions", "status", "TEXT NOT NULL DEFAULT 'active'");
  ensureColumn("conversation_sessions", "metadata", "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn("conversation_messages", "project_id", "TEXT NOT NULL DEFAULT 'invest-agent'");
  ensureColumn("conversation_messages", "assistant_id", "TEXT NOT NULL DEFAULT 'invest-agent-primary'");
  ensureColumn("conversation_messages", "trace_id", "TEXT");
  ensureColumn("conversation_messages", "request_id", "TEXT");
  ensureColumn("conversation_messages", "idempotency_key", "TEXT");
  ensureColumn("conversation_messages", "metadata", "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn("conversation_task_runs", "attempt", "INTEGER NOT NULL DEFAULT 1");
  ensureColumn("conversation_artifacts", "turn_id", "TEXT");
  ensureColumn("conversation_artifacts", "idempotency_key", "TEXT");
  ensureColumn("conversation_artifacts", "asset_id", "TEXT");
  ensureColumn("conversation_artifacts", "version_id", "TEXT");
  ensureColumn("automation_tasks", "next_run_at", "TEXT");
  ensureColumn("automation_tasks", "consecutive_failures", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn("automation_tasks", "task_type", "TEXT");
  // Persistent execution lease fields are additive so old production DBs can
  // initialize in place without replacing user data.
  ensureColumn("automation_tasks", "active_run_id", "TEXT");
  ensureColumn("automation_tasks", "active_run_lease_token", "TEXT");
  ensureColumn("automation_tasks", "active_run_lease_expires_at", "TEXT");
  ensureColumn("automation_task_revisions", "instruction", "TEXT");
  ensureColumn("automation_task_revisions", "inputs_json", "TEXT");
  ensureColumn("automation_task_revisions", "output_json", "TEXT");
  ensureColumn("automation_task_revisions", "delivery_json", "TEXT");
  ensureColumn("automation_task_runs", "conversation_id", "TEXT");
  ensureColumn("automation_task_runs", "input_versions_json", "TEXT");
  ensureColumn("automation_task_runs", "output_version_id", "TEXT");
  ensureColumn("automation_task_runs", "delivery_status", "TEXT");
  ensureColumn("automation_task_runs", "push_job_id", "TEXT");
  ensureColumn("automation_task_runs", "idempotency_base_key", "TEXT");
  ensureColumn("automation_task_runs", "attempt", "INTEGER NOT NULL DEFAULT 1");
  ensureColumn("automation_task_runs", "execution_deadline_at", "TEXT");
  ensureColumn("automation_task_runs", "error_category", "TEXT");
  ensureColumn("automation_task_runs", "retryable", "INTEGER");
  ensureColumn("automation_task_runs", "lease_token", "TEXT");
  ensureColumn("automation_task_runs", "lease_expires_at", "TEXT");
  ensureColumn("push_jobs", "origin_run_id", "TEXT");
  ensureColumn("user_asset_versions", "version_number", "INTEGER NOT NULL DEFAULT 1");
  ensureColumn("user_asset_versions", "parent_version_id", "TEXT");
  ensureColumn("user_asset_versions", "idempotency_fingerprint", "TEXT");
  ensureColumn("user_assets", "folder_id", "TEXT");
  // Asset tags (additive, nullable JSON array of strings), e.g. ["系统模板"].
  ensureColumn("user_assets", "tags", "TEXT");
  // Portal file-retention governance (additive, nullable). Backfill assigns
  // these values; rows left NULL behave as they did before the migration.
  ensureColumn("conversation_artifacts", "origin", "TEXT");
  ensureColumn("conversation_artifacts", "retention_class", "TEXT");
  ensureColumn("conversation_artifacts", "visibility", "TEXT");
  ensureColumn("conversation_artifacts", "expires_at", "TEXT");
  ensureColumn("conversation_artifacts", "deleted_at", "TEXT");
  ensureColumn("conversation_artifacts", "deleted_by", "TEXT");
  ensureColumn("conversation_artifacts", "delete_reason", "TEXT");
  ensureColumn("conversation_artifacts", "trash_relative_path", "TEXT");
  ensureColumn("conversation_artifacts", "purge_at", "TEXT");
  ensureUserAssetLibraryMigration();
  ensureUserAssetFoldersMigration();
  ensureColumn("daily_plans", "user_id", "TEXT NOT NULL DEFAULT 'primary'");
  prepareAgentTracesTable();
  ensureColumn("daily_plans", "instance_id", "TEXT NOT NULL DEFAULT 'invest-agent-primary'");
  ensureColumn("methodology_profiles", "user_id", "TEXT NOT NULL DEFAULT 'primary'");
  ensureColumn("methodology_profiles", "instance_id", "TEXT NOT NULL DEFAULT 'invest-agent-primary'");
  ensureColumn("method_change_candidates", "user_id", "TEXT NOT NULL DEFAULT 'primary'");
  ensureColumn("method_change_candidates", "instance_id", "TEXT NOT NULL DEFAULT 'invest-agent-primary'");
  ensureColumn("review_viewpoints", "user_id", "TEXT NOT NULL DEFAULT 'primary'");
  ensureColumn("review_viewpoints", "instance_id", "TEXT NOT NULL DEFAULT 'invest-agent-primary'");
  ensureColumn("review_viewpoints", "resolution", "TEXT");
  ensureColumn("review_viewpoints", "resolved_at", "TEXT");
  ensureColumn("trade_actions", "user_id", "TEXT NOT NULL DEFAULT 'primary'");
  ensureColumn("trade_actions", "instance_id", "TEXT NOT NULL DEFAULT 'invest-agent-primary'");
  ensureColumn("codex_acp_traces", "user_id", "TEXT NOT NULL DEFAULT 'primary'");
  ensureColumn("codex_acp_traces", "project_id", "TEXT NOT NULL DEFAULT 'invest-agent'");
  ensureColumn("codex_acp_traces", "instance_id", "TEXT NOT NULL DEFAULT 'invest-agent-primary'");
  ensureColumn("codex_acp_traces", "sandbox_token_id", "TEXT");
  ensureColumn("codex_acp_traces", "sandbox_permissions", "TEXT");
  ensureColumn("codex_acp_traces", "acp_backend", "TEXT");
  ensureColumn("codex_acp_traces", "acp_model", "TEXT");
  ensureColumn("codex_acp_traces", "mcp_manifest", "TEXT");
  ensureColumn("codex_acp_traces", "tool_calls", "TEXT");
  ensureColumn("codex_acp_traces", "prompt_chars", "INTEGER");
  ensureColumn("codex_acp_traces", "reply_chars", "INTEGER");
  ensureColumn("codex_acp_traces", "input_tokens", "INTEGER");
  ensureColumn("codex_acp_traces", "output_tokens", "INTEGER");
  ensureColumn("codex_acp_traces", "thought_tokens", "INTEGER");
  ensureColumn("codex_acp_traces", "cached_read_tokens", "INTEGER");
  ensureColumn("codex_acp_traces", "cached_write_tokens", "INTEGER");
  ensureColumn("codex_acp_traces", "total_tokens", "INTEGER");
  ensureColumn("codex_acp_traces", "context_window_used", "INTEGER");
  ensureColumn("codex_acp_traces", "context_window_size", "INTEGER");
  ensureColumn("codex_acp_traces", "cost_amount", "REAL");
  ensureColumn("codex_acp_traces", "cost_currency", "TEXT");
  ensureColumn("codex_acp_traces", "usage_source", "TEXT");
  ensureColumn("codex_acp_traces", "usage_raw", "TEXT");
  ensureColumn("agent_traces", "user_id", "TEXT NOT NULL DEFAULT 'primary'");
  ensureColumn("agent_traces", "trace_id", "TEXT");
  ensureColumn("agent_traces", "first_token_ms", "INTEGER");
  ensureColumn("agent_traces", "run_id", "TEXT");
  ensureColumn("agent_traces", "task_id", "TEXT");
  ensureColumn("agent_traces", "project_id", "TEXT NOT NULL DEFAULT 'invest-agent'");
  ensureColumn("agent_traces", "instance_id", "TEXT NOT NULL DEFAULT 'invest-agent-primary'");
  ensureColumn("agent_traces", "sandbox_token_id", "TEXT");
  ensureColumn("agent_traces", "sandbox_permissions", "TEXT");
  ensureColumn("agent_traces", "agent_backend", "TEXT");
  ensureColumn("agent_traces", "agent_model", "TEXT");
  ensureColumn("agent_traces", "model_source", "TEXT");
  ensureColumn("agent_traces", "tool_manifest", "TEXT");
  ensureColumn("agent_traces", "tool_calls", "TEXT");
  ensureColumn("agent_traces", "prompt_chars", "INTEGER");
  ensureColumn("agent_traces", "reply_chars", "INTEGER");
  ensureColumn("agent_traces", "input_tokens", "INTEGER");
  ensureColumn("agent_traces", "output_tokens", "INTEGER");
  ensureColumn("agent_traces", "thought_tokens", "INTEGER");
  ensureColumn("agent_traces", "cached_read_tokens", "INTEGER");
  ensureColumn("agent_traces", "cached_write_tokens", "INTEGER");
  ensureColumn("agent_traces", "total_tokens", "INTEGER");
  ensureColumn("agent_traces", "context_window_used", "INTEGER");
  ensureColumn("agent_traces", "context_window_size", "INTEGER");
  ensureColumn("agent_traces", "cost_amount", "REAL");
  ensureColumn("agent_traces", "cost_currency", "TEXT");
  ensureColumn("agent_traces", "usage_source", "TEXT");
  ensureColumn("agent_traces", "usage_raw", "TEXT");
  ensureColumn("external_mcp_tool_calls", "run_id", "TEXT");
  ensureColumn("sandbox_audit_logs", "project_id", "TEXT NOT NULL DEFAULT 'invest-agent'");
  ensureColumn("sandbox_audit_logs", "instance_id", "TEXT NOT NULL DEFAULT 'invest-agent-primary'");
  // WP3 run-diagnostic chain: explicit trace correlation for service-tool audits.
  ensureColumn("sandbox_audit_logs", "trace_id", "TEXT");
  ensureColumn("pending_sandbox_confirmations", "project_id", "TEXT NOT NULL DEFAULT 'invest-agent'");
  ensureColumn("pending_sandbox_confirmations", "instance_id", "TEXT NOT NULL DEFAULT 'invest-agent-primary'");
  ensureColumn("onboarding_drafts", "project_id", "TEXT NOT NULL DEFAULT 'invest-agent'");
  ensureColumn("onboarding_drafts", "handoff_message_id", "TEXT");
  ensureColumn("conversation_tasks", "project_id", "TEXT NOT NULL DEFAULT 'invest-agent'");
  ensureColumn("conversation_attachments", "project_id", "TEXT NOT NULL DEFAULT 'invest-agent'");
  ensureColumn("conversation_tasks", "instance_id", "TEXT NOT NULL DEFAULT 'invest-agent-primary'");
  ensureColumn("channel_identities", "welcomed_at", "TEXT");
  ensureColumn("push_jobs", "project_id", "TEXT NOT NULL DEFAULT 'invest-agent'");
  ensureColumn("push_jobs", "instance_id", "TEXT NOT NULL DEFAULT 'invest-agent-primary'");
  ensureColumn("push_jobs", "idempotency_key", "TEXT");
  ensureColumn("push_jobs", "message_kind", "TEXT");
  ensureColumn("push_jobs", "expires_at", "TEXT");
  ensureColumn("push_jobs", "origin_task_key", "TEXT");
  ensureColumn("push_jobs", "retry_policy", "TEXT");
  ensureColumn("push_jobs", "terminal_reason", "TEXT");
  ensureColumn("weixin_delivery_attempts", "external_account_id", "TEXT");
  ensureColumn("market_watch_snapshots", "trading_date", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("scheduled_task_runs", "project_id", "TEXT NOT NULL DEFAULT 'invest-agent'");
  ensureColumn("scheduled_task_runs", "instance_id", "TEXT NOT NULL DEFAULT 'invest-agent-primary'");
  ensureColumn("scheduled_task_runs", "push_job_id", "TEXT");
  ensureColumn("scheduled_task_runs", "attempts", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn("scheduled_task_runs", "max_attempts", "INTEGER NOT NULL DEFAULT 1");
  ensureColumn("scheduled_task_runs", "next_retry_at", "TEXT");
  ensureColumn("scheduled_task_runs", "lease_expires_at", "TEXT");
  ensureColumn("scheduled_task_runs", "expires_at", "TEXT");
  ensureColumn("scheduled_task_runs", "error_class", "TEXT");
  ensureColumn("scheduled_task_runs", "artifact_ref", "TEXT");
  ensureColumn("indicator_results", "user_id", "TEXT NOT NULL DEFAULT 'primary'");
  ensureColumn("indicator_results", "instance_id", "TEXT NOT NULL DEFAULT 'invest-agent-primary'");
  ensureColumn("stock_plans", "watch_conditions", "TEXT");
  ensureColumn("stock_plans", "linked_alert_rule_ids", "TEXT");
  ensureColumn("stock_plans", "plan_type", "TEXT NOT NULL DEFAULT 'manual'");
  ensureColumn("stock_plans", "strategy_key", "TEXT");
  ensureColumn("push_jobs", "sent_chunks", "INTEGER");
  dropColumnIfExists("portfolio", "quantity");
  backfillHistoricalInstanceAssignments();
  migrateConversationIdempotencyScope();
  stripRetiredInvestmentProfileProjectionKeys();
  backfillOnboardingDraftHandoffs();
  ensureGenericAutomationTaskMigration();
  migrateLegacyAcpTracesToAgentTraces();
  dropLegacyAlertsTable();
  ensureAgentSpaceTables();
  ensureAttentionAndPreferenceTables();
  ensureAttentionTriageColumns();
  ensureNotificationPreferenceDeliveryMode();
  sqlite.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_platform_users_username ON platform_users(username);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_platform_roles_name ON platform_roles(name);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_platform_user_roles_user_role ON platform_user_roles(platform_user_id, role_id);
    CREATE INDEX IF NOT EXISTS idx_platform_sessions_user_expiry ON platform_sessions(platform_user_id, expires_at);
    CREATE INDEX IF NOT EXISTS idx_platform_sessions_expiry ON platform_sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_platform_login_events_username_time ON platform_login_events(username, created_at);
    CREATE INDEX IF NOT EXISTS idx_platform_admin_audit_time ON platform_admin_audit_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_platform_admin_audit_actor_time ON platform_admin_audit_logs(platform_user_id, created_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_channel_accounts_unique ON channel_accounts(channel, backend, external_account_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_channel_identities_unique ON channel_identities(channel, external_user_id);
    CREATE INDEX IF NOT EXISTS idx_ai_instances_project_owner ON ai_instances(project_id, owner_user_id, status);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_channel_identity_instances_default ON channel_identity_instances(channel_identity_id, project_id, is_default);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_methodology_profiles_scope ON methodology_profiles(user_id, instance_id);
    CREATE INDEX IF NOT EXISTS idx_mastra_project_profiles_source
      ON mastra_project_profiles(user_id, project_id, instance_id, source_checksum);
    CREATE INDEX IF NOT EXISTS idx_mastra_portfolio_states_source
      ON mastra_portfolio_states(user_id, project_id, instance_id, source_checksum);
    CREATE INDEX IF NOT EXISTS idx_mastra_runtime_preferences_source
      ON mastra_runtime_preferences(user_id, project_id, instance_id, source_revision);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_mastra_review_memory_scope_key
      ON mastra_review_memory_records(user_id, project_id, instance_id, record_type, business_key);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_mastra_workspace_asset_scope_path
      ON mastra_workspace_asset_records(user_id, project_id, instance_id, source_path, checksum);
    CREATE INDEX IF NOT EXISTS idx_method_change_candidates_scope_status ON method_change_candidates(user_id, instance_id, status, created_at);
    CREATE INDEX IF NOT EXISTS idx_watchlist_user_stock ON watchlist(user_id, stock_code);
    CREATE INDEX IF NOT EXISTS idx_watchlist_instance_user_stock ON watchlist(instance_id, user_id, stock_code);
    CREATE INDEX IF NOT EXISTS idx_portfolio_user_status ON portfolio(user_id, status);
    CREATE INDEX IF NOT EXISTS idx_portfolio_user_stock_open ON portfolio(user_id, stock_code, sell_date);
    CREATE INDEX IF NOT EXISTS idx_portfolio_instance_user_status ON portfolio(instance_id, user_id, status);
    CREATE INDEX IF NOT EXISTS idx_stock_plans_user_stock ON stock_plans(user_id, stock_code);
    CREATE INDEX IF NOT EXISTS idx_stock_plans_instance_user_stock ON stock_plans(instance_id, user_id, stock_code);
    CREATE INDEX IF NOT EXISTS idx_daily_plans_date ON daily_plans(plan_date);
    CREATE INDEX IF NOT EXISTS idx_daily_plans_user_date ON daily_plans(user_id, plan_date);
    CREATE INDEX IF NOT EXISTS idx_daily_plans_instance_user_date ON daily_plans(instance_id, user_id, plan_date);
    CREATE INDEX IF NOT EXISTS idx_review_viewpoints_scope_status ON review_viewpoints(instance_id, user_id, status, expected_review_date);
    CREATE INDEX IF NOT EXISTS idx_review_viewpoints_scope_source ON review_viewpoints(instance_id, user_id, source_date);
    CREATE INDEX IF NOT EXISTS idx_alert_events_date_code ON alert_events(event_date, stock_code);
    CREATE INDEX IF NOT EXISTS idx_alert_events_user_date_code ON alert_events(user_id, event_date, stock_code);
    CREATE INDEX IF NOT EXISTS idx_alert_events_instance_user_date_code ON alert_events(instance_id, user_id, event_date, stock_code);
    CREATE INDEX IF NOT EXISTS idx_alert_events_signal ON alert_events(signal_key, created_at);
    CREATE INDEX IF NOT EXISTS idx_alert_signal_states_stock ON alert_signal_states(stock_code, active);
    CREATE INDEX IF NOT EXISTS idx_alert_signal_states_user_signal ON alert_signal_states(user_id, signal_key);
    CREATE INDEX IF NOT EXISTS idx_alert_signal_states_instance_user_signal ON alert_signal_states(instance_id, user_id, signal_key);
    CREATE INDEX IF NOT EXISTS idx_agent_traces_user ON agent_traces(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_agent_traces_trace ON agent_traces(trace_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_agent_traces_run ON agent_traces(run_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_codex_acp_traces_conversation ON codex_acp_traces(conversation_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_codex_acp_traces_user_conversation ON codex_acp_traces(user_id, conversation_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_codex_acp_traces_instance ON codex_acp_traces(instance_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_codex_acp_traces_status ON codex_acp_traces(status, created_at);
    CREATE INDEX IF NOT EXISTS idx_agent_traces_conversation ON agent_traces(conversation_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_agent_traces_user_conversation ON agent_traces(user_id, conversation_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_agent_traces_instance ON agent_traces(instance_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_agent_traces_status ON agent_traces(status, created_at);
    CREATE INDEX IF NOT EXISTS idx_external_mcp_tool_calls_scope ON external_mcp_tool_calls(user_id, instance_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_external_mcp_tool_calls_server_tool ON external_mcp_tool_calls(server_id, tool_name, created_at);
    CREATE INDEX IF NOT EXISTS idx_external_mcp_tool_calls_run ON external_mcp_tool_calls(run_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_conversation_sessions_scope_time ON conversation_sessions(instance_id, user_id, updated_at);
    CREATE INDEX IF NOT EXISTS idx_conversation_sessions_channel_time ON conversation_sessions(channel, updated_at);
    CREATE INDEX IF NOT EXISTS idx_conversation_messages_conversation_time ON conversation_messages(conversation_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_conversation_messages_scope_time ON conversation_messages(instance_id, user_id, created_at);
    -- Confirmation-bound write tools look up the latest user-role message by
    -- scope; without role in the index every lookup back-filters assistant rows.
    CREATE INDEX IF NOT EXISTS idx_conversation_messages_scope_role_time ON conversation_messages(instance_id, user_id, role, created_at);
    CREATE INDEX IF NOT EXISTS idx_conversation_task_runs_status_deadline ON conversation_task_runs(status, execution_deadline_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_conversation_messages_idempotency ON conversation_messages(user_id, instance_id, conversation_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_conversation_tasks_scope_status ON conversation_tasks(instance_id, user_id, conversation_id, status, created_at);
    CREATE INDEX IF NOT EXISTS idx_indicator_definitions_key ON indicator_definitions(key);
    CREATE INDEX IF NOT EXISTS idx_indicator_results_key_stock_time ON indicator_results(indicator_key, stock_code, data_time);
    CREATE INDEX IF NOT EXISTS idx_indicator_results_user_key_stock_time ON indicator_results(user_id, indicator_key, stock_code, data_time);
    CREATE INDEX IF NOT EXISTS idx_indicator_results_instance_user_key_stock_time ON indicator_results(instance_id, user_id, indicator_key, stock_code, data_time);
    CREATE INDEX IF NOT EXISTS idx_alert_rules_stock_enabled ON alert_rules(stock_code, enabled);
    CREATE INDEX IF NOT EXISTS idx_alert_rules_user_stock_enabled ON alert_rules(user_id, stock_code, enabled);
    CREATE INDEX IF NOT EXISTS idx_alert_rules_instance_user_stock_enabled ON alert_rules(instance_id, user_id, stock_code, enabled);
    CREATE INDEX IF NOT EXISTS idx_alert_rules_indicator ON alert_rules(indicator_key);
    CREATE INDEX IF NOT EXISTS idx_sandbox_audit_logs_user_time ON sandbox_audit_logs(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_sandbox_audit_logs_instance_time ON sandbox_audit_logs(instance_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_sandbox_audit_logs_token ON sandbox_audit_logs(token_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_sandbox_audit_logs_operation ON sandbox_audit_logs(operation, created_at);
    CREATE INDEX IF NOT EXISTS idx_pending_sandbox_confirmations_user_status ON pending_sandbox_confirmations(user_id, status, expires_at);
    CREATE INDEX IF NOT EXISTS idx_pending_sandbox_confirmations_conversation ON pending_sandbox_confirmations(conversation_id, status, created_at);
    CREATE INDEX IF NOT EXISTS idx_onboarding_drafts_scope_status ON onboarding_drafts(user_id, instance_id, status, updated_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_onboarding_drafts_commit_key ON onboarding_drafts(commit_key) WHERE commit_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_onboarding_drafts_handoff ON onboarding_drafts(status, handoff_message_id, queued_at);
    CREATE INDEX IF NOT EXISTS idx_push_jobs_due ON push_jobs(status, next_retry_at);
    CREATE INDEX IF NOT EXISTS idx_push_jobs_user_time ON push_jobs(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_push_jobs_instance_status ON push_jobs(instance_id, status, next_retry_at);
    CREATE INDEX IF NOT EXISTS idx_push_jobs_backend_status ON push_jobs(backend, status, next_retry_at);
    CREATE INDEX IF NOT EXISTS idx_push_jobs_expiry_due ON push_jobs(status, expires_at, next_retry_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_push_jobs_idempotency_key ON push_jobs(idempotency_key) WHERE idempotency_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_weixin_delivery_attempts_scope_time ON weixin_delivery_attempts(instance_id, user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_market_watch_snapshots_scope_time ON market_watch_snapshots(user_id, instance_id, captured_at);
    CREATE INDEX IF NOT EXISTS idx_weixin_delivery_attempts_reason_time ON weixin_delivery_attempts(reason, created_at);
    CREATE INDEX IF NOT EXISTS idx_scheduled_task_runs_scope_time ON scheduled_task_runs(instance_id, user_id, task_type, scheduled_for);
    CREATE INDEX IF NOT EXISTS idx_scheduled_task_runs_status ON scheduled_task_runs(status, scheduled_for);
    CREATE INDEX IF NOT EXISTS idx_scheduled_task_runs_retry_due ON scheduled_task_runs(status, next_retry_at, lease_expires_at);
    CREATE INDEX IF NOT EXISTS idx_conversation_artifacts_scope_message ON conversation_artifacts(user_id, instance_id, conversation_id, message_id);
    CREATE INDEX IF NOT EXISTS idx_conversation_artifacts_turn ON conversation_artifacts(user_id, instance_id, conversation_id, turn_id);
    CREATE INDEX IF NOT EXISTS idx_conversation_artifacts_assistant ON conversation_artifacts(assistant_id, created_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_conversation_artifacts_idempotency_key ON conversation_artifacts(user_id, instance_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_conversation_artifact_events_artifact ON conversation_artifact_events(artifact_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_conversation_artifact_events_scope_time ON conversation_artifact_events(user_id, instance_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_conversation_artifacts_library ON conversation_artifacts(user_id, instance_id, visibility, retention_class, deleted_at, updated_at);
    CREATE INDEX IF NOT EXISTS idx_conversation_artifacts_retention ON conversation_artifacts(retention_class, expires_at, deleted_at);
    CREATE INDEX IF NOT EXISTS idx_conversation_artifacts_purge ON conversation_artifacts(retention_class, purge_at);
    CREATE INDEX IF NOT EXISTS idx_conversation_attachments_scope ON conversation_attachments(user_id, instance_id, conversation_id, message_id);
    CREATE INDEX IF NOT EXISTS idx_conversation_attachments_project_scope ON conversation_attachments(user_id, project_id, instance_id, conversation_id, message_id);
    CREATE INDEX IF NOT EXISTS idx_conversation_attachments_expiry ON conversation_attachments(expires_at, deleted_at);
    CREATE INDEX IF NOT EXISTS idx_conversation_attachments_message ON conversation_attachments(message_id);
    CREATE INDEX IF NOT EXISTS idx_file_lifecycle_events_scope_time ON file_lifecycle_events(user_id, instance_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_file_lifecycle_events_entity ON file_lifecycle_events(entity_type, entity_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_artifact_delete_confirmations_scope ON artifact_delete_confirmations(user_id, instance_id, artifact_id, status);
    CREATE INDEX IF NOT EXISTS idx_artifact_delete_confirmations_expiry ON artifact_delete_confirmations(expires_at, status);
    CREATE INDEX IF NOT EXISTS idx_automation_tasks_scope_status ON automation_tasks(user_id, instance_id, project_id, status, updated_at);
    CREATE INDEX IF NOT EXISTS idx_automation_task_revisions_scope_task ON automation_task_revisions(user_id, instance_id, project_id, task_id, revision);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_automation_task_assets_scope_path ON automation_task_assets(user_id, instance_id, project_id, task_id, asset_role, relative_path);
    CREATE INDEX IF NOT EXISTS idx_automation_task_assets_scope_task ON automation_task_assets(user_id, instance_id, project_id, task_id, updated_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_automation_task_runs_idempotency ON automation_task_runs(task_id, idempotency_key);
    CREATE INDEX IF NOT EXISTS idx_automation_task_runs_scope_time ON automation_task_runs(user_id, instance_id, project_id, task_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_automation_task_runs_status_time ON automation_task_runs(status, scheduled_for, created_at);
    CREATE INDEX IF NOT EXISTS idx_automation_task_runs_task_lease ON automation_task_runs(task_id, status, lease_expires_at, claimed_at);
    CREATE INDEX IF NOT EXISTS idx_automation_task_audit_scope_time ON automation_task_audit_logs(user_id, instance_id, project_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_automation_task_audit_task_time ON automation_task_audit_logs(task_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_user_assets_scope_status_updated ON user_assets(user_id, project_id, instance_id, status, updated_at);
    CREATE INDEX IF NOT EXISTS idx_user_assets_scope_name ON user_assets(user_id, project_id, instance_id, name);
    CREATE INDEX IF NOT EXISTS idx_user_asset_folders_scope_parent ON user_asset_folders(user_id, project_id, instance_id, parent_folder_id, updated_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_user_asset_folders_scope_parent_name
      ON user_asset_folders(user_id, project_id, instance_id, parent_folder_id, name COLLATE NOCASE);
    CREATE INDEX IF NOT EXISTS idx_user_assets_scope_folder ON user_assets(user_id, project_id, instance_id, folder_id, updated_at);
    CREATE INDEX IF NOT EXISTS idx_user_asset_versions_scope_asset_created ON user_asset_versions(user_id, project_id, instance_id, asset_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_user_asset_versions_scope_checksum ON user_asset_versions(user_id, project_id, instance_id, checksum);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_user_asset_versions_scope_idempotency
      ON user_asset_versions(user_id, project_id, instance_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_user_storage_reservations_scope_status
      ON user_storage_reservations(user_id, project_id, instance_id, status, expires_at);
    CREATE INDEX IF NOT EXISTS idx_automation_task_asset_bindings_scope_revision
      ON automation_task_asset_bindings(user_id, project_id, instance_id, revision_id, role);
    CREATE INDEX IF NOT EXISTS idx_automation_task_asset_bindings_scope_asset
      ON automation_task_asset_bindings(user_id, project_id, instance_id, asset_id, role);
  `);
  logger.info("数据库初始化完成");
}

function ensureDefaultUser() {
  const now = new Date().toISOString();
  sqlite
    .prepare(
      `INSERT OR IGNORE INTO users (id, display_name, status, created_at, updated_at)
       VALUES (?, ?, 'active', ?, ?)`
    )
    .run(DEFAULT_USER_ID, "默认测试用户", now, now);
}

function ensureDefaultAiInstance() {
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

function ensurePlatformAuthSeed() {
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

function normalizeRuntimeBackendToCodex() {
  const migrationKey = "runtime_backend_codex_v1";
  if (hasMigration(migrationKey)) return;
  const legacyBackends = ["hermes", "kimi", "claude"];
  const placeholders = legacyBackends.map(() => "?").join(",");

  const transaction = sqlite.transaction(() => {
    sqlite
      .prepare(`UPDATE settings SET value = 'codex' WHERE key = 'acp_backend' AND value IN (${placeholders})`)
      .run(...legacyBackends);
    for (const table of ["ai_instances", "channel_accounts", "push_jobs"]) {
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

function migrateWatchlistForUsers() {
  const columns = tableColumns("watchlist");
  const needsRebuild = !columns.some((c) => c.name === "id") || !columns.some((c) => c.name === "user_id");
  if (!needsRebuild) return;
  const sourceExpr = columns.some((c) => c.name === "source") ? "COALESCE(source, 'manual')" : "'manual'";

  sqlite.exec(`
    ALTER TABLE watchlist RENAME TO watchlist_legacy_user_migration;
    CREATE TABLE watchlist (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL DEFAULT 'primary',
      stock_code TEXT NOT NULL,
      stock_name TEXT NOT NULL,
      added_at TEXT NOT NULL,
      reason TEXT,
      source TEXT NOT NULL DEFAULT 'manual',
      UNIQUE(user_id, stock_code)
    );
    INSERT OR IGNORE INTO watchlist (user_id, stock_code, stock_name, added_at, reason, source)
    SELECT 'primary', stock_code, stock_name, added_at, reason, ${sourceExpr}
    FROM watchlist_legacy_user_migration;
    DROP TABLE watchlist_legacy_user_migration;
  `);
  markMigration("watchlist_user_scope_v1");
}

function migrateStockPlansForUsers() {
  const columns = tableColumns("stock_plans");
  const needsRebuild = !columns.some((c) => c.name === "id") || !columns.some((c) => c.name === "user_id");
  if (!needsRebuild) return;
  const watchConditionsExpr = columns.some((c) => c.name === "watch_conditions") ? "watch_conditions" : "NULL";
  const linkedAlertRuleIdsExpr = columns.some((c) => c.name === "linked_alert_rule_ids") ? "linked_alert_rule_ids" : "NULL";
  const planTypeExpr = columns.some((c) => c.name === "plan_type") ? "COALESCE(plan_type, 'manual')" : "'manual'";

  sqlite.exec(`
    ALTER TABLE stock_plans RENAME TO stock_plans_legacy_user_migration;
    CREATE TABLE stock_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL DEFAULT 'primary',
      stock_code TEXT NOT NULL,
      stock_name TEXT NOT NULL,
      support REAL,
      resistance REAL,
      target_price REAL,
      stop_loss REAL,
      notes TEXT,
      watch_conditions TEXT,
      linked_alert_rule_ids TEXT,
      plan_type TEXT NOT NULL DEFAULT 'manual',
      updated_at TEXT NOT NULL,
      UNIQUE(user_id, stock_code)
    );
    INSERT OR IGNORE INTO stock_plans (
      user_id, stock_code, stock_name, support, resistance, target_price, stop_loss,
      notes, watch_conditions, linked_alert_rule_ids, plan_type, updated_at
    )
    SELECT
      'primary', stock_code, stock_name, support, resistance, target_price, stop_loss,
      notes,
      ${watchConditionsExpr},
      ${linkedAlertRuleIdsExpr},
      ${planTypeExpr},
      updated_at
    FROM stock_plans_legacy_user_migration;
    DROP TABLE stock_plans_legacy_user_migration;
  `);
  markMigration("stock_plans_user_scope_v1");
}

function migrateAlertSignalStatesForUsers() {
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

function migrateConversationIdempotencyScope() {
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

/** Records the persisted ACP handoff for queued drafts created before the marker existed. */
function backfillOnboardingDraftHandoffs() {
  const migrationKey = "onboarding_draft_handoff_message_v1";
  if (hasMigration(migrationKey)) return;
  const rows = sqlite.prepare(`
    SELECT id, user_id AS userId, instance_id AS instanceId, conversation_id AS conversationId, queued_at AS queuedAt
    FROM onboarding_drafts
    WHERE status = 'queued' AND handoff_message_id IS NULL AND queued_at IS NOT NULL
  `).all() as Array<{ id: string; userId: string; instanceId: string; conversationId: string; queuedAt: string }>;
  const findMessage = sqlite.prepare(`
    SELECT message_id AS messageId FROM conversation_messages
    WHERE user_id = ? AND instance_id = ? AND conversation_id = ? AND role = 'assistant' AND created_at > ?
    ORDER BY created_at ASC LIMIT 1
  `);
  const mark = sqlite.prepare(`
    UPDATE onboarding_drafts SET handoff_message_id = ?, updated_at = ?
    WHERE id = ? AND status = 'queued' AND handoff_message_id IS NULL
  `);
  const now = new Date().toISOString();
  sqlite.transaction(() => {
    for (const row of rows) {
      const message = findMessage.get(row.userId, row.instanceId, row.conversationId, row.queuedAt) as { messageId: string } | undefined;
      if (message) mark.run(message.messageId, now, row.id);
    }
    markMigration(migrationKey);
  })();
}

function migrateWatchlistForInstances() {
  const columns = tableColumns("watchlist");
  if (!columns.some((c) => c.name === "instance_id")) {
    sqlite.exec(`ALTER TABLE watchlist ADD COLUMN instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary'`);
  }
  const indexes = indexList("watchlist");
  const hasInstanceUnique = indexes.some((idx) => idx.unique && indexColumns(idx.name).join(",") === "user_id,instance_id,stock_code");
  if (hasInstanceUnique) {
    backfillInstanceIds("watchlist");
    return;
  }
  sqlite.exec(`
    ALTER TABLE watchlist RENAME TO watchlist_legacy_instance_migration;
    CREATE TABLE watchlist (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL DEFAULT 'primary',
      instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary',
      stock_code TEXT NOT NULL,
      stock_name TEXT NOT NULL,
      added_at TEXT NOT NULL,
      reason TEXT,
      source TEXT NOT NULL DEFAULT 'manual',
      UNIQUE(user_id, instance_id, stock_code)
    );
    INSERT OR IGNORE INTO watchlist (id, user_id, instance_id, stock_code, stock_name, added_at, reason, source)
    SELECT id, user_id, instance_id, stock_code, stock_name, added_at, reason, source
    FROM watchlist_legacy_instance_migration;
    DROP TABLE watchlist_legacy_instance_migration;
  `);
  backfillInstanceIds("watchlist");
  markMigration("watchlist_instance_scope_v1");
}

function migrateStockPlansForInstances() {
  const columns = tableColumns("stock_plans");
  if (!columns.some((c) => c.name === "instance_id")) {
    sqlite.exec(`ALTER TABLE stock_plans ADD COLUMN instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary'`);
  }
  const indexes = indexList("stock_plans");
  const hasInstanceUnique = indexes.some((idx) => idx.unique && indexColumns(idx.name).join(",") === "user_id,instance_id,stock_code");
  if (hasInstanceUnique) {
    backfillInstanceIds("stock_plans");
    return;
  }
  sqlite.exec(`
    ALTER TABLE stock_plans RENAME TO stock_plans_legacy_instance_migration;
    CREATE TABLE stock_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL DEFAULT 'primary',
      instance_id TEXT NOT NULL DEFAULT 'invest-agent-primary',
      stock_code TEXT NOT NULL,
      stock_name TEXT NOT NULL,
      support REAL,
      resistance REAL,
      target_price REAL,
      stop_loss REAL,
      notes TEXT,
      watch_conditions TEXT,
      linked_alert_rule_ids TEXT,
      plan_type TEXT NOT NULL DEFAULT 'manual',
      updated_at TEXT NOT NULL,
      UNIQUE(user_id, instance_id, stock_code)
    );
    INSERT OR IGNORE INTO stock_plans (
      id, user_id, instance_id, stock_code, stock_name, support, resistance, target_price, stop_loss,
      notes, watch_conditions, linked_alert_rule_ids, plan_type, updated_at
    )
    SELECT
      id, user_id, instance_id, stock_code, stock_name, support, resistance, target_price, stop_loss,
      notes, watch_conditions, linked_alert_rule_ids, plan_type, updated_at
    FROM stock_plans_legacy_instance_migration;
    DROP TABLE stock_plans_legacy_instance_migration;
  `);
  backfillInstanceIds("stock_plans");
  markMigration("stock_plans_instance_scope_v1");
}

function migrateAlertSignalStatesForInstances() {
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

function backfillHistoricalInstanceAssignments() {
  const migrationKey = "historical_instance_assignment_v1";
  if (hasMigration(migrationKey)) return;

  const scopedTables = [
    "watchlist",
    "portfolio",
    "alert_rules",
    "stock_plans",
    "chat_history",
    "daily_plans",
    "alert_events",
    "alert_signal_states",
    "trade_actions",
    "codex_acp_traces",
    "sandbox_audit_logs",
    "pending_sandbox_confirmations",
    "push_jobs",
    "indicator_results",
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

function hasMigration(key: string) {
  const row = sqlite.prepare("SELECT key FROM schema_migrations WHERE key = ?").get(key);
  return Boolean(row);
}

function markMigration(key: string) {
  sqlite
    .prepare("INSERT OR REPLACE INTO schema_migrations (key, applied_at) VALUES (?, ?)")
    .run(key, new Date().toISOString());
}

function ensureUserAssetLibraryMigration() {
  const migrationKey = "user_asset_library_v1";
  if (hasMigration(migrationKey)) return;
  // The tables are created additively above. This is only an operator-visible
  // checkpoint; it does not rewrite existing rows or files.
  markMigration(migrationKey);
}

function ensureUserAssetFoldersMigration() {
  const migrationKey = "user_asset_folders_v1";
  if (hasMigration(migrationKey)) return;
  // Folder ownership is additive. Existing assets retain NULL folder_id and
  // therefore remain in the virtual root folder.
  markMigration(migrationKey);
}

function ensureGenericAutomationTaskMigration() {
  const migrationKey = "automation_generic_tasks_v1";
  if (hasMigration(migrationKey)) return;
  // Generic revision columns are additive. Existing CSV/XLSX revisions keep
  // their legacy source/working fields and remain readable by old callers.
  markMigration(migrationKey);
}

/**
 * W1（docs/agent-space-execution/W1-domain-contracts.md，v3 总纲 §5）：Agent
 * 空间对象域。全部为增量新表，不复制既有业务事实——Method/Skill 内容以
 * user_asset 版本为底座只存引用；Task 快照只存装配引用；T-524 状态对象
 * 优先引用 trace/message/run/delivery。用户域对象强制 user/project/instance
 * scope；系统域（domain='system'）scope 列为 NULL 与用户域物理分域。
 * 注意：DROP 本域表只用于隔离测试夹具重置；真实数据恢复走验证备份或
 * 定向前向修复（W1-delivery.md §6），不得当作通用回滚。
 */
function ensureAgentSpaceTables() {
  const migrationKey = "agent_space_v1";
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS agent_space_audit_logs (
      audit_id TEXT PRIMARY KEY,
      domain TEXT NOT NULL DEFAULT 'user',
      user_id TEXT, project_id TEXT, instance_id TEXT,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      object_type TEXT NOT NULL, object_id TEXT NOT NULL,
      from_status TEXT, to_status TEXT,
      detail_json TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_space_audit_object
      ON agent_space_audit_logs(object_type, object_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_agent_space_audit_scope
      ON agent_space_audit_logs(user_id, project_id, instance_id, created_at);

    CREATE TABLE IF NOT EXISTS agent_space_methods (
      method_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL, project_id TEXT NOT NULL, instance_id TEXT NOT NULL,
      name TEXT NOT NULL, description TEXT,
      status TEXT NOT NULL DEFAULT 'draft',
      kind TEXT NOT NULL DEFAULT 'strategy',
      current_version_id TEXT,
      idempotency_key TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(user_id, project_id, instance_id, name)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_space_method_idem
      ON agent_space_methods(user_id, project_id, instance_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL;

    CREATE TABLE IF NOT EXISTS agent_space_method_versions (
      version_id TEXT PRIMARY KEY,
      method_id TEXT NOT NULL,
      user_id TEXT NOT NULL, project_id TEXT NOT NULL, instance_id TEXT NOT NULL,
      version_number INTEGER NOT NULL,
      content_ref_type TEXT NOT NULL DEFAULT 'user_asset_version',
      asset_id TEXT, asset_version_id TEXT,
      content_checksum TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      origin TEXT NOT NULL DEFAULT 'user',
      adoption_note TEXT,
      adoption_constraints TEXT,
      approved_by TEXT, approved_at TEXT, approval_ref TEXT,
      supersedes_version_id TEXT,
      idempotency_key TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(method_id, version_number)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_space_method_version_idem
      ON agent_space_method_versions(user_id, project_id, instance_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_agent_space_method_versions_method
      ON agent_space_method_versions(method_id, version_number);

    CREATE TABLE IF NOT EXISTS agent_space_skills (
      skill_id TEXT PRIMARY KEY,
      domain TEXT NOT NULL,
      user_id TEXT, project_id TEXT, instance_id TEXT,
      slug TEXT NOT NULL, name TEXT NOT NULL, description TEXT,
      status TEXT NOT NULL DEFAULT 'draft',
      is_core INTEGER NOT NULL DEFAULT 0,
      current_private_version_id TEXT,
      derived_from_release_id TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(domain, user_id, project_id, instance_id, slug)
    );

    CREATE TABLE IF NOT EXISTS agent_space_skill_versions (
      version_id TEXT PRIMARY KEY,
      skill_id TEXT NOT NULL,
      domain TEXT NOT NULL,
      user_id TEXT, project_id TEXT, instance_id TEXT,
      version_number INTEGER NOT NULL,
      content_ref_type TEXT NOT NULL,
      asset_id TEXT, asset_version_id TEXT, system_template_path TEXT,
      content_checksum TEXT NOT NULL,
      origin TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      approved_by TEXT, approved_at TEXT, approval_ref TEXT,
      supersedes_version_id TEXT,
      derived_from_version_id TEXT,
      idempotency_key TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(skill_id, version_number)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_space_skill_version_idem
      ON agent_space_skill_versions(user_id, project_id, instance_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL;

    CREATE TABLE IF NOT EXISTS agent_space_skill_releases (
      release_id TEXT PRIMARY KEY,
      skill_id TEXT NOT NULL,
      domain TEXT NOT NULL,
      user_id TEXT, project_id TEXT, instance_id TEXT,
      release_version TEXT NOT NULL,
      version_id TEXT NOT NULL,
      content_ref_type TEXT NOT NULL,
      content_checksum TEXT NOT NULL,
      visibility TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'published',
      is_default INTEGER NOT NULL DEFAULT 0,
      published_by TEXT, published_at TEXT NOT NULL,
      idempotency_key TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(skill_id, release_version)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_space_release_idem
      ON agent_space_skill_releases(user_id, project_id, instance_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_agent_space_release_visibility
      ON agent_space_skill_releases(visibility, status, created_at);

    CREATE TABLE IF NOT EXISTS agent_space_agents (
      agent_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL, project_id TEXT NOT NULL, instance_id TEXT NOT NULL,
      name TEXT NOT NULL, description TEXT,
      status TEXT NOT NULL DEFAULT 'draft',
      idempotency_key TEXT,
      default_manifest_applied_at TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(user_id, project_id, instance_id, name)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_space_agent_idem
      ON agent_space_agents(user_id, project_id, instance_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL;

    CREATE TABLE IF NOT EXISTS agent_space_agent_skill_installations (
      installation_id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      user_id TEXT NOT NULL, project_id TEXT NOT NULL, instance_id TEXT NOT NULL,
      skill_id TEXT NOT NULL,
      source TEXT NOT NULL,
      release_id TEXT, release_version TEXT,
      version_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'installed',
      installed_by TEXT, installed_at TEXT NOT NULL,
      approval_ref TEXT,
      idempotency_key TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_space_install_agent_skill
      ON agent_space_agent_skill_installations(agent_id, skill_id, created_at);

    CREATE TABLE IF NOT EXISTS agent_space_agent_method_bindings (
      binding_id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      user_id TEXT NOT NULL, project_id TEXT NOT NULL, instance_id TEXT NOT NULL,
      method_id TEXT NOT NULL,
      version_policy TEXT NOT NULL,
      pinned_version_id TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(agent_id, method_id)
    );

    CREATE TABLE IF NOT EXISTS agent_space_agent_asset_grants (
      grant_id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      user_id TEXT NOT NULL, project_id TEXT NOT NULL, instance_id TEXT NOT NULL,
      asset_id TEXT NOT NULL,
      permission TEXT NOT NULL DEFAULT 'read',
      granted_by TEXT, granted_at TEXT NOT NULL,
      expires_at TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      idempotency_key TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(agent_id, asset_id)
    );

    CREATE TABLE IF NOT EXISTS agent_space_task_dependencies (
      dependency_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      user_id TEXT NOT NULL, project_id TEXT NOT NULL, instance_id TEXT NOT NULL,
      agent_id TEXT,
      kind TEXT NOT NULL,
      ref_id TEXT NOT NULL,
      version_policy TEXT NOT NULL,
      pinned_version_id TEXT,
      metadata_json TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(task_id, kind, ref_id)
    );

    CREATE TABLE IF NOT EXISTS agent_space_task_run_snapshots (
      snapshot_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      user_id TEXT NOT NULL, project_id TEXT NOT NULL, instance_id TEXT NOT NULL,
      agent_id TEXT,
      assembly_json TEXT NOT NULL,
      assembly_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(run_id)
    );

    CREATE TABLE IF NOT EXISTS agent_space_facts (
      fact_id TEXT PRIMARY KEY,
      domain TEXT NOT NULL DEFAULT 'user',
      user_id TEXT, project_id TEXT, instance_id TEXT,
      event_type TEXT NOT NULL,
      source_type TEXT NOT NULL, source_id TEXT NOT NULL,
      summary_json TEXT,
      occurred_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_space_fact_natural
      ON agent_space_facts(
        COALESCE(user_id, ''), COALESCE(project_id, ''), COALESCE(instance_id, ''),
        event_type, source_id);

    CREATE TABLE IF NOT EXISTS agent_space_lessons (
      lesson_id TEXT PRIMARY KEY,
      domain TEXT NOT NULL DEFAULT 'user',
      user_id TEXT, project_id TEXT, instance_id TEXT,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      evidence_state TEXT NOT NULL DEFAULT 'hypothesis',
      origin TEXT NOT NULL DEFAULT 'agent',
      current_version_id TEXT,
      draft_version_id TEXT,
      owner_kind TEXT, owner_id TEXT,
      approved_by TEXT, approved_at TEXT, approval_ref TEXT,
      expires_at TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_space_lesson_versions (
      version_id TEXT PRIMARY KEY,
      lesson_id TEXT NOT NULL,
      content_json TEXT NOT NULL,
      supersedes_version_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_space_workflows (
      workflow_id TEXT PRIMARY KEY,
      domain TEXT NOT NULL DEFAULT 'user',
      user_id TEXT, project_id TEXT, instance_id TEXT,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      origin TEXT NOT NULL DEFAULT 'agent',
      current_version_id TEXT,
      draft_version_id TEXT,
      owner_kind TEXT, owner_id TEXT,
      approved_by TEXT, approved_at TEXT, approval_ref TEXT,
      expires_at TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_space_workflow_versions (
      version_id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL,
      content_json TEXT NOT NULL,
      supersedes_version_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_space_commitments (
      commitment_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL, project_id TEXT NOT NULL, instance_id TEXT NOT NULL,
      title TEXT NOT NULL,
      content_json TEXT NOT NULL,
      commitment_kind TEXT NOT NULL,
      trigger_json TEXT,
      completion_criteria TEXT,
      executor_type TEXT, executor_task_id TEXT,
      authorization_ref TEXT,
      status TEXT NOT NULL DEFAULT 'proposed',
      version_number INTEGER NOT NULL DEFAULT 1,
      idempotency_key TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_space_commitment_idem
      ON agent_space_commitments(user_id, project_id, instance_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL;

    CREATE TABLE IF NOT EXISTS agent_space_authorizations (
      authorization_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL, project_id TEXT NOT NULL, instance_id TEXT NOT NULL,
      subject_user TEXT NOT NULL,
      operation TEXT NOT NULL,
      object_type TEXT NOT NULL, object_id TEXT NOT NULL,
      version_id TEXT,
      extra_binding_json TEXT,
      source_kind TEXT NOT NULL DEFAULT 'conversation',
      source_ref TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      consumed_at TEXT,
      result_json TEXT,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_space_authz_natural
      ON agent_space_authorizations(
        user_id, project_id, instance_id, operation, object_type, object_id,
        COALESCE(version_id,''), source_ref, COALESCE(extra_binding_json,''));

    CREATE TABLE IF NOT EXISTS agent_space_commitment_fulfillments (
      fulfillment_id TEXT PRIMARY KEY,
      commitment_id TEXT NOT NULL,
      user_id TEXT NOT NULL, project_id TEXT NOT NULL, instance_id TEXT NOT NULL,
      due_at TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      run_id TEXT, result_ref_json TEXT, delivery_ref_json TEXT,
      commitment_version_number INTEGER NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(commitment_id, due_at)
    );

    CREATE TABLE IF NOT EXISTS agent_space_run_basis (
      basis_id TEXT PRIMARY KEY,
      basis_key TEXT NOT NULL UNIQUE,
      domain TEXT NOT NULL DEFAULT 'user',
      user_id TEXT, project_id TEXT, instance_id TEXT,
      agent_id TEXT NOT NULL,
      entry_kind TEXT NOT NULL,
      conversation_id TEXT, task_id TEXT, run_id TEXT,
      request_json TEXT NOT NULL DEFAULT '{}',
      basis_json TEXT NOT NULL,
      injection_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_space_run_outcomes (
      outcome_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      user_id TEXT NOT NULL, project_id TEXT NOT NULL, instance_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      detail_json TEXT,
      idempotency_key TEXT,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_space_run_outcome_idem
      ON agent_space_run_outcomes(user_id, project_id, instance_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL;
  `);
  // W1 返工（验收 R3/R4/R6）增量列与新表：新建表语句已含；
  // ensureColumn 仅为已初始化过的 W1 隔离库幂等补齐。
  ensureColumn("agent_space_method_versions", "adoption_constraints", "TEXT");
  // 2026-10-08 owner 裁决「投资框架 vs 我的策略」两层：framework=整体常驻的
  // 方法论体系（不参与主策略切换）；strategy=用户定义的执行规则（主策略唯一）。
  ensureColumn("agent_space_methods", "kind", "TEXT NOT NULL DEFAULT 'strategy'");
  ensureColumn("agent_space_lessons", "draft_version_id", "TEXT");
  ensureColumn("agent_space_lessons", "owner_kind", "TEXT");
  ensureColumn("agent_space_lessons", "owner_id", "TEXT");
  ensureColumn("agent_space_workflows", "draft_version_id", "TEXT");
  ensureColumn("agent_space_workflows", "owner_kind", "TEXT");
  ensureColumn("agent_space_workflows", "owner_id", "TEXT");
  // R9②：凭证行记录成功操作的稳定结果（幂等回放返回既有结果）。
  ensureColumn("agent_space_authorizations", "result_json", "TEXT");
  // W3：默认发布标记与私有派生血缘（发布不可变 + 派生可追溯）。
  ensureColumn("agent_space_skill_releases", "is_default", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn("agent_space_skills", "derived_from_release_id", "TEXT");
  ensureColumn("agent_space_skills", "is_core", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn("agent_space_skill_versions", "derived_from_version_id", "TEXT");
  // 返工 W3-R2：默认清单是一次性的 Agent 初始化事件，完成后不再自动扩容。
  ensureColumn("agent_space_agents", "default_manifest_applied_at", "TEXT");
  // 返工 W4-R2：run-basis 冻结回放需要请求身份；W4-R1 接线回写实际注入。
  ensureColumn("agent_space_run_basis", "request_json", "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn("agent_space_run_basis", "injection_json", "TEXT");
  markMigration(migrationKey);}

/**
 * T-539：服务拥有的失败告知事实（attention_items）与通知偏好
 * （notification_preferences）。写入只发生在自动化终态钩子；首版不向用户
 * 暴露事项状态机（Portal 只读列表 + resolved 归档展示）。
 */
function ensureAttentionAndPreferenceTables() {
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
function ensureAttentionTriageColumns() {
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
function ensureNotificationPreferenceDeliveryMode() {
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
function stripRetiredInvestmentProfileProjectionKeys() {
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

function prepareAgentTracesTable() {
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

function migrateLegacyAcpTracesToAgentTraces() {
  const migrationKey = "agent_traces_from_codex_acp_v1";
  if (hasMigration(migrationKey) || !hasTable("codex_acp_traces")) return;

  // This preserves existing audit evidence while future writes use the neutral table.
  sqlite.exec(`
    INSERT OR IGNORE INTO agent_traces (
      id, user_id, project_id, instance_id, conversation_id, message_id, channel,
      user_text, prompt_text, reply_text_raw, reply_text_sanitized, mode,
      review_context_summary, sandbox_token_id, sandbox_permissions,
      agent_backend, agent_model, tool_manifest, tool_calls,
      prompt_chars, reply_chars, status, error_message, elapsed_ms,
      input_tokens, output_tokens, thought_tokens, cached_read_tokens,
      cached_write_tokens, total_tokens, context_window_used, context_window_size,
      cost_amount, cost_currency, usage_source, usage_raw, created_at
    )
    SELECT
      id, user_id, project_id, instance_id, conversation_id, message_id, channel,
      user_text, prompt_text, reply_text_raw, reply_text_sanitized, mode,
      review_context_summary, sandbox_token_id, sandbox_permissions,
      acp_backend, acp_model, mcp_manifest, tool_calls,
      prompt_chars, reply_chars, status, error_message, elapsed_ms,
      input_tokens, output_tokens, thought_tokens, cached_read_tokens,
      cached_write_tokens, total_tokens, context_window_used, context_window_size,
      cost_amount, cost_currency, usage_source, usage_raw, created_at
    FROM codex_acp_traces;
  `);
  markMigration(migrationKey);
}

function dropLegacyAlertsTable() {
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

function ensureColumn(table: string, column: string, definition: string) {
  const columns = tableColumns(table);
  if (!columns.some((c) => c.name === column)) {
    sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

/** 回测判断表补 decision_date（QSSE 契约要求判断带决策日）。
 *  只影响用早期骨架建过这张表的本地库——生产库从未有过旧形状。表是 append-only 的，
 *  一次性回填要临时摘掉触发器再装回；valid_to 在旧形状里是 NOT NULL，读写两端把空串视为“持续有效”。 */
function migrateBacktestJudgmentDecisionDate() {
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

function dropColumnIfExists(table: string, column: string) {
  const columns = tableColumns(table);
  if (columns.some((c) => c.name === column)) {
    sqlite.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
    logger.info(`迁移:已删除 ${table}.${column}`);
  }
}

function tableColumns(table: string) {
  return sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
}

function hasTable(table: string) {
  const row = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  return Boolean(row);
}

function hasColumn(table: string, column: string) {
  return tableColumns(table).some((c) => c.name === column);
}

function indexList(table: string) {
  return sqlite.prepare(`PRAGMA index_list(${table})`).all() as Array<{ name: string; unique: number }>;
}

function indexColumns(indexName: string) {
  return sqlite.prepare(`PRAGMA index_info(${indexName})`).all().map((row: any) => row.name as string);
}
