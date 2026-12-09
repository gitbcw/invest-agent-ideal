import type { StockKline } from "./market-types.js";
import { createIndicatorCapability } from "../capabilities/indicators/capability.js";
import type { IndicatorCapabilityContract } from "../capabilities/indicators/contract.js";

// ==================== 趋势指标 ====================

/** 计算均线 MA */
function ma(closes: number[], period: number): (number | null)[] {
  return closes.map((_, i) => {
    if (i < period - 1) return null;
    const slice = closes.slice(i - period + 1, i + 1);
    return slice.reduce((a, b) => a + b, 0) / period;
  });
}

/** 均线多头/空头排列判断 */
function maTrend(ma5: number, ma10: number, ma20: number, ma60: number): string {
  if (ma5 > ma10 && ma10 > ma20 && ma20 > ma60) return "多头排列（强势）";
  if (ma5 < ma10 && ma10 < ma20 && ma20 < ma60) return "空头排列（弱势）";
  if (ma5 > ma10 && ma10 > ma20) return "短期多头";
  if (ma5 < ma10 && ma10 < ma20) return "短期空头";
  return "交织（震荡）";
}

// ==================== 量能指标 ====================

/** 成交量分析 */
function volumeAnalysis(
  volumes: number[],
  currentVol: number
): { ratio5: number; ratio20: number; status: string } {
  const avg5 = volumes.slice(-6, -1).reduce((a, b) => a + b, 0) / 5 || 1;
  const avg20 = volumes.slice(-21, -1).reduce((a, b) => a + b, 0) / 20 || 1;
  const ratio5 = currentVol / avg5;
  const ratio20 = currentVol / avg20;

  let status = "正常";
  if (ratio5 > 2) status = "显著放量";
  else if (ratio5 > 1.5) status = "放量";
  else if (ratio5 < 0.5) status = "显著缩量";
  else if (ratio5 < 0.7) status = "缩量";

  return { ratio5: Math.round(ratio5 * 100) / 100, ratio20: Math.round(ratio20 * 100) / 100, status };
}

// ==================== 综合分析 ====================

 interface IndicatorReport {
  trend: {
    ma5: number;
    ma10: number;
    ma20: number;
    ma60: number | null;
    trendDesc: string;
    macdSignal: string;
  };
  volume: {
    ratioToAvg5: number;
    ratioToAvg20: number;
    status: string;
  };
  summary: string;
}

/** 生成技术指标报告 */
export function analyzeIndicators(klines: StockKline[]): IndicatorReport {
  const closes = klines.map((k) => k.close);
  const volumes = klines.map((k) => k.volume);
  const last = closes.length - 1;
  const currentVol = volumes[last];

  // 没有 K 线时均线、MACD、量比都无从计算。原先会让 undefined 参与运算，得到 NaN 量比，
  // 再套出“运行在20日均线下方”这种没有依据的结论；这里明确返回数据不足。
  if (currentVol === undefined) {
    return {
      trend: { ma5: 0, ma10: 0, ma20: 0, ma60: null, trendDesc: "数据不足（无60日均线）", macdSignal: "无明显信号" },
      volume: { ratioToAvg5: 0, ratioToAvg20: 0, status: "正常" },
      summary: "数据不足，无法生成技术面结论",
    };
  }

  // 趋势
  const ma5 = ma(closes, 5);
  const ma10 = ma(closes, 10);
  const ma20 = ma(closes, 20);
  const ma60 = ma(closes, 60);

  const currentMa5 = ma5[last] ?? 0;
  const currentMa10 = ma10[last] ?? 0;
  const currentMa20 = ma20[last] ?? 0;
  const currentMa60 = ma60[last];

  const trendDesc = currentMa60
    ? maTrend(currentMa5, currentMa10, currentMa20, currentMa60)
    : "数据不足（无60日均线）";

  const { dif, dea } = computeMACD(closes);
  const currentDif = dif[last];
  const prevDif = dif[last - 1];
  const currentDea = dea[last];
  const prevDea = dea[last - 1];

  let macdSignal = "无明显信号";
  if (currentDif !== undefined && currentDea !== undefined) {
    // 金叉/死叉要与前一日的 DIF、DEA 比较；只有一根 K 线时前值取不到，不判交叉。
    if (prevDif !== undefined && prevDea !== undefined && currentDif > currentDea && prevDif <= prevDea) {
      macdSignal = "MACD 金叉（买入信号）";
    } else if (prevDif !== undefined && prevDea !== undefined && currentDif < currentDea && prevDif >= prevDea) {
      macdSignal = "MACD 死叉（卖出信号）";
    } else if (currentDif > 0 && currentDif > currentDea) {
      macdSignal = "MACD 多头运行";
    } else if (currentDif < 0 && currentDif < currentDea) {
      macdSignal = "MACD 空头运行";
    }
  }

  // 量能
  const vol = volumeAnalysis(volumes, currentVol);

  // 综合评价
  const summary = generateSummary(trendDesc, macdSignal, vol.status, currentMa5 > currentMa20);

  return {
    trend: {
      ma5: Math.round(currentMa5 * 100) / 100,
      ma10: Math.round(currentMa10 * 100) / 100,
      ma20: Math.round(currentMa20 * 100) / 100,
      ma60: currentMa60 ? Math.round(currentMa60 * 100) / 100 : null,
      trendDesc,
      macdSignal,
    },
    volume: {
      ratioToAvg5: vol.ratio5,
      ratioToAvg20: vol.ratio20,
      status: vol.status,
    },
    summary,
  };
}

