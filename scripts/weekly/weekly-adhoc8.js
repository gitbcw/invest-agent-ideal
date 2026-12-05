#!/usr/bin/env node
/* adhoc8：111 delivery=failed 明细 + 通道归属 + 全时积压 + error trace 明细 + 最近 sent 时点 */
const { DatabaseSync } = require('node:sqlite');
const DB = 'data/runtime.db';
const WB = '2026-11-27T16:00:00.000Z', WE = '2026-12-04T12:00:00.000Z';
function q(sql, p = []) { const db = new DatabaseSync(DB, { readOnly: true }); const r = db.prepare(sql).all(...p); db.close(); return r; }

console.log('[CM COLS] ' + q(`PRAGMA table_info(conversation_messages)`).map(c => c.name).join(','));
console.log('[RUN COLS] ' + q(`PRAGMA table_info(automation_task_runs)`).map(c => c.name).join(','));

console.log('[111 DELIVERY FAILED detail]');
for (const r of q(`SELECT task_id, origin, status, error_category, substr(COALESCE(error_message,''),1,160) em, delivery_status,
  datetime(created_at,'+8 hours') t, datetime(updated_at,'+8 hours') ut FROM automation_task_runs
  WHERE user_id='111' AND delivery_status='failed' AND created_at >= ? AND created_at < ? ORDER BY created_at`, [WB, WE]))
  console.log(`  ${r.t} ${r.task_id} ${r.origin} ${r.status}/${r.error_category} :: ${String(r.em).replace(/\n/g,' ')}`);

console.log('[INBOUND CHANNEL by user (window)] ' + JSON.stringify(q(`SELECT user_id, channel, COUNT(*) c FROM conversation_messages
  WHERE role='user' AND created_at >= ? AND created_at < ? GROUP BY user_id, channel`, [WB, WE])));

console.log('[FULLTIME BACKLOG pending/failed] ' + JSON.stringify(q(`SELECT user_id, delivery_status, COUNT(*) c
  FROM automation_task_runs WHERE delivery_status IN ('pending','failed') GROUP BY user_id, delivery_status`)));

console.log('[BACKLOG oldest pending] ');
for (const r of q(`SELECT user_id, task_id, delivery_status, datetime(created_at,'+8 hours') t FROM automation_task_runs
  WHERE delivery_status IN ('pending','failed') ORDER BY created_at LIMIT 6`))
  console.log(`  ${r.t} ${r.user_id} ${r.task_id} ${r.delivery_status}`);

console.log('[LAST SENT per user] ' + JSON.stringify(q(`SELECT user_id, datetime(MAX(updated_at),'+8 hours') t FROM automation_task_runs
  WHERE delivery_status='sent' GROUP BY user_id`)));

console.log('[ERROR TRACES detail]');
for (const r of q(`SELECT user_id, agent_model, substr(COALESCE(user_text,''),1,80) s, substr(COALESCE(error_message,''),1,200) em, datetime(created_at,'+8 hours') t
  FROM agent_traces WHERE created_at >= ? AND created_at < ? AND (cost_amount IS NULL OR status='error') ORDER BY created_at`, [WB, WE]))
  console.log(`  ${r.t} ${r.user_id} ${r.agent_model} :: ${String(r.s).replace(/\n/g,' ')} || ERR: ${String(r.em||'').replace(/\n/g,' ')}`);

console.log('[111 backtest-day runs 12-01] ' + JSON.stringify(q(`SELECT task_id, origin, status, error_category, COUNT(*) c
  FROM automation_task_runs WHERE user_id='111' AND created_at >= '2026-11-30T16:00:00.000Z' AND created_at < '2026-12-01T16:00:00.000Z'
  GROUP BY task_id, origin, status, error_category`)));

console.log('[DYK delivery recent] ');
for (const r of q(`SELECT task_id, delivery_status, datetime(created_at,'+8 hours') t, datetime(updated_at,'+8 hours') ut FROM automation_task_runs
  WHERE user_id='dyk' AND created_at >= ? AND created_at < ? AND delivery_status='sent' ORDER BY updated_at DESC LIMIT 5`, [WB, WE]))
  console.log(`  ${r.t} ${r.task_id} sent updated=${r.ut}`);
