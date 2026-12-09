/**
 * usage 命令族的模拟数据。
 *
 * 口径对齐真实运行时（src/portal/connector/telemetry.ts）：summary 按北京时间分天、按模型分组；
 * records 按 id 倒序分页，cursor 是上一页最后一条的 id，没有更多时 nextCursor 为 null。
 * 记录相对“现在”生成：近 7 天里留一天完全没有调用，今天只到当前时刻为止，这样“今天 / 近 7 天 / 近 30 天”
 * 三个范围各有不同结果；近 7 天超过 50 条，用来翻页。
 */
import type { MockCommandTable } from "./types";

interface UsageRecord {
  id: number;
  created_at: string;
  model: string | null;
  modelSource: string | null;
  conversationId: string;
  channel: string;
  status: string;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  cost: number | null;
  elapsedMs: number | null;
  firstTokenMs: number | null;
}

/** 一条调用记录的模板：模型、来源、成功与否、输入输出 token。 */
type Template = { model: string | null; source: string | null; ok: boolean; input: number; output: number; cost: number };

const TEMPLATES: Template[] = [
  { model: "gpt-5.6-sol", source: "auto", ok: true, input: 4210, output: 612, cost: 0.0842 },
  { model: "gpt-5.6-sol", source: "auto", ok: true, input: 18340, output: 2210, cost: 0.3105 },
  { model: "deepseek-v4-pro", source: "auto", ok: true, input: 9650, output: 1480, cost: 0.0461 },
  { model: "gpt-5.6-terra", source: "user-selection", ok: true, input: 5300, output: 940, cost: 0.0512 },
  { model: "qwen3.8-flash", source: "auto", ok: true, input: 21400, output: 3100, cost: 0.0127 },
  { model: "gpt-5.6-sol", source: "auto", ok: false, input: 7740, output: 0, cost: 0 },
  // 页面没有登记显示名的模型：原样显示模型 id。
  { model: "glm-9-preview", source: "auto", ok: true, input: 3380, output: 510, cost: 0.0099 },
  // 没有记到模型的调用：模型、token、费用都显示破折号。
  { model: null, source: null, ok: true, input: 0, output: 0, cost: 0 },
  { model: "deepseek-v4-flash", source: "auto", ok: true, input: 12880, output: 1730, cost: 0.0143 },
  { model: "gpt-5.5", source: "user-selection", ok: false, input: 2510, output: 96, cost: 0.0038 },
];

const BEIJING_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" });
const DAY = 24 * 3600 * 1000;

function beijingDay(date: Date): string {
  return BEIJING_DAY.format(date);
}

function record(id: number, createdAt: Date, template: Template): UsageRecord {
  const unmeasured = template.model === null;
  const total = template.input + template.output;
  return {
    id,
    created_at: createdAt.toISOString(),
    model: template.model,
    modelSource: template.source,
    conversationId: `conv_usage_${id}`,
    channel: "web",
    status: template.ok ? "success" : "error",
    inputTokens: unmeasured ? null : template.input,
    outputTokens: unmeasured ? null : template.output,
    totalTokens: unmeasured ? null : total,
    cost: unmeasured ? null : template.cost,
    elapsedMs: template.ok ? 2_400 + (id % 7) * 1_900 : 30_100,
    firstTokenMs: template.ok ? 480 + (id % 5) * 160 : null,
  };
}

/** 近 30 天的调用：每个有调用的日历日 9 条，铺在 00:06–21:40；4 天前、3 天前留空。 */
function seedRecords(): UsageRecord[] {
  const list: UsageRecord[] = [];
  let id = 9000;
  let templateIndex = 0;
  // 第一条放在凌晨：这样“今天”这个范围在一天中的任何时刻都有数据。
  const hours = [0, 9, 11, 14, 14, 19, 19, 21, 21];
  const minutes = [6, 41, 2, 3, 27, 4, 8, 12, 40];
  for (let dayOffset = 29; dayOffset >= 0; dayOffset -= 1) {
    // 这两天没有调用：按天开销图这两天应是没有柱子的基线。
    if (dayOffset === 3 || dayOffset === 4) continue;
    for (let slot = 0; slot < hours.length; slot += 1) {
      const stamp = new Date(Date.now() - dayOffset * DAY);
      stamp.setHours(hours[slot] ?? 0, minutes[slot] ?? 0, id % 60, 0);
      // 今天只算到当前时刻为止，还没到的时段不计。
      if (dayOffset === 0 && stamp.getTime() > Date.now()) continue;
      id += 1;
      list.push(record(id, stamp, TEMPLATES[templateIndex % TEMPLATES.length] ?? TEMPLATES[0]!));
      templateIndex += 1;
    }
  }
  return list;
}