function generateSummary(
  trendDesc: string,
  macdSignal: string,
  volStatus: string,
  aboveMa20: boolean
): string {
  const bullish = trendDesc.includes("多头") && macdSignal.includes("多");
  const bearish = trendDesc.includes("空头") && macdSignal.includes("空");
  const volConfirm = volStatus.includes("放量");

  if (bullish && volConfirm) return "技术面偏多，量价配合良好，趋势较强";
  if (bullish) return "技术面偏多，但成交量未能有效放大，需关注";
  if (bearish && volStatus.includes("缩量")) return "技术面偏空，缩量下跌，观望为主";
  if (bearish) return "技术面偏空，注意风险控制";
  if (aboveMa20) return "运行在20日均线上方，短期趋势尚可，震荡中偏强";
  return "运行在20日均线下方，短期偏弱，建议谨慎";
}

// ==================== 独立 L1 算子(供未来 L2/L3a/L3b 引用)====================
//
// 这些算子返回结构化结果 + 完整数值序列(而非单一标量),
// 便于 L2 信号、L3a 规则树、L3b 沙箱脚本按字段引用。
// analyzeIndicators 保持不变,5 个调用方零影响。

export interface MAValue {
  period: number;
  /** 与 closes 等长,前 period-1 个为 null(数据不足) */
  values: (number | null)[];
  last: number | null;
}

/** 简单移动平均 */
export function computeMA(closes: number[], period: number): MAValue {
  if (period < 1) throw new Error(`computeMA: period must be >= 1, got ${period}`);
  const values: (number | null)[] = closes.map((_, i) => {
    if (i < period - 1) return null;
    let sum = 0;
    for (const close of closes.slice(i - period + 1, i + 1)) sum += close;
    return sum / period;
  });
  return { period, values, last: values[values.length - 1] ?? null };
}

export interface EMAValue {
  period: number;
  values: number[];
  last: number;
}

/** 指数移动平均 */
export function computeEMA(data: number[], period: number): EMAValue {
  if (period < 1) throw new Error(`computeEMA: period must be >= 1, got ${period}`);
  const first = data[0];
  if (first === undefined) return { period, values: [], last: NaN };
  const k = 2 / (period + 1);
  const values: number[] = [first];
  let prev = first;
  for (const value of data.slice(1)) {
    prev = value * k + prev * (1 - k);
    values.push(prev);
  }
  return { period, values, last: prev };
}

export interface MACDValue {
  short: number;
  long: number;
  signal: number;
  dif: number[];
  dea: number[];
  bar: number[];
}

/** MACD: DIF=EMA(short)-EMA(long); DEA=EMA(DIF,signal); BAR=2*(DIF-DEA) */
export function computeMACD(closes: number[], short = 12, long = 26, signal = 9): MACDValue {
  if (closes.length === 0) {
    return { short, long, signal, dif: [], dea: [], bar: [] };
  }
  // 三条序列都与 closes 等长；真出现长度不一致时该位按 NaN 计，与原先 undefined 参与运算的结果一致。
  const emaShort = computeEMA(closes, short).values;
  const emaLong = computeEMA(closes, long).values;
  const dif = emaShort.map((v, i) => v - (emaLong[i] ?? NaN));
  const dea = computeEMA(dif, signal).values;
  const bar = dif.map((v, i) => 2 * (v - (dea[i] ?? NaN)));
  return { short, long, signal, dif, dea, bar };
}

export interface KDJValue {
  n: number;
  m1: number;
  m2: number;
  k: number[];
  d: number[];
  j: number[];
}

/**
 * KDJ(通达信标准)
 * RSV = (CLOSE - LLV(LOW,N)) / (HHV(HIGH,N) - LLV(LOW,N)) * 100
 * K = SMA(RSV, M1, 1)   (SMA 初值取 50)
 * D = SMA(K, M2, 1)     (初值取 50)
 * J = 3*K - 2*D
 */
