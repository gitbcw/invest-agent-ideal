export interface StockQuote {
  code: string;
  name: string;
  price: number;
  yesterdayClose: number;
  open: number;
  volume: number;
  amount: number;
  high: number;
  low: number;
  change: number;
  changePercent: number;
  turnoverRate: number;
  time: string;
  bidVolume?: number;
  askVolume?: number;
  bidAskImbalance?: number;
  source?: MarketSourceMeta;
}

export interface StockKline {
  date: string;
  open: number;
  close: number;
  high: number;
  low: number;
  volume: number;
}

 interface MarketSourceMeta {
  provider: string;
  endpoint: string;
  referenceUrl?: string;
  fetchedAt: string;
  marketTime?: string | null;
  confidence: "low" | "medium" | "high";
  stale?: boolean;
  warnings: string[];
}
