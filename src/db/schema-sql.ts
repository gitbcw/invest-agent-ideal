// 基础库表的 SQL 文本，由 initDb 执行。
// initDb 先执行 BASE_SCHEMA_SQL 建表，随后补列与迁移，最后执行 INDEX_SCHEMA_SQL：
// 这些索引依赖补列之后才存在的列，两段的先后顺序不能调。

export const BASE_SCHEMA_SQL = `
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
  `;

export const INDEX_SCHEMA_SQL = `
    CREATE UNIQUE INDEX IF NOT EXISTS idx_platform_users_username ON platform_users(username);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_platform_roles_name ON platform_roles(name);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_platform_user_roles_user_role ON platform_user_roles(platform_user_id, role_id);
    CREATE INDEX IF NOT EXISTS idx_platform_sessions_user_expiry ON platform_sessions(platform_user_id, expires_at);
    CREATE INDEX IF NOT EXISTS idx_platform_sessions_expiry ON platform_sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_platform_login_events_username_time ON platform_login_events(username, created_at);
    CREATE INDEX IF NOT EXISTS idx_platform_admin_audit_time ON platform_admin_audit_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_platform_admin_audit_actor_time ON platform_admin_audit_logs(platform_user_id, created_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_channel_identities_unique ON channel_identities(channel, external_user_id);
    CREATE INDEX IF NOT EXISTS idx_ai_instances_project_owner ON ai_instances(project_id, owner_user_id, status);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_channel_identity_instances_default ON channel_identity_instances(channel_identity_id, project_id, is_default);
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
    CREATE UNIQUE INDEX IF NOT EXISTS idx_conversation_messages_idempotency ON conversation_messages(user_id, instance_id, conversation_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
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
    CREATE INDEX IF NOT EXISTS idx_push_jobs_due ON push_jobs(status, next_retry_at);
    CREATE INDEX IF NOT EXISTS idx_push_jobs_user_time ON push_jobs(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_push_jobs_instance_status ON push_jobs(instance_id, status, next_retry_at);
    CREATE INDEX IF NOT EXISTS idx_push_jobs_backend_status ON push_jobs(backend, status, next_retry_at);
    CREATE INDEX IF NOT EXISTS idx_push_jobs_expiry_due ON push_jobs(status, expires_at, next_retry_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_push_jobs_idempotency_key ON push_jobs(idempotency_key) WHERE idempotency_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_weixin_delivery_attempts_scope_time ON weixin_delivery_attempts(instance_id, user_id, created_at);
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
  `;