export function computeKDJ(
  klines: StockKline[],
  n = 9,
  m1 = 3,
  m2 = 3,
): KDJValue {
  if (klines.length === 0) {
    return { n, m1, m2, k: [], d: [], j: [] };
  }
  // SMA(X, N, M) = (REF(SMA,1)*(N-M) + X*M) / N,初值取 init
  const smaWithInit = (data: number[], periodN: number, weightM: number, init: number): number[] => {
    const result: number[] = [];
    let prev = init;
    for (const value of data) {
      const cur = (prev * (periodN - weightM) + value * weightM) / periodN;
      result.push(cur);
      prev = cur;
    }
    return result;
  };

  const rsv: number[] = klines.map((kl, i) => {
    if (i < n - 1) return 50;
    let hh = -Infinity;
    let ll = Infinity;
    for (const bar of klines.slice(i - n + 1, i + 1)) {
      if (bar.high > hh) hh = bar.high;
      if (bar.low < ll) ll = bar.low;
    }
    if (hh === ll) return 50;
    return ((kl.close - ll) / (hh - ll)) * 100;
  });

  const k = smaWithInit(rsv, m1, 1, 50);
  const d = smaWithInit(k, m2, 1, 50);
  // k、d 与 rsv 等长；长度不一致时该位按 NaN 计，与原先 undefined 参与运算的结果一致。
  const j = k.map((kv, i) => 3 * kv - 2 * (d[i] ?? NaN));

  return { n, m1, m2, k, d, j };
}

export interface BOLLValue {
  period: number;
  multiplier: number;
  up: (number | null)[];
  mid: (number | null)[];
  down: (number | null)[];
}

/** 布林带: MID=MA(close,N); UP=MID+k*STD; DOWN=MID-k*STD (STD 为总体标准差) */
export function computeBOLL(
  klines: StockKline[],
  period = 20,
  multiplier = 2,
): BOLLValue {
  const closes = klines.map((k) => k.close);
  const ma = computeMA(closes, period);
  const up: (number | null)[] = [];
  const down: (number | null)[] = [];
  for (let i = 0; i < closes.length; i++) {
    if (i < period - 1) {
      up.push(null);
      down.push(null);
      continue;
    }
    const mean = ma.values[i] as number;
    let sumSq = 0;
    for (const close of closes.slice(i - period + 1, i + 1)) {
      sumSq += (close - mean) ** 2;
    }
    const std = Math.sqrt(sumSq / period);
    up.push(mean + multiplier * std);
    down.push(mean - multiplier * std);
  }
  return { period, multiplier, up, mid: ma.values, down };
}

export interface RSIValue {
  period: number;
  values: (number | null)[];
  last: number | null;
}

/** RSI(Wilder 平滑) */
export function computeRSI(closes: number[], period = 6): RSIValue {
  if (closes.length < period + 1) {
    return { period, values: closes.map(() => null), last: null };
  }
  let avgGain = 0;
  let avgLoss = 0;
  // 用滚动的前一根收盘价做差分；没有前一根就无法差分，停止。
  let prevClose = closes[0];
  for (const close of closes.slice(1, period + 1)) {
    if (prevClose === undefined) break;
    const diff = close - prevClose;
    if (diff > 0) avgGain += diff;
    else avgLoss += -diff;
    prevClose = close;
  }
  avgGain /= period;
  avgLoss /= period;

  const values: (number | null)[] = new Array(period).fill(null);
  const firstRS = avgLoss === 0 ? Infinity : avgGain / avgLoss;
  values.push(avgLoss === 0 ? 100 : 100 - 100 / (1 + firstRS));

  for (const close of closes.slice(period + 1)) {
    if (prevClose === undefined) break;
    const diff = close - prevClose;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    const rs = avgLoss === 0 ? Infinity : avgGain / avgLoss;
    values.push(avgLoss === 0 ? 100 : 100 - 100 / (1 + rs));
    prevClose = close;
  }

  return { period, values, last: values[values.length - 1] ?? null };
}

export interface WRValue {
  period: number;
  values: (number | null)[];
  last: number | null;
}

/** WR(威廉指标): (HHV(HIGH,N) - CLOSE) / (HHV(HIGH,N) - LLV(LOW,N)) * 100 */
export function computeWR(klines: StockKline[], period = 14): WRValue {
  const values: (number | null)[] = klines.map((kl, i) => {
    if (i < period - 1) return null;
    let hh = -Infinity;
    let ll = Infinity;
    for (const bar of klines.slice(i - period + 1, i + 1)) {
      if (bar.high > hh) hh = bar.high;
      if (bar.low < ll) ll = bar.low;
    }
    if (hh === ll) return 50;
    return ((hh - kl.close) / (hh - ll)) * 100;
  });
  return { period, values, last: values[values.length - 1] ?? null };
}

export interface OBVValue {
  values: number[];
  last: number;
}

/** OBV: 收盘上涨日累加成交量,下跌日减,平盘不变 */
export function computeOBV(klines: StockKline[]): OBVValue {
  const first = klines[0];
  if (first === undefined) return { values: [], last: 0 };
  const values: number[] = [0];
  let prevClose = first.close;
  let obv = 0;
  for (const kline of klines.slice(1)) {
    if (kline.close > prevClose) obv += kline.volume;
    else if (kline.close < prevClose) obv -= kline.volume;
    prevClose = kline.close;
    values.push(obv);
  }
  return { values, last: obv };
}

export const indicatorCapability: IndicatorCapabilityContract = createIndicatorCapability({
  analyzeIndicators,
  computeMA,
  computeEMA,
  computeMACD,
  computeKDJ,
  computeBOLL,
  computeRSI,
  computeWR,
  computeOBV,
});
