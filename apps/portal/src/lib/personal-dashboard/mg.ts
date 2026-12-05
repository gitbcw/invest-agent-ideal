import type { DashboardProfile } from "./types";

export const mgDashboardProfile: DashboardProfile = {
  id: "mg",
  displayName: "老法师",
  shortName: "老法师",
  avatarText: "老",
  market: "全A股",
  marketStatus: "已收盘",
  statusTime: "17:37:42",
  activeStrategyId: "n-reversal",
  activeStrategyLabel: "N字反转 · 扫描中 · 候选 2,132",
  snapshotDate: "2026-12-03",
  sourceLabel: "参考图样例快照",
  workspaceLabel: "本机 · 盯盘工作台 · 没有依据，不出信号",
  summary: {
    matchedCount: 56,
    candidateCount: 2132,
    signalCount: 129,
    resonanceCount: 26,
    removedCount: 104,
    poolCount: 5586,
    standardPoolCount: 3916
  },
  strategies: [
    {
      id: "n-reversal",
      name: "N字反转",
      shortName: "N字",
      badge: "N",
      tagline: "上涨 · 回调 · 再起",
      rule: "MA60向上 · 回撤≥7% · 破20日高",
      condition: "破20日高 · 量≥5日均量",
      signalCount: 16,
      processed: 2132,
      status: "scanning",
      color: "#65a9ff"
    },
    {
      id: "volume-breakout",
      name: "倍量过左峰",
      shortName: "倍量",
      badge: "倍",
      tagline: "认左峰 · 看倍量 · 过峰",
      rule: "收盘破左峰 · 量≥左峰量 · 10天内",
      condition: "峰量比≥1 · 突破后≤10天",
      signalCount: 28,
      processed: 2132,
      status: "standby",
      color: "#ff6fae"
    },
    {
      id: "ma-convergence",
      name: "均线粘合",
      shortName: "粘合",
      badge: "粘",
      tagline: "多线收拢 · 等发散",
      rule: "四线极差≤5% · 连3天 · 站上MA60",
      condition: "极差≤5% · 金叉3日内",
      signalCount: 22,
      processed: 2132,
      status: "standby",
      color: "#f4cf69"
    },
    {
      id: "box-breakout",
      name: "箱体突破",
      shortName: "箱体",
      badge: "箱",
      tagline: "画箱体 · 等放量出箱",
      rule: "箱幅≤25% · 放量出箱 · 破箱顶",
      condition: "突破量比≥1才留下",
      signalCount: 13,
      processed: 2132,
      status: "standby",
      color: "#51d7b0"
    },
    {
      id: "duck-head",
      name: "老鸭头",
      shortName: "鸭头",
      badge: "鸭",
      tagline: "鸭头 · 鸭鼻孔 · 抬头",
      rule: "拉升5% · 回调3–15天 · 不破MA60",
      condition: "四条结构同时成立",
      signalCount: 5,
      processed: 2132,
      status: "standby",
      color: "#b49aff"
    },
    {
      id: "strong-trend",
      name: "强势趋势",
      shortName: "趋势",
      badge: "势",
      tagline: "多头排列 · 趋势扩散",
      rule: "MA5>10>20>60 · 均线多头",
      condition: "趋势结构保持 · 不逆势抄底",
      signalCount: 45,
      processed: 2132,
      status: "standby",
      color: "#f1a95f"
    }
  ],
  candidates: [
    { id: "advanced-data", name: "先进数通", strategyId: "n-reversal", strategyLabel: "N字", score: 18.2 },
    { id: "sichuan-changhong", name: "四川长虹", strategyId: "n-reversal", strategyLabel: "N字", score: 17.2 },
    { id: "black-sesame", name: "黑芝麻", strategyId: "n-reversal", strategyLabel: "N字", score: 15.6 },
    { id: "shandong-weida", name: "山东威达", strategyId: "n-reversal", strategyLabel: "N字", score: 15.0 }
  ],
  focus: {
    name: "云鼎科技",
    strategyId: "n-reversal",
    strategyLabel: "N字反转",
    theme: "题材 · 信息安全",
    factors: [
      { name: "资金", score: 3.1, max: 8, color: "#fa7197" },
      { name: "日周月", score: 0.9, max: 6, color: "#7ea7ff" },
      { name: "题材", score: 1.0, max: 4, color: "#f0c766" },
      { name: "形态", score: 0.0, max: 2, color: "#b197ff" },
      { name: "均线", score: 0.0, max: 1, color: "#5fd5b1" }
    ],
    totalScore: 9.6,
    matchedRules: 2
  },
  performance: {
    startedAt: "17:21",
    filteredCount: 3454,
    curveLabel: "信号曲线 12-03 → 12-03"
  },
  logs: [
    { id: "log-1", time: "17:36", message: "门槛删除 2,028 · 仅记录样例" },
    { id: "log-2", time: "17:36", message: "完成初筛 · 命中 95 只" },
    { id: "log-3", time: "17:36", message: "第 2 轮 · 候选池复算" },
    { id: "log-4", time: "17:37", message: "第 3 轮 · 策略共振检查" },
    { id: "log-5", time: "17:37", message: "第 4 轮 · 风险门槛过滤" },
    { id: "log-6", time: "17:37", message: "第 5 轮 · 形成样例信号" },
    { id: "log-7", time: "17:37", message: "第 6 轮 · 输出监控快照" },
    { id: "log-8", time: "17:37", message: "扫描完成 · 等待下一交易日" }
  ],
  signals: [
    {
      id: "signal-hd",
      time: "17:21",
      name: "华电新能",
      strategyId: "n-reversal",
      strategyLabel: "N字反转",
      score: 9.5,
      basis: ["资金 3.2/8", "形态 1.0/2", "核电核能"]
    },
    {
      id: "signal-wn",
      time: "17:21",
      name: "皖能电力",
      strategyId: "n-reversal",
      strategyLabel: "N字反转",
      score: 9.0,
      basis: ["资金 3.3/8", "形态 1.0/2", "超临界发电"]
    },
    {
      id: "signal-yt",
      time: "17:21",
      name: "圆通速递",
      strategyId: "volume-breakout",
      strategyLabel: "倍量过左峰",
      score: 7.6,
      basis: ["资金 2.7/8", "形态 1.9/2", "物流"]
    },
    {
      id: "signal-eh",
      time: "17:21",
      name: "恩华药业",
      strategyId: "ma-convergence",
      strategyLabel: "均线粘合",
      score: 6.4,
      basis: ["资金 2.1/8", "形态 1.2/2", "医药"]
    }
  ],
  defaultSections: ["strategies", "pipeline", "focus", "performance", "logs", "signals"]
};
