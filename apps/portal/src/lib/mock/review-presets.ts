import type { ReviewPreset } from "@/lib/protocol";

/**
 * 复盘模板的 Portal 侧副本：只给 mock 连接器与演示用。真实数据一律来自运行时
 * （src/services/review-presets.ts，同一份契约）；这里改了不算数，两边要一起改。
 */
export const MOCK_REVIEW_PRESETS: ReviewPreset[] = [
  {
    presetId: "daily-holdings", name: "日复盘（持仓与自选）",
    audience: "主要看自己的持仓和自选股，想知道今天怎么样、明天怎么做",
    contract: {
      schemaVersion: 1,
      name: "日复盘（持仓与自选）",
      scope: "每个交易日收盘后，逐一复盘当前持仓与自选股；只写有数据依据的判断，取不到的数据留空。",
      schedule: { frequency: "trading_days", time: "19:00" },
      items: [
        {
          itemId: "holdings", question: "每个持仓与自选股一行，填当日表现、当前判断与次日计划", shape: "table",
          table: {
            entityKey: ["name"], dateKey: "date", parent: null,
            columns: [
              { key: "name", label: "标的", type: "text", unit: null },
              { key: "kind", label: "持仓 / 自选", type: "text", unit: null },
              { key: "date", label: "日期", type: "text", unit: null },
              { key: "change", label: "当日涨跌幅", type: "number", unit: "%" },
              { key: "turnover_rate", label: "换手率", type: "number", unit: "%" },
              { key: "judgment", label: "当前判断", type: "text", unit: null },
              { key: "plan", label: "次日计划", type: "text", unit: null },
            ],
          },
          entries: null, conclusion: false, display: { component: "table" },
        },
        {
          itemId: "plans", question: "为持仓与自选股写下可检验的预案：什么情况算触发、什么情况算失效，之后的交易日复盘里回判", shape: "entries",
          table: null,
          entries: {
            fields: ["名称", "预案"], statuses: ["待触发", "已触发", "已失效"], hit: "已触发", miss: "已失效",
            verify: { when: "之后的每个交易日复盘", by: "对照当日行情，判断预案条件是否已经触发；条件已不可能满足的记已失效" },
            attachTo: "holdings",
          },
          conclusion: false, display: { component: "status_list" },
        },
        {
          itemId: "summary", question: "当日复盘结论，一段话；结尾写明当前行动状态（准备行动 / 继续观察 / 暂不处理）及触发条件与失效条件", shape: "text",
          table: null, entries: null, conclusion: true, display: { component: "text" },
        },
      ],
      unknowns: [],
    },
  },
  {
    presetId: "industry", name: "行业复盘",
    audience: "看行业与资金动向，想追踪哪些行业在走强、之前的判断对不对",
    contract: {
      schemaVersion: 1, name: "行业复盘",
      scope: "每个交易日收盘后，取当日涨幅前 10 个行业；行业名称用数据源的完整名，申万一级或二级粒度均可，同一交易日内保持一致。",
      schedule: { frequency: "trading_days", time: "19:30" },
      items: [
        {
          itemId: "industries", question: "当日上榜的每个行业一行，填核心数据、趋势判断与主要原因", shape: "table",
          table: {
            entityKey: ["industry"], dateKey: "date", parent: null,
            columns: [
              { key: "industry", label: "行业", type: "text", unit: null },
              { key: "date", label: "日期", type: "text", unit: null },
              { key: "code", label: "行业代码", type: "text", unit: null },
              { key: "change", label: "当日涨跌幅", type: "number", unit: "%" },
              { key: "net_inflow", label: "主力净流入", type: "number", unit: "亿元" },
              { key: "net_inflow_5d", label: "5日主力净流入", type: "number", unit: "亿元" },
              { key: "turnover", label: "成交额", type: "number", unit: "亿元" },
              { key: "breadth", label: "涨跌家数", type: "text", unit: null },
              { key: "judgment", label: "趋势判断", type: "text", unit: null },
              { key: "reason", label: "主要原因", type: "text", unit: null },
              { key: "source", label: "来源与时间", type: "text", unit: null },
            ],
          },
          entries: null, conclusion: false, display: { component: "table" },
        },
        {
          itemId: "limit_up_companies", question: "每个上榜行业的涨停公司；多家时每个公司一行，与其主力净流入一一对应；无涨停记「无涨停」", shape: "table",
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
          itemId: "strong_inflow_companies", question: "每个上榜行业资金流入较强的公司", shape: "entries",
          table: null,
          entries: { fields: ["行业", "公司"], statuses: null, hit: null, miss: null, verify: null, attachTo: "industries" },
          conclusion: false, display: { component: "list" },
        },
        {
          itemId: "risks", question: "每个上榜行业的验证条件与风险：写下什么情况算成立、什么情况算失效，在之后的交易日复盘里回判", shape: "entries",
          table: null,
          entries: {
            fields: ["行业", "条件"], statuses: ["待验证", "已验证", "证伪", "已过期"], hit: "已验证", miss: "证伪",
            verify: { when: "之后的每个交易日复盘", by: "对照当日行情与资金数据，判断条件成立（已验证）还是失效（证伪）；超过 10 个交易日仍无法判定的记已过期" },
            attachTo: "industries",
          },
          conclusion: false, display: { component: "status_list" },
        },
        {
          itemId: "summary", question: "当日复盘主线，一段话；结尾写明当前行动状态（准备行动 / 继续观察 / 暂不处理）及触发条件与失效条件", shape: "text",
          table: null, entries: null, conclusion: true, display: { component: "text" },
        },
      ],
      unknowns: [],
    },
  },
];
