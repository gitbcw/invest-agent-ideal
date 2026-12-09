/**
 * 复盘模板的样例预览：按模板的契约生成一份确定性的样例结果，再用页面原本的渲染路径展示。
 * 样例只用来回答「用了这个模板，每期会看到什么」：名称与数字都是编的，页面上标明「样例数据」。
 * 生成是契约通用的（表、条目、文本各按形状造数）；每个模板只提供少量种子——对象名和几种措辞。
 */
import type { ReviewColumnSpec, ReviewItem, ReviewMethodGetResult, ReviewPreset, ReviewResultView, ReviewSeries } from "@/lib/protocol";
import { statusSummary, toReviewResultItems, type ReviewRawItem } from "@/lib/review-view";

interface SampleSeed {
  /** 每个表或条目项的对象名；没有的项用通用占位。 */
  entities: Record<string, string[]>;
  /** 条目项里除挂载对象之外那个字段的措辞。 */
  entryTexts: Record<string, string[]>;
  conclusion: string;
}

const HOLDING_NAMES = ["宁德时代", "贵州茅台", "中际旭创", "恒瑞医药", "紫金矿业", "北方华创"];
const INDUSTRY_NAMES = ["传媒", "计算机", "非银金融", "通信", "半导体", "汽车", "医药生物", "煤炭"];

const SEEDS: Record<string, SampleSeed> = {
  "daily-holdings": {
    entities: { holdings: HOLDING_NAMES },
    entryTexts: {
      plans: ["放量突破近 20 日高点后再加一成", "收盘跌破 10 日线且放量则减半", "缩量回踩 20 日线不破则持有", "站上 60 日线后把止损上移到成本位"],
    },
    conclusion: "**样例数据**　今天持仓整体强于大盘：两只放量走强，一只缩量整理，没有需要立刻处理的变化。当前行动状态：继续观察；触发条件是宁德时代放量突破前高，失效条件是收盘跌回 10 日线下方。",
  },
  industry: {
    entities: {
      industries: INDUSTRY_NAMES,
      strong_inflow_companies: ["昆仑万维", "中科曙光", "东方财富", "中兴通讯", "澜起科技", "比亚迪", "恒瑞医药", "中国神华"],
    },
    entryTexts: { risks: ["次日主力净流入维持为正", "5 日主力净流入转正", "涨停家数不减少", "成交额不低于今日"], strong_inflow_companies: [] },
    conclusion: "**样例数据**　今日主线是传媒与计算机，共 8 个行业上榜，资金集中在头部。当前行动状态：继续观察；触发条件是传媒主力净流入连续两日为正，失效条件是明日转为净流出。",
  },
};

/** 文本列的措辞：按列 key 认几个常见的，其余用「列名（样例）」。 */
const TEXT_POOLS: Array<[RegExp, string[]]> = [
  [/judgment/, ["放量走强，趋势延续", "缩量整理，方向未明", "冲高回落，留意支撑", "高位震荡，分歧加大"]],
  [/reason|source/, ["板块催化集中，资金跟随", "消息面平静，随大盘波动", "龙头带动，跟风盘入场"]],
  [/plan/, ["突破前高再考虑加仓", "回落到 10 日线附近评估", "持有观察，不追高", "设定好止损，其余不动"]],
];

const AMPLITUDES: Array<[RegExp, number]> = [[/change|涨跌/, 4], [/rate|换手/, 3], [/ratio|率/, 5], [/_5d/, 40], [/inflow|flow|净流/, 25], [/turnover|amount|成交/, 400], [/count|家数/, 30]];

function seeded(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; };
}

/** 最近 count 个交易日（跳过周末），不含今天之后。 */
function recentTradingDates(count: number, end: Date): string[] {
  const dates: string[] = [];
  const cursor = new Date(end);
  while (dates.length < count) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) dates.unshift(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return dates;
}

function hash(text: string): number {
  let value = 2166136261;
  for (const char of text) value = Math.imul(value ^ char.charCodeAt(0), 16777619);
  return value >>> 0;
}

