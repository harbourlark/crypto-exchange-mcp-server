export const ALL_EXCHANGES = [
  "hyperliquid",
  "binance",
  "bybit",
  "okx",
  "bitget",
  "kucoin",
  "gate",
  "coinbase",
  "kraken",
  "htx",
] as const;

export type ExchangeId = (typeof ALL_EXCHANGES)[number];

export interface BookLevel {
  price: number;
  size: number;
}

export interface NormalizedOrderBook {
  exchange: ExchangeId;
  market: string;
  symbol: string;
  bids: BookLevel[];
  asks: BookLevel[];
  latencyMs: number;
  timestampMs: number;
}

export interface ExchangeQuote {
  exchange: ExchangeId;
  market: string;
  bestBid: number;
  bestAsk: number;
  midPrice: number;
  spreadBps: number;
  latencyMs: number;
}

export interface DepthSummary {
  exchange: ExchangeId;
  market: string;
  bestBid: number;
  bestAsk: number;
  midPrice: number;
  spreadBps: number;
  bidDepthWithinBpsUsd: number;
  askDepthWithinBpsUsd: number;
  buySlippageBps: number | null;
  sellSlippageBps: number | null;
  levelsLoaded: { bids: number; asks: number };
  latencyMs: number;
}

export interface HyperliquidPerpSnapshot {
  coin: string;
  midPrice: number | null;
  markPrice: number;
  oraclePrice: number;
  fundingRate1h: number;
  fundingRateAnnualisedPct: number;
  openInterest: number;
  dayNotionalVolumeUsd: number;
  /** HIP-3 builder DEX name, present only for HIP-3 markets. */
  dex?: string;
}