const records = seedRecords();

/** 日期按北京时间解释，结束日包含整天；缺省近 30 天。 */
function range(payload: unknown): { from: number; to: number; fromDay: string; toDay: string } {
  const input = (payload ?? {}) as { from?: string; to?: string };
  const isDay = (value: string | undefined): value is string => /^\d{4}-\d{2}-\d{2}$/.test(value ?? "");
  const fromDay = isDay(input.from) ? input.from : beijingDay(new Date(Date.now() - 29 * DAY));
  const toDay = isDay(input.to) ? input.to : beijingDay(new Date());
  const to = new Date(`${toDay}T00:00:00+08:00`);
  to.setUTCDate(to.getUTCDate() + 1);
  return { from: Date.parse(`${fromDay}T00:00:00+08:00`), to: to.getTime(), fromDay, toDay };
}

function inRange(row: UsageRecord, window: { from: number; to: number }) {
  const time = Date.parse(row.created_at);
  return time >= window.from && time < window.to;
}

export const usageCommands: MockCommandTable = {
  "usage.summary": (payload) => {
    const window = range(payload);
    const rows = records.filter((row) => inRange(row, window));
    const sum = (pick: (row: UsageRecord) => number) => Number(rows.reduce((total, row) => total + pick(row), 0).toFixed(6));
    const byModel = new Map<string, { model: string | null; calls: number; cost: number; tokens: number }>();
    const byDay = new Map<string, { day: string; calls: number; cost: number }>();
    for (const row of rows) {
      const key = row.model ?? "";
      const model = byModel.get(key) ?? { model: row.model, calls: 0, cost: 0, tokens: 0 };
      model.calls += 1;
      model.cost += row.cost ?? 0;
      model.tokens += row.totalTokens ?? 0;
      byModel.set(key, model);
      const day = beijingDay(new Date(row.created_at));
      const bucket = byDay.get(day) ?? { day, calls: 0, cost: 0 };
      bucket.calls += 1;
      bucket.cost += row.cost ?? 0;
      byDay.set(day, bucket);
    }
    return {
      ok: true,
      data: {
        range: { from: window.fromDay, to: window.toDay },
        totals: {
          calls: rows.length,
          tokens: sum((row) => row.totalTokens ?? 0),
          cost: sum((row) => row.cost ?? 0),
          failures: rows.filter((row) => row.status !== "success").length,
        },
        byModel: [...byModel.values()].sort((a, b) => b.cost - a.cost),
        byDay: [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day)),
      },
    };
  },

  "usage.records": (payload) => {
    const window = range(payload);
    const input = (payload ?? {}) as { cursor?: string; limit?: string };
    const cursor = Number(input.cursor);
    const limitRaw = Number(input.limit);
    const limit = Number.isFinite(limitRaw) && limitRaw >= 1 && limitRaw <= 200 ? Math.floor(limitRaw) : 50;
    const beforeId = Number.isFinite(cursor) && cursor > 0 ? cursor : Number.MAX_SAFE_INTEGER;
    const matched = records
      .filter((row) => inRange(row, window) && row.id < beforeId)
      .sort((a, b) => b.id - a.id)
      .slice(0, limit + 1);
    const hasMore = matched.length > limit;
    const items = hasMore ? matched.slice(0, limit) : matched;
    return {
      ok: true,
      data: { items, nextCursor: hasMore ? String(items.at(-1)?.id ?? "") : null },
    };
  },
};