/** 样例数字：每个对象一条缓慢起伏的基线加小幅波动，画出来像走势而不是噪声。 */
function sampleNumber(column: ReviewColumnSpec, entity: string, dateIndex: number): number {
  const amplitude = AMPLITUDES.find(([pattern]) => pattern.test(column.key))?.[1] ?? 10;
  const random = seeded(hash(`${column.key}|${entity}|${dateIndex}`));
  const phase = (hash(`${column.key}|${entity}`) % 628) / 100;
  const drift = (hash(entity) % 100) / 100 - 0.5;
  return +(amplitude * (0.6 * Math.sin(dateIndex / 2.2 + phase) + 0.3 * drift + 0.25 * (random() - 0.5) * 2)).toFixed(2);
}

function sampleText(column: ReviewColumnSpec, entity: string, date: string): string {
  const pool = TEXT_POOLS.find(([pattern]) => pattern.test(column.key))?.[1];
  const picked = pool ? pool[hash(`${column.key}|${entity}|${date}`) % pool.length] : undefined;
  return picked ?? `${column.label}（样例）`;
}

const PLACEHOLDER_ENTITIES = ["示例对象一", "示例对象二", "示例对象三", "示例对象四"];

export function sampleEntities(seed: SampleSeed, itemId: string): string[] {
  return seed.entities[itemId] ?? PLACEHOLDER_ENTITIES;
}

function sampleCell(column: ReviewColumnSpec, name: string, date: string, dateIndex: number): unknown {
  if (column.type === "number") return sampleNumber(column, name, dateIndex);
  return sampleText(column, name, date);
}

/** 一个表在一期的行：根表每个对象一行；从属表给前三个父对象各配两个子对象。 */
function sampleRows(item: ReviewItem, seed: SampleSeed, date: string, dateIndex: number, parents?: string[]): ReviewRawItem["rows"] {
  const table = item.table!;
  const [ownKey, childKey] = table.entityKey;
  const names = childKey ? (parents ?? sampleEntities(seed, item.itemId)).slice(0, 3).flatMap((parent) => [1, 2].map((n) => `${parent}标的${n}`)) : sampleEntities(seed, item.itemId);
  const parentOf = (name: string) => childKey ? name.replace(/标的\d$/, "") : name;
  return names.map((name, index) => Object.fromEntries(table.columns.map((column) => [
    column.key,
    column.key === table.dateKey ? date
      : column.key === "kind" ? (index % 2 ? "自选" : "持仓")
      : column.key === ownKey ? parentOf(name)
      : column.key === childKey ? name
      : sampleCell(column, name, date, dateIndex),
  ])));
}

/** 一份样例结果：每个根表 12 个交易日；条目按日期累积（旧的已判定，最近两天待验证）。 */
export function buildSamplePeriods(preset: ReviewPreset): Array<{ periodKey: string; items: ReviewRawItem[] }> {
  const seed = SEEDS[preset.presetId] ?? { entities: {}, entryTexts: {}, conclusion: "这是模板的样例结论。当前行动状态：继续观察。" };
  const contract = preset.contract;
  const dates = recentTradingDates(12, new Date("2026-12-04T00:00:00Z"));
  // 每个日期时点已经出现的条目：条目带首次出现的日期，之后的每一期都带着它。
  const entriesByItem = new Map<string, ReviewRawItem["entries"]>();
  return dates.map((date) => {
    const parentsByItem = new Map<string, string[]>();
    const items = contract.items.map((item): ReviewRawItem => {
      if (item.shape === "table") {
        const parentItem = contract.items.find((candidate) => candidate.itemId === item.table?.parent);
        const parents = parentItem ? parentsByItem.get(parentItem.itemId) : undefined;
        const rows = sampleRows(item, seed, date, dates.indexOf(date), parents);
        // 根表没有对象列时登记不出父对象名，挂载它的条目退回占位名。
        const entityKey = item.table?.entityKey[0];
        if (!item.table?.parent && entityKey) parentsByItem.set(item.itemId, [...new Set((rows ?? []).map((row) => String(row[entityKey])))]);
        return { itemId: item.itemId, rows };
      }
      if (item.shape === "entries") {
        const spec = item.entries!;
        const attachItem = contract.items.find((candidate) => candidate.itemId === spec.attachTo);
        const parentNames = attachItem ? parentsByItem.get(attachItem.itemId) ?? sampleEntities(seed, attachItem.itemId) : [];
        const pool = seed.entryTexts[item.itemId] ?? [];
        const carried = entriesByItem.get(item.itemId) ?? [];
        // 每期新增条目的对象：挂载的取当期对象里的两三个；不挂载的用占位名。
        const owners = parentNames.length ? parentNames.slice(0, 3) : PLACEHOLDER_ENTITIES.slice(0, 2);
        const added = owners.map((owner, index) => {
          const fields = Object.fromEntries(spec.fields.map((field, fieldIndex) => [field, fieldIndex === 0 ? owner
            : pool.length ? pool[(hash(`${item.itemId}|${owner}|${date}`) + index) % pool.length] : `${field}（样例）`]));
          return { id: `${date}|${owner}`.slice(0, 80), fields, status: spec.statuses ? spec.statuses[0] : null, date, verifiedAt: null, note: null };
        });
        const entries = [...carried, ...added];
        entriesByItem.set(item.itemId, entries);
        return { itemId: item.itemId, entries };
      }
      if (item.conclusion) return { itemId: item.itemId, text: seed.conclusion };
      return { itemId: item.itemId, text: `${item.question.replace(/[，；]。*$/, "")}（样例）。` };
    });
    // 回判：样例里按固定规则把旧的待决条目判掉，三分之二命中，让状态清单有内容可看。
    for (const item of contract.items) {
      if (!item.entries?.statuses) continue;
      const entry = items.find((candidate) => candidate.itemId === item.itemId)!;
      entry.entries = entry.entries!.map((candidate) => dates.indexOf(String(candidate.date ?? "")) >= dates.length - 2 ? candidate
        : { ...candidate, status: hash(String(candidate.id)) % 3 === 0 ? item.entries!.miss : item.entries!.hit, verifiedAt: date });
    }
    return { periodKey: date, items };
  });
}

