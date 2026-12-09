/**
 * strategies 命令族（method.* / strategy.set_primary）的模拟数据。处理函数共用一份内存状态，
 * 编辑、设为主策略之后的结果在刷新后仍然成立。
 *
 * 夹具约定（只为验证页面，不代表运行时口径）：
 * - 故障样本：methodId 为 m_broken 的策略，method.get 一律回 INTERNAL_ERROR，用来看“加载详情出错”的样子。
 */
import type { MockCommandTable } from "./types";

interface StrategyVersion {
  versionId: string;
  versionNumber: number;
  status: string;
  createdAt: string;
}

interface StrategyRecord {
  strategyId: string;
  name: string;
  status: string;
  kind: "framework" | "strategy";
  isPrimary: boolean;
  currentVersionId: string | null;
  currentVersionStatus: string | null;
  updated_at: string;
  taskBindingCount: number;
  versions: StrategyVersion[];
  /** 已采用版本的正文；null 表示没有可展示的已采用版本。 */
  text: string | null;
}

const T0 = "2026-11-20T02:00:00.000Z";
const T1 = "2026-11-28T09:30:00.000Z";
const T2 = "2026-12-02T13:10:00.000Z";

const strategies = new Map<string, StrategyRecord>([
  ["m_trend", {
    strategyId: "m_trend", name: "趋势跟踪·放量突破", status: "active", kind: "strategy", isPrimary: true,
    currentVersionId: "v_trend_2", currentVersionStatus: "adopted", updated_at: T2, taskBindingCount: 2,
    versions: [
      { versionId: "v_trend_1", versionNumber: 1, status: "superseded", createdAt: T0 },
      { versionId: "v_trend_2", versionNumber: 2, status: "adopted", createdAt: T2 },
    ],
    text: "# 趋势跟踪·放量突破\n\n## 买入\n- 站上 20 日均线，且成交量放大到 5 日均量的 1.5 倍以上\n- 突破当日以收盘价确认，不追高开\n\n## 卖出\n- 跌破 20 日均线减半\n- 跌破 60 日均线清仓\n\n## 纪律\n- 单只标的不超过总仓位的 20%",
  }],
  ["m_dividend", {
    strategyId: "m_dividend", name: "高股息低波动", status: "active", kind: "strategy", isPrimary: false,
    currentVersionId: "v_div_1", currentVersionStatus: "adopted", updated_at: T1, taskBindingCount: 0,
    versions: [{ versionId: "v_div_1", versionNumber: 1, status: "adopted", createdAt: T1 }],
    text: "# 高股息低波动\n\n- 只看连续三年分红、股息率高于 3% 的标的\n- 波动率高于沪深 300 的 1.2 倍的不入池\n- 每季度复核一次分红记录",
  }],
  ["m_draft", {
    strategyId: "m_draft", name: "网格交易（草稿）", status: "active", kind: "strategy", isPrimary: false,
    currentVersionId: null, currentVersionStatus: null, updated_at: T1, taskBindingCount: 0,
    versions: [{ versionId: "v_grid_1", versionNumber: 1, status: "draft", createdAt: T1 }],
    text: null,
  }],
  ["m_broken", {
    strategyId: "m_broken", name: "宏观择时（内容缺失）", status: "active", kind: "strategy", isPrimary: false,
    currentVersionId: "v_macro_1", currentVersionStatus: "adopted", updated_at: T0, taskBindingCount: 0,
    versions: [{ versionId: "v_macro_1", versionNumber: 1, status: "adopted", createdAt: T0 }],
    text: null,
  }],
  ["f_111", {
    strategyId: "f_111", name: "个人投资纪律", status: "active", kind: "framework", isPrimary: false,
    currentVersionId: "v_f_1", currentVersionStatus: "adopted", updated_at: T0, taskBindingCount: 0,
    versions: [{ versionId: "v_f_1", versionNumber: 1, status: "adopted", createdAt: T0 }],
    text: "# 个人投资纪律\n\n- 不加杠杆\n- 单笔亏损超过 8%，当天不再开新仓\n- 重大判断先写下来再执行",
  }],
]);

