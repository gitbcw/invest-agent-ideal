#!/usr/bin/env node
/* adhoc7：失败 run 逐笔 + 投递 pending 明细 + mg/111/dyk 后半周消息样本 */
const { DatabaseSync } = require('node:sqlite');
const DB = 'data/runtime.db';
const WB = '2026-10-23T16:00:00.000Z', WE = '2026-10-30T12:05:00.000Z';
function q(sql, p = []) { const db = new DatabaseSync(DB, { readOnly: true }); const r = db.prepare(sql).all(...p); db.close(); return r; }

console.log('[FAILED RUNS detail]');
for (const r of q(`SELECT user_id, task_id, origin, status, error_category, error_message, delivery_status,
  datetime(created_at,'+8 hours') t, datetime(updated_at,'+8 hours') ut FROM automation_task_runs
  WHERE created_at >= ? AND created_at < ? AND status <> 'succeeded' ORDER BY created_at`, [WB, WE]))
  console.log(`  ${r.t} ${r.user_id} ${r.task_id} ${r.origin} ${r.status}/${r.error_category} delivery=${r.delivery_status} :: ${String(r.error_message||'').slice(0,140).replace(/\n/g,' ')}`);

console.log('[PENDING DELIVERY detail]');
for (const r of q(`SELECT user_id, task_id, status, delivery_status, datetime(created_at,'+8 hours') t,
  datetime(updated_at,'+8 hours') ut FROM automation_task_runs
  WHERE created_at >= ? AND created_at < ? AND delivery_status = 'pending' ORDER BY created_at`, [WB, WE]))
  console.log(`  ${r.t} ${r.user_id} ${r.task_id} ${r.status} pending since=${r.t} updated=${r.ut}`);

console.log('[MG msgs 10-19..23]');
for (const r of q(`SELECT datetime(created_at,'+8 hours') t, substr(content,1,70) s FROM conversation_messages
  WHERE role='user' AND user_id='mg' AND created_at >= '2026-10-18T16:00:00.000Z' AND created_at < ? ORDER BY created_at`, [WE]))
  console.log(`  ${r.t} :: ${String(r.s).replace(/\n/g,' ')}`);

console.log('[111 msgs all]');
for (const r of q(`SELECT datetime(created_at,'+8 hours') t, substr(content,1,70) s FROM conversation_messages
  WHERE role='user' AND user_id='111' AND created_at >= ? AND created_at < ? ORDER BY created_at`, [WB, WE]))
  console.log(`  ${r.t} :: ${String(r.s).replace(/\n/g,' ')}`);

console.log('[DYK msgs all]');
for (const r of q(`SELECT datetime(created_at,'+8 hours') t, substr(content,1,70) s FROM conversation_messages
  WHERE role='user' AND user_id='dyk' AND created_at >= ? AND created_at < ? ORDER BY created_at`, [WB, WE]))
  console.log(`  ${r.t} :: ${String(r.s).replace(/\n/g,' ')}`);

console.log('[NULL COST traces]');
for (const r of q(`SELECT user_id, agent_model m, status, datetime(created_at,'+8 hours') t FROM agent_traces
  WHERE created_at >= ? AND created_at < ? AND cost_amount IS NULL ORDER BY created_at`, [WB, WE]))
  console.log(`  ${r.t} ${r.user_id} ${r.m} ${r.status}`);

console.log('[GLM HIGH detail]');
for (const r of q(`SELECT user_id, agent_model m, status, substr(COALESCE(user_text,''),1,50) s, datetime(created_at,'+8 hours') t FROM agent_traces
  WHERE created_at >= ? AND created_at < ? AND agent_model='glm-5.3-flash-high'`, [WB, WE]))
  console.log(`  ${r.t} ${r.user_id} ${r.status} :: ${String(r.s).replace(/\n/g,' ')}`);