export interface SampleStore {
  get(): ReviewMethodGetResult;
  result(periodKey: string | null): ReviewResultView | null;
  series(itemId: string, metric: string): ReviewSeries | null;
}

export function buildSampleStore(preset: ReviewPreset): SampleStore {
  const periods = buildSamplePeriods(preset);
  const periodKeys = periods.map((period) => period.periodKey);
  const views = new Map<string, ReviewResultView>();
  const buildView = (period: { periodKey: string; items: ReviewRawItem[] }): ReviewResultView => {
    const items = toReviewResultItems(preset.contract, period.items);
    const conclusionItem = preset.contract.items.find((item) => item.conclusion);
    const conclusionText = items.find((item) => item.itemId === conclusionItem?.itemId)?.text ?? "";
    return {
      methodId: `sample:${preset.presetId}`, name: preset.name, version: 1, periodKey: period.periodKey, status: "succeeded",
      asOf: `${period.periodKey}T19:00:00+08:00`, note: "样例数据：对象、数字与措辞都是编的，只用来展示用了这个模板后每期会看到什么。",
      periods: [...periodKeys].reverse(), items, statusSummary: statusSummary(preset.contract, items),
      actionState: ["准备行动", "继续观察", "暂不处理"].find((state) => conclusionText.includes(state)) ?? null,
    };
  };
  return {
    get: () => ({
      method: { methodId: `sample:${preset.presetId}`, name: preset.name, status: "active", version: 1, taskId: null },
      contract: preset.contract, frozenAt: "", periods: [...periodKeys].reverse(),
    }),
    result: (periodKey) => {
      const period = periodKey ? periods.find((candidate) => candidate.periodKey === periodKey) : periods.at(-1);
      if (!period) return null;
      if (!views.has(period.periodKey)) views.set(period.periodKey, buildView(period));
      return views.get(period.periodKey) ?? null;
    },
    series: (itemId, metric) => {
      const item = preset.contract.items.find((candidate) => candidate.itemId === itemId);
      const column = item?.table?.columns.find((candidate) => candidate.key === metric);
      if (!item?.table || !column || column.type !== "number") return null;
      const points = new Map<string, Map<string, number | null>>();
      for (const period of periods) {
        for (const row of toReviewResultItems(preset.contract, period.items).find((candidate) => candidate.itemId === itemId)?.rows ?? []) {
          const entity = Object.values(row.entity).join(" · ");
          if (!points.has(entity)) points.set(entity, new Map());
          points.get(entity)!.set(period.periodKey, row.values[metric] ?? null);
        }
      }
      const names = [...points.keys()];
      return {
        itemId, metric, label: column.label, unit: column.unit, dates: periodKeys,
        series: names.map((entity) => ({ entity, points: periodKeys.map((date) => ({ date, value: points.get(entity)?.get(date) ?? null })) })),
        truncated: false,
      };
    },
  };
}
