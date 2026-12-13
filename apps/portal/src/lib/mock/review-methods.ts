import { existsSync, readFileSync } from "node:fs";
import { statusSummary, toReviewResultItems } from "../review-view";

import type { ReviewMethodContract, ReviewPreset, ReviewMethodGetResult, ReviewMethodSummary, ReviewResultView, ReviewSeries } from "@/lib/protocol";

/**
 * 复盘方法的 mock 数据（T-837）。默认是一份内置的确定性样例；
 * 设置 PORTAL_MOCK_REVIEW_FIXTURE=<json 路径> 时改用该文件（导入脚本的 --json 产物），
 * 用于在本地演示真实数据的页面效果。两种来源走同一条「契约 + 原始结果 → 视图」的路径。
 */

export interface ReviewFixturePeriod {
  periodKey: string;
  items: Array<{ itemId: string; rows?: Array<Record<string, unknown>>; entries?: Array<Record<string, unknown>>; text?: string | null }>;
}

export interface ReviewFixture {
  contract: ReviewMethodContract;
  periods: ReviewFixturePeriod[];
}

const ACTION_STATES = ["准备行动", "继续观察", "暂不处理"];

export { toReviewResultItems } from "../review-view";

export interface MockReviewStore {
  methods: ReviewMethodSummary[];
  get(methodId: string): ReviewMethodGetResult | null;
  result(methodId: string, periodKey?: string | null): ReviewResultView | null;
  series(methodId: string, itemId: string, metric: string, entities?: string[]): ReviewSeries | null;
  /** 演示里采用的模板：进方法列表，没有结果。 */
  adopt(preset: ReviewPreset, methodId: string): void;
}

// ─── 内置样例：固定种子的 20 个交易日 ───

const NAMES = ["传媒", "计算机", "非银金融", "社会服务", "通信", "半导体", "汽车", "医药生物", "煤炭", "电力设备"];
const CONDITIONS = ["次日主力净流入维持为正", "5 日主力净流入转正", "涨停家数不减少", "成交额不低于今日"];

function seeded(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; };
}