function card(record: StrategyRecord) {
  const { versions: _versions, text: _text, ...rest } = record;
  return rest;
}

const nextVersionNumber = (record: StrategyRecord) => Math.max(0, ...record.versions.map((item) => item.versionNumber)) + 1;

function idOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export const strategiesCommands: MockCommandTable = {
  "method.list": () => ({ ok: true, data: { items: [...strategies.values()].map(card), agents: [] } }),

  "method.get": (payload) => {
    const methodId = idOf((payload as { methodId?: unknown })?.methodId);
    const record = strategies.get(methodId);
    if (!record) return { ok: false, code: "INVALID_REQUEST", message: "策略不存在" };
    if (methodId === "m_broken") return { ok: false, code: "INTERNAL_ERROR", message: "策略版本内容读取失败，请稍后重试" };
    const current = record.versions.find((item) => item.versionId === record.currentVersionId);
    const content = record.currentVersionId && record.text !== null && current
      ? { versionId: current.versionId, versionNumber: current.versionNumber, text: record.text }
      : null;
    return {
      ok: true,
      data: {
        method: { methodId: record.strategyId, name: record.name, status: record.status, currentVersionId: record.currentVersionId },
        versions: record.versions,
        content,
      },
    };
  },

  /** 编辑：保存即采用——追加一个新版本并成为当前版本。 */
  "method.add_version": (payload) => {
    const { methodId, text } = (payload ?? {}) as { methodId?: string; text?: string };
    const record = strategies.get(String(methodId ?? ""));
    if (!record) return { ok: false, code: "INVALID_REQUEST", message: "策略不存在" };
    if (!text?.trim()) return { ok: false, code: "INVALID_REQUEST", message: "请填写方法正文" };
    const now = new Date().toISOString();
    const versionNumber = nextVersionNumber(record);
    const versionId = `v_${record.strategyId}_${versionNumber}_${Date.now().toString(36)}`;
    record.versions.push({ versionId, versionNumber, status: "adopted", createdAt: now });
    record.currentVersionId = versionId;
    record.currentVersionStatus = "adopted";
    record.text = text;
    record.updated_at = now;
    return { ok: true, data: { methodId: record.strategyId, versionId, versionNumber, status: "adopted" } };
  },

  "strategy.set_primary": (payload) => {
    const strategyId = idOf((payload as { strategyId?: unknown })?.strategyId);
    const target = strategies.get(strategyId);
    if (!target) return { ok: false, code: "INVALID_REQUEST", message: "策略不存在" };
    if (target.kind === "framework") return { ok: false, code: "INVALID_REQUEST", message: "投资框架不能设为主策略" };
    for (const record of strategies.values()) record.isPrimary = record === target;
    return { ok: true, data: { strategyId, isPrimary: true } };
  },

  "method.create": (payload) => {
    const { name, text } = (payload ?? {}) as { name?: string; text?: string };
    if (!name?.trim() || !text?.trim()) return { ok: false, code: "INVALID_REQUEST", message: "名称与正文不能为空" };
    const now = new Date().toISOString();
    const methodId = `m_${Date.now().toString(36)}`;
    const versionId = `v_${methodId}_1`;
    const hasPrimary = [...strategies.values()].some((item) => item.isPrimary);
    strategies.set(methodId, {
      strategyId: methodId, name: name.trim(), status: "active", kind: "strategy", isPrimary: !hasPrimary,
      currentVersionId: versionId, currentVersionStatus: "adopted", updated_at: now, taskBindingCount: 0,
      versions: [{ versionId, versionNumber: 1, status: "adopted", createdAt: now }],
      text,
    });
    return { ok: true, data: { methodId } };
  },
};