function tradingDates(count: number): string[] {
  const dates: string[] = [];
  const cursor = new Date(Date.UTC(2026, 10, 2));
  while (dates.length < count) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

export const MOCK_REVIEW_CONTRACT: ReviewMethodContract = {
  schemaVersion: 1,
  name: "行业复盘",
  scope: "每个交易日收盘后，取当日涨幅前 10 个行业；行业名称用数据源的完整名，同一交易日内保持粒度一致。",
  schedule: { frequency: "trading_days", time: "19:30" },
  items: [
    {
      itemId: "industries", question: "当日上榜的每个行业一行，填核心数据、趋势判断与主要原因", shape: "table",
      table: {
        entityKey: ["industry"], dateKey: "date", parent: null,
        columns: [
          { key: "industry", label: "行业", type: "text", unit: null },
          { key: "date", label: "日期", type: "text", unit: null },
          { key: "change", label: "当日涨跌幅", type: "number", unit: "%" },
          { key: "net_inflow", label: "主力净流入", type: "number", unit: "亿元" },
          { key: "net_inflow_5d", label: "5日主力净流入", type: "number", unit: "亿元" },
          { key: "turnover", label: "成交额", type: "number", unit: "亿元" },
          { key: "judgment", label: "趋势判断", type: "text", unit: null },
          { key: "reason", label: "主要原因", type: "text", unit: null },
        ],
      },
      entries: null, conclusion: false, display: { component: "table" },
    },
    {
      itemId: "limit_up_companies", question: "每个上榜行业的涨停公司", shape: "table",
      table: {
        entityKey: ["industry", "company"], dateKey: "date", parent: "industries",
        columns: [
          { key: "industry", label: "行业", type: "text", unit: null },
          { key: "company", label: "公司", type: "text", unit: null },
          { key: "date", label: "日期", type: "text", unit: null },
          { key: "net_inflow", label: "公司主力净流入", type: "number", unit: "亿元" },
        ],
      },
      entries: null, conclusion: false, display: { component: "table" },
    },
    {
      itemId: "risks", question: "每个上榜行业的验证条件与风险，在之后的交易日复盘里回判", shape: "entries",
      table: null,
      entries: {
        fields: ["行业", "条件"], statuses: ["待验证", "已验证", "证伪", "已过期"], hit: "已验证", miss: "证伪",
        verify: { when: "之后的每个交易日复盘", by: "对照当日行情与资金数据判断" }, attachTo: "industries",
      },
      conclusion: false, display: { component: "status_list" },
    },
    {
      itemId: "summary", question: "当日复盘主线，结尾写明行动状态", shape: "text",
      table: null, entries: null, conclusion: true, display: { component: "text" },
    },
  ],
  unknowns: [],
};

function buildMockFixture(): ReviewFixture {
  const random = seeded(20261127);
  const dates = tradingDates(20);
  const flows = NAMES.map((name) => ({ name, flow: (random() - 0.5) * 40 }));
  const periods: ReviewFixturePeriod[] = dates.map((date, dayIndex) => {
    const order = [...flows].sort((a, b) => b.flow - a.flow);
    const top = order.slice(0, 8);
    const [lead] = top;
    return {
      periodKey: date,
      items: [
        { itemId: "industries", rows: top.map(({ name, flow }, rank) => {
          const netInflow5d = +(flow * 0.6 + (random() - 0.5) * 10).toFixed(2);
          return {
            industry: name, date,
            change: +(flow / 8).toFixed(2), net_inflow: +flow.toFixed(2),
            net_inflow_5d: dayIndex === dates.length - 1 && rank === 0 ? null : netInflow5d, turnover: +(120 + random() * 900).toFixed(1),
            judgment: rank === 0 ? "主力净流入居首，量价同向" : rank < 3 ? "资金靠前，结构性行情" : "涨幅居前但资金一般",
            reason: `${name}方向的催化因素属待验证推断`,
          };
        }) },
        { itemId: "limit_up_companies", rows: top.slice(0, 4).flatMap(({ name }) => [1, 2].map((n) => ({
          industry: name, company: `${name}标的${n}`, date, net_inflow: +((random() - 0.3) * 5).toFixed(2),
        }))) },
        { itemId: "risks", entries: top.slice(0, 5).map(({ name }, index) => {
          // 最近两个交易日的条目待验证；更早的按固定规则判定，命中 3 份之二。
          const age = dates.length - 1 - dayIndex;
          const status = age < 2 ? "待验证" : (index + dayIndex) % 3 === 0 ? "证伪" : "已验证";
          return { id: `${date}|${name}`, fields: { 行业: name, 条件: `${name}：${CONDITIONS[index % CONDITIONS.length]}` }, status, date, verifiedAt: status === "待验证" ? null : dates[Math.min(dates.length - 1, dayIndex + 2)] };
        }) },
        { itemId: "summary", text: `今日主线是${lead?.name ?? "无"}，共 ${top.length} 个行业上榜。当前行动状态：继续观察；触发条件是主力净流入连续两日为正，失效条件是明日转为净流出。` },
      ],
    };
  });
  return { contract: MOCK_REVIEW_CONTRACT, periods };
}

let cached: MockReviewStore | null = null;

function buildStore(): MockReviewStore {
  const path = process.env.PORTAL_MOCK_REVIEW_FIXTURE?.trim();
  let fixture: ReviewFixture;
  let methodId = "rvm_mock_industry";
  if (path && existsSync(path)) {
    fixture = JSON.parse(readFileSync(path, "utf8")) as ReviewFixture;
    methodId = "rvm_imported_industry";
  } else {
    fixture = buildMockFixture();
  }
  const views = new Map<string, ReviewResultView>();
  const buildView = (period: ReviewFixturePeriod): ReviewResultView => {
    const items = toReviewResultItems(fixture.contract, period.items);
    const conclusion = fixture.contract.items.find((item) => item.conclusion)?.itemId;
    const conclusionText = items.find((item) => item.itemId === conclusion)?.text ?? "";
    return {
      methodId, name: fixture.contract.name, version: 1, periodKey: period.periodKey, status: "succeeded",
      asOf: `${period.periodKey}T19:30:00+08:00`, note: null,
      periods: fixture.periods.map((item) => item.periodKey).sort().reverse(),
      items, statusSummary: statusSummary(fixture.contract, items),
      actionState: ACTION_STATES.find((state) => conclusionText.includes(state)) ?? null,
    };
  };
  const latest = fixture.periods.at(-1);
  const summaryList: ReviewMethodSummary[] = [];
  const summary: ReviewMethodSummary = {
    methodId, name: fixture.contract.name, status: "active", version: 1, schedule: fixture.contract.schedule,
    scopeBrief: fixture.contract.scope.slice(0, 120),
    items: fixture.contract.items.map((item) => ({ itemId: item.itemId, shape: item.shape, question: item.question, conclusion: item.conclusion })),
    periods: fixture.periods.length, latestPeriod: latest?.periodKey ?? null, latestResultAt: null,
  };
  summaryList.push(summary);
  const adopted = new Map<string, ReviewPreset>();
  return {
    methods: summaryList,
    adopt: (preset, id) => {
      if (adopted.has(id)) return false;
      adopted.set(id, preset);
      const item: ReviewMethodSummary = {
        methodId: id, name: preset.name, status: "active", version: 1, schedule: preset.contract.schedule, scopeBrief: preset.contract.scope.slice(0, 120),
        items: preset.contract.items.map((entry) => ({ itemId: entry.itemId, shape: entry.shape, question: entry.question, conclusion: entry.conclusion })),
        periods: 0, latestPeriod: null, latestResultAt: null,
      };
      // methods 以最新在前排列。
      summaryList.unshift(item);
      return true;
    },
    get: (id) => {
      const preset = adopted.get(id);
      if (preset) {
        return { method: { methodId: id, name: preset.name, status: "active", version: 1, taskId: null }, contract: preset.contract, frozenAt: "", periods: [] };
      }
      return id === methodId ? {
        method: { methodId, name: fixture.contract.name, status: "active", version: 1, taskId: null },
        contract: fixture.contract, frozenAt: "2026-12-05T00:00:00.000Z",
        periods: fixture.periods.map((period) => period.periodKey).sort().reverse(),
      } : null;
    },
    result: (id, periodKey) => {
      if (id !== methodId) return null;
      const period = periodKey ? fixture.periods.find((item) => item.periodKey === periodKey) : latest;
      if (!period) return null;
      const key = `${id}|${period.periodKey}`;
      if (!views.has(key)) views.set(key, buildView(period));
      return views.get(key) ?? null;
    },
    series: (id, itemId, metric, entities) => {
      if (id !== methodId) return null;
      const item = fixture.contract.items.find((candidate) => candidate.itemId === itemId);
      const column = item?.table?.columns.find((candidate) => candidate.key === metric);
      if (!item?.table || !column || column.type !== "number") return null;
      const dates = fixture.periods.map((period) => period.periodKey).sort();
      const points = new Map<string, Map<string, number | null>>();
      for (const period of fixture.periods) {
        for (const row of toReviewResultItems(fixture.contract, period.items).find((candidate) => candidate.itemId === itemId)?.rows ?? []) {
          const entity = Object.values(row.entity).join(" · ");
          if (!points.has(entity)) points.set(entity, new Map());
          points.get(entity)!.set(period.periodKey, row.values[metric] ?? null);
        }
      }
      let names = [...points.keys()];
      if (entities?.length) names = names.filter((name) => entities.includes(name));
      else if (names.length > 12) names = names.slice(0, 12);
      return {
        itemId, metric, label: column.label, unit: column.unit, dates,
        series: names.map((entity) => ({ entity, points: dates.map((date) => ({ date, value: points.get(entity)?.get(date) ?? null })) })),
        truncated: false,
      };
    },
  };
}

export function mockReviewStore(): MockReviewStore {
  cached ??= buildStore();
  return cached;
}
