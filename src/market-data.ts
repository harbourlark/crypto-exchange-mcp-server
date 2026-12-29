import { MainClient as BinanceSpotClient, USDMClient as BinanceUsdmClient } from "binance";
import { RestClientV5 as BybitClient } from "bybit-api";
import { RestClient as OkxClient } from "okx-api";
import { RestClientV2 as BitgetClient } from "bitget-api";
import {
  SpotClient as KucoinSpotClient,
  FuturesClient as KucoinFuturesClient,
} from "kucoin-api";
import { RestClient as GateClient } from "gateio-api";
import { CBAdvancedTradeClient } from "coinbase-api";
import {
  SpotClient as KrakenSpotClient,
  DerivativesClient as KrakenDerivativesClient,
} from "@siebly/kraken-api";
import { SpotClient as HtxSpotClient, FuturesClient as HtxFuturesClient } from "@siebly/htx-api";
import {
  hyperliquidOnlyMessage,
  isHyperliquidOnlySymbol,
  normalizeBase,
} from "./exchanges.js";
import {
  hyperliquidClient,
  loadHyperliquidPerpUniverse,
  resolveHyperliquidMarket,
  resolveHyperliquidPerpCoins,
} from "./hyperliquid-symbols.js";
import type { ExchangeId } from "./types.js";

export type MarketKind = "spot" | "perp";

export const KLINE_INTERVALS = ["1m", "5m", "15m", "1h", "4h", "1d"] as const;
export type KlineInterval = (typeof KLINE_INTERVALS)[number];

export const INTERVAL_MS: Record<KlineInterval, number> = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
  "1d": 86_400_000,
};

export interface Candle {
  openTimeMs: number;
  openTime: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface KlineResult {
  exchange: ExchangeId;
  market: MarketKind;
  symbol: string;
  interval: KlineInterval;
  count: number;
  candles: Candle[];
  latencyMs: number;
}

export interface FundingRateRow {
  exchange: ExchangeId;
  symbol: string;
  contract: string;
  /** Funding rate for one settlement interval, as a decimal (0.0001 = 0.01%). */
  fundingRate: number;
  intervalHours: number;
  /** Same rate rescaled to an 8 hour window. */
  fundingRate8h: number;
  /** Annualised rate in percent: fundingRate * (24 / intervalHours) * 365 * 100. */
  annualisedAprPct: number;
  markPrice?: number;
  indexPrice?: number;
  nextFundingTimeMs?: number;
}

export interface OpenInterestRow {
  exchange: ExchangeId;
  symbol: string;
  contract: string;
  /** Open interest in base asset units where the venue reports it that way. */
  openInterestBase: number | null;
  openInterestUsd: number | null;
  markPrice?: number;
  note?: string;
}

type Num = string | number | undefined | null;

function num(v: Num): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

function optNum(v: Num): number | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function round(v: number, dp: number): number {
  const f = 10 ** dp;
  return Math.round(v * f) / f;
}

function candle(
  openTimeMs: number,
  open: Num,
  high: Num,
  low: Num,
  close: Num,
  volume: Num,
): Candle | null {
  const c: Candle = {
    openTimeMs,
    openTime: new Date(openTimeMs).toISOString(),
    open: num(open),
    high: num(high),
    low: num(low),
    close: num(close),
    volume: num(volume),
  };
  if (![c.openTimeMs, c.open, c.high, c.low, c.close].every(Number.isFinite)) return null;
  if (!Number.isFinite(c.volume)) c.volume = 0;
  return c;
}

function secondsToMs(v: Num): number {
  return Math.round(num(v) * 1000);
}

function finishCandles(rows: (Candle | null)[], limit: number): Candle[] {
  const out = rows.filter((c): c is Candle => c !== null);
  out.sort((a, b) => a.openTimeMs - b.openTimeMs);
  return out.slice(Math.max(0, out.length - limit));
}

export function annualiseAprPct(rate: number, intervalHours: number): number {
  return round(rate * (24 / intervalHours) * 365 * 100, 4);
}

export function to8hRate(rate: number, intervalHours: number): number {
  return round(rate * (8 / intervalHours), 8);
}

function perpMarketFor(exchange: ExchangeId, base: string): string {
  const krakenBase = base === "BTC" ? "XBT" : base;
  switch (exchange) {
    case "hyperliquid":
      return base;
    case "okx":
      return base + "-USDT-SWAP";
    case "gate":
      return base + "_USDT";
    case "kucoin":
      return (base === "BTC" ? "XBT" : base) + "USDTM";
    case "kraken":
      return "PF_" + krakenBase + "USD";
    case "htx":
      return base + "-USDT";
    default:
      return base + "USDT";
  }
}

function spotMarketFor(exchange: ExchangeId, base: string): string {
  const krakenBase = base === "BTC" ? "XBT" : base;
  switch (exchange) {
    case "okx":
    case "kucoin":
      return base + "-USDT";
    case "gate":
      return base + "_USDT";
    case "coinbase":
      return base + "-USD";
    case "kraken":
      return krakenBase + "USD";
    case "htx":
      return (base + "usdt").toLowerCase();
    case "hyperliquid":
      return base;
    default:
      return base + "USDT";
  }
}

interface CoinbasePerpProduct {
  product_id: string;
  price?: string;
  status?: string;
  is_disabled?: boolean;
  trading_disabled?: boolean;
  future_product_details?: {
    contract_root_unit?: string;
    group_description?: string;
    contract_size?: string;
    funding_rate?: string;
    funding_interval?: string;
    open_interest?: string;
    index_price?: string;
    perpetual_details?: { funding_rate?: string; open_interest?: string };
  };
}

/**
 * Coinbase perpetual-style futures are listed as "<CODE>-20DEC30-CDE" with
 * contract_expiry_type EXPIRING, so they are matched on the "Perp" group
 * description. Funding and open interest now sit directly on
 * future_product_details (older responses nested them under perpetual_details).
 */
async function loadCoinbasePerps(): Promise<{ sym: string; p: CoinbasePerpProduct }[]> {
  const res = await new CBAdvancedTradeClient().getPublicProducts({ product_type: "FUTURE" });
  const out: { sym: string; p: CoinbasePerpProduct }[] = [];
  for (const raw of res.products as unknown as CoinbasePerpProduct[]) {
    const d = raw.future_product_details;
    if (!d || !/perp/i.test(d.group_description ?? "")) continue;
    if (raw.is_disabled || raw.trading_disabled) continue;
    const sym = (d.contract_root_unit ?? "").toUpperCase();
    if (!sym) continue;
    out.push({ sym, p: raw });
  }
  return out;
}

function coinbaseIntervalHours(v: string | undefined): number {
  const m = /^(\d+)s$/.exec(v ?? "");
  if (!m) return 1;
  const h = Number(m[1]) / 3600;
  return h > 0 ? h : 1;
}

export async function fetchKlines(
  exchange: ExchangeId,
  rawSymbol: string,
  interval: KlineInterval,
  limit: number,
  marketKind?: MarketKind,
): Promise<KlineResult> {
  if (exchange !== "hyperliquid" && isHyperliquidOnlySymbol(rawSymbol)) {
    throw new Error(hyperliquidOnlyMessage(rawSymbol));
  }
  const base = normalizeBase(rawSymbol);
  let market: MarketKind =
    marketKind ?? (exchange === "hyperliquid" ? "perp" : "spot");
  const hl = exchange === "hyperliquid" ? await resolveHyperliquidMarket(rawSymbol) : undefined;
  if (hl) {
    if (hl.kind === "spot") {
      if (marketKind === "perp") {
        throw new Error(rawSymbol.trim() + " is the Hyperliquid spot market " + hl.coin + "; omit market or use market=spot");
      }
      market = "spot";
    } else if (marketKind === "spot") {
      throw new Error(hl.coin + " is a Hyperliquid perpetual; use market=perp or omit market");
    }
  }
  const started = performance.now();
  const n = Math.min(Math.max(limit, 1), 500);
  let rows: (Candle | null)[] = [];
  let symbol = "";

  switch (exchange) {
    case "hyperliquid": {
      if (!hl) throw new Error("Hyperliquid market was not resolved");
      symbol = hl.coin;
      const client = hyperliquidClient();
      const end = Date.now();
      const res = await client.getCandles({
        coin: hl.coin,
        interval,
        startTime: end - INTERVAL_MS[interval] * (n + 1),
        endTime: end,
      });
      rows = res.map((k) => candle(k.t, k.o, k.h, k.l, k.c, k.v));
      break;
    }
    case "binance": {
      symbol = spotMarketFor(exchange, base);
      if (market === "perp") {
        const res = await new BinanceUsdmClient().getKlines({ symbol, interval, limit: n });
        rows = res.map((k) => candle(Number(k[0]), k[1], k[2], k[3], k[4], k[5]));
      } else {
        const res = await new BinanceSpotClient().getKlines({ symbol, interval, limit: n });
        rows = res.map((k) => candle(Number(k[0]), k[1], k[2], k[3], k[4], k[5]));
      }
      break;
    }
    case "bybit": {
      symbol = spotMarketFor(exchange, base);
      const map: Record<KlineInterval, "1" | "5" | "15" | "60" | "240" | "D"> = {
        "1m": "1", "5m": "5", "15m": "15", "1h": "60", "4h": "240", "1d": "D",
      };
      const res = await new BybitClient().getKline({
        category: market === "perp" ? "linear" : "spot",
        symbol,
        interval: map[interval],
        limit: n,
      });
      if (res.retCode !== 0 || !Array.isArray(res.result?.list)) {
        throw new Error(`No candles returned for ${symbol} on Bybit: ${res.retMsg} (code ${res.retCode})`);
      }
      rows = res.result.list.map((k) => candle(Number(k[0]), k[1], k[2], k[3], k[4], k[5]));
      break;
    }
    case "okx": {
      symbol = market === "perp" ? perpMarketFor(exchange, base) : spotMarketFor(exchange, base);
      const map: Record<KlineInterval, string> = {
        "1m": "1m", "5m": "5m", "15m": "15m", "1h": "1H", "4h": "4H", "1d": "1Dutc",
      };
      const res = await new OkxClient().getCandles({
        instId: symbol,
        bar: map[interval],
        limit: String(Math.min(n, 300)),
      });
      rows = res.map((k) => candle(Number(k[0]), k[1], k[2], k[3], k[4], k[5]));
      break;
    }
    case "bitget": {
      symbol = spotMarketFor(exchange, base);
      const client = new BitgetClient();
      if (market === "perp") {
        const map: Record<KlineInterval, "1m" | "5m" | "15m" | "1H" | "4H" | "1Dutc"> = {
          "1m": "1m", "5m": "5m", "15m": "15m", "1h": "1H", "4h": "4H", "1d": "1Dutc",
        };
        const res = await client.getFuturesCandles({
          symbol,
          productType: "USDT-FUTURES",
          granularity: map[interval],
          limit: String(Math.min(n, 200)),
        });
        rows = res.data.map((k) => candle(Number(k[0]), k[1], k[2], k[3], k[4], k[5]));
      } else {
        const map: Record<KlineInterval, "1min" | "5min" | "15min" | "1h" | "4h" | "1Dutc"> = {
          "1m": "1min", "5m": "5min", "15m": "15min", "1h": "1h", "4h": "4h", "1d": "1Dutc",
        };
        const res = await client.getSpotCandles({
          symbol,
          granularity: map[interval],
          limit: String(Math.min(n, 200)),
        });
        rows = res.data.map((k) => candle(Number(k[0]), k[1], k[2], k[3], k[4], k[5]));
      }
      break;
    }
    case "kucoin": {
      if (market === "perp") {
        symbol = perpMarketFor(exchange, base);
        const map: Record<KlineInterval, number> = {
          "1m": 1, "5m": 5, "15m": 15, "1h": 60, "4h": 240, "1d": 1440,
        };
        const res = await new KucoinFuturesClient().getKlines({
          symbol,
          granularity: map[interval],
        });
        // KuCoin futures rows: [time ms, open, high, low, close, volume]
        rows = (res.data ?? []).map((k) => candle(Number(k[0]), k[1], k[2], k[3], k[4], k[5]));
      } else {
        symbol = spotMarketFor(exchange, base);
        const map: Record<KlineInterval, "1min" | "5min" | "15min" | "1hour" | "4hour" | "1day"> = {
          "1m": "1min", "5m": "5min", "15m": "15min", "1h": "1hour", "4h": "4hour", "1d": "1day",
        };
        const res = await new KucoinSpotClient().getKlines({ symbol, type: map[interval] });
        // KuCoin spot rows: [time s, open, close, high, low, volume, turnover]
        rows = (res.data ?? []).map((k) =>
          candle(secondsToMs(k[0]), k[1], k[3], k[4], k[2], k[5]),
        );
      }
      break;
    }
    case "gate": {
      if (market === "perp") {
        symbol = perpMarketFor(exchange, base);
        const res = await new GateClient().getFuturesCandles({
          settle: "usdt",
          contract: symbol,
          interval,
          limit: Math.min(n, 500),
        });
        rows = res.map((k) => candle(secondsToMs(k.t), k.o, k.h, k.l, k.c, k.v));
      } else {
        symbol = spotMarketFor(exchange, base);
        const res = await new GateClient().getSpotCandles({
          currency_pair: symbol,
          interval,
          limit: Math.min(n, 500),
        });
        // Gate spot rows: [time s, quote volume, close, high, low, open, base volume, closed]
        rows = res.map((k) => candle(secondsToMs(k[0]), k[5], k[3], k[4], k[2], k[6]));
      }
      break;
    }
    case "coinbase": {
      if (market === "perp") {
        throw new Error("Coinbase candles are served for spot products; use market=spot");
      }
      symbol = spotMarketFor(exchange, base);
      const map = {
        "1m": "ONE_MINUTE",
        "5m": "FIVE_MINUTE",
        "15m": "FIFTEEN_MINUTE",
        "1h": "ONE_HOUR",
        "4h": "SIX_HOUR",
        "1d": "ONE_DAY",
      } as const;
      if (interval === "4h") {
        throw new Error("Coinbase does not offer a 4h candle granularity; use 1h or 1d");
      }
      const end = Math.floor(Date.now() / 1000);
      const start = end - (INTERVAL_MS[interval] / 1000) * Math.min(n, 300);
      const res = await new CBAdvancedTradeClient().getPublicProductCandles({
        product_id: symbol,
        start: String(start),
        end: String(end),
        granularity: map[interval],
      });
      rows = res.candles.map((k) =>
        candle(secondsToMs(k.start), k.open, k.high, k.low, k.close, k.volume),
      );
      break;
    }
    case "kraken": {
      if (market === "perp") {
        throw new Error("Kraken candles are served for spot pairs in this server; use market=spot");
      }
      symbol = spotMarketFor(exchange, base);
      const map: Record<KlineInterval, 1 | 5 | 15 | 60 | 240 | 1440> = {
        "1m": 1, "5m": 5, "15m": 15, "1h": 60, "4h": 240, "1d": 1440,
      };
      const res = await new KrakenSpotClient().getCandles({ pair: symbol, interval: map[interval] });
      const key = Object.keys(res.result).find((k) => k !== "last");
      const data = key ? res.result[key] : undefined;
      if (!key || !Array.isArray(data)) {
        throw new Error("No candles returned for " + symbol + " on Kraken");
      }
      symbol = key;
      // Kraken rows: [time s, open, high, low, close, vwap, volume, count]
      rows = data.map((k) => candle(secondsToMs(k[0]), k[1], k[2], k[3], k[4], k[6]));
      break;
    }
    case "htx": {
      if (market === "perp") {
        throw new Error("HTX candles are served for spot pairs in this server; use market=spot");
      }
      symbol = spotMarketFor(exchange, base);
      const map: Record<KlineInterval, string> = {
        "1m": "1min", "5m": "5min", "15m": "15min", "1h": "60min", "4h": "4hour", "1d": "1day",
      };
      const res = await new HtxSpotClient().getKlines({
        symbol,
        period: map[interval],
        size: Math.min(n, 2000),
      });
      rows = res.data.map((k) =>
        candle(secondsToMs(k.id), k.open, k.high, k.low, k.close, k.amount),
      );
      symbol = symbol.toUpperCase();
      break;
    }
  }

  const candles = finishCandles(rows, n);
  if (candles.length === 0) {
    throw new Error("No candles returned for " + base + " on " + exchange);
  }
  return {
    exchange,
    market,
    symbol,
    interval,
    count: candles.length,
    candles,
    latencyMs: Math.round(performance.now() - started),
  };
}

function fundingRow(
  exchange: ExchangeId,
  symbol: string,
  contract: string,
  rate: number,
  intervalHours: number,
  extra: Partial<FundingRateRow> = {},
): FundingRateRow {
  return {
    exchange,
    symbol,
    contract,
    fundingRate: rate,
    intervalHours,
    fundingRate8h: to8hRate(rate, intervalHours),
    annualisedAprPct: annualiseAprPct(rate, intervalHours),
    ...extra,
  };
}

export async function fetchFundingRates(
  exchange: ExchangeId,
  symbols: string[],
): Promise<FundingRateRow[]> {
  const wanted = new Set(symbols.map((s) => normalizeBase(s)));
  const out: FundingRateRow[] = [];

  switch (exchange) {
    case "hyperliquid": {
      const resolved = await resolveHyperliquidPerpCoins(symbols);
      for (const entry of await loadHyperliquidPerpUniverse()) {
        if (entry.isDelisted || !resolved.coins.has(entry.coin)) continue;
        const rate = optNum(entry.ctx.funding);
        if (rate === undefined) continue;
        out.push(fundingRow(exchange, entry.coin, entry.coin, rate, 1, {
          markPrice: optNum(entry.ctx.markPx),
          indexPrice: optNum(entry.ctx.oraclePx),
        }));
      }
      break;
    }
    case "binance": {
      const list = await new BinanceUsdmClient().getMarkPrice();
      const arr = Array.isArray(list) ? list : [list];
      for (const item of arr) {
        if (!item.symbol.endsWith("USDT")) continue;
        const sym = item.symbol.slice(0, -4);
        if (!wanted.has(sym)) continue;
        const rate = optNum(item.lastFundingRate);
        if (rate === undefined) continue;
        out.push(fundingRow(exchange, sym, item.symbol, rate, 8, {
          markPrice: optNum(item.markPrice),
          indexPrice: optNum(item.indexPrice),
          nextFundingTimeMs: optNum(item.nextFundingTime),
        }));
      }
      break;
    }
    case "bybit": {
      const client = new BybitClient();
      const [tickers, instruments] = await Promise.all([
        client.getTickers({ category: "linear" }),
        client.getInstrumentsInfo({ category: "linear", limit: 1000 }).catch(() => null),
      ]);
      const intervalBySymbol = new Map<string, number>();
      for (const inst of instruments?.result.list ?? []) {
        const mins = optNum(inst.fundingInterval);
        if (mins && mins > 0) intervalBySymbol.set(inst.symbol, mins / 60);
      }
      for (const item of tickers.result.list) {
        if (!item.symbol.endsWith("USDT")) continue;
        const sym = item.symbol.slice(0, -4);
        if (!wanted.has(sym)) continue;
        const rate = optNum(item.fundingRate);
        if (rate === undefined) continue;
        out.push(fundingRow(exchange, sym, item.symbol, rate, intervalBySymbol.get(item.symbol) ?? 8, {
          markPrice: optNum(item.markPrice),
          indexPrice: optNum(item.indexPrice),
          nextFundingTimeMs: optNum(item.nextFundingTime),
        }));
      }
      break;
    }
    case "okx": {
      const client = new OkxClient();
      const results = await Promise.allSettled([...wanted].map(async (sym) => {
        const instId = perpMarketFor(exchange, sym);
        const rows = await client.getFundingRate({ instId });
        const row = rows[0];
        const rate = optNum(row?.fundingRate);
        if (!row || rate === undefined) return null;
        const prev = optNum(row.fundingTime);
        const next = optNum(row.nextFundingTime);
        const hours = prev && next && next > prev ? round((next - prev) / 3_600_000, 2) : 8;
        return fundingRow(exchange, sym, instId, rate, hours > 0 ? hours : 8, {
          nextFundingTimeMs: next,
        });
      }));
      for (const r of results) if (r.status === "fulfilled" && r.value) out.push(r.value);
      break;
    }
    case "bitget": {
      const res = await new BitgetClient().getFuturesAllTickers({ productType: "USDT-FUTURES" });
      for (const item of res.data) {
        if (!item.symbol.endsWith("USDT")) continue;
        const sym = item.symbol.slice(0, -4);
        if (!wanted.has(sym)) continue;
        const rate = optNum(item.fundingRate);
        if (rate === undefined) continue;
        out.push(fundingRow(exchange, sym, item.symbol, rate, 8, {
          markPrice: optNum(item.markPrice),
          indexPrice: optNum(item.indexPrice),
        }));
      }
      break;
    }
    case "gate": {
      const list = await new GateClient().getFuturesTickers({ settle: "usdt" });
      for (const item of list) {
        if (!item.contract.endsWith("_USDT")) continue;
        const sym = item.contract.slice(0, -5);
        if (!wanted.has(sym)) continue;
        const rate = optNum(item.funding_rate);
        if (rate === undefined) continue;
        out.push(fundingRow(exchange, sym, item.contract, rate, 8, {
          markPrice: optNum(item.mark_price),
          indexPrice: optNum(item.index_price),
        }));
      }
      break;
    }
    case "kucoin": {
      const client = new KucoinFuturesClient();
      const results = await Promise.allSettled([...wanted].map(async (sym) => {
        const contract = perpMarketFor(exchange, sym);
        const res = await client.getFundingRate({ symbol: contract });
        const rate = optNum(res.data?.value);
        if (rate === undefined) return null;
        const hours = res.data?.granularity ? res.data.granularity / 3_600_000 : 8;
        return fundingRow(exchange, sym, contract, rate, hours > 0 ? hours : 8);
      }));
      for (const r of results) if (r.status === "fulfilled" && r.value) out.push(r.value);
      break;
    }
    case "kraken": {
      const res = await new KrakenDerivativesClient().getTickers();
      for (const item of res.tickers) {
        const upper = item.symbol.toUpperCase();
        if (!upper.startsWith("PF_") || !upper.endsWith("USD")) continue;
        const rawBase = upper.slice(3, -3);
        const sym = rawBase === "XBT" ? "BTC" : rawBase;
        if (!wanted.has(sym)) continue;
        const absRate = optNum(item.fundingRate);
        const mark = optNum(item.markPrice);
        if (absRate === undefined || !mark || mark <= 0) continue;
        // Kraken reports fundingRate in USD per contract unit; divide by mark for the relative 1h rate.
        out.push(fundingRow(exchange, sym, item.symbol, absRate / mark, 1, {
          markPrice: mark,
          indexPrice: optNum(item.indexPrice),
        }));
      }
      break;
    }
    case "htx": {
      const res = await new HtxFuturesClient().getLinearSwapFundingRates();
      for (const item of res.data) {
        if (!item.contract_code.endsWith("-USDT")) continue;
        const sym = item.contract_code.slice(0, -5);
        if (!wanted.has(sym)) continue;
        const rate = optNum(item.funding_rate);
        if (rate === undefined) continue;
        out.push(fundingRow(exchange, sym, item.contract_code, rate, 8, {
          nextFundingTimeMs: optNum(item.funding_time),
        }));
      }
      break;
    }
    case "coinbase": {
      for (const { sym, p } of await loadCoinbasePerps()) {
        if (!wanted.has(sym)) continue;
        const d = p.future_product_details;
        const rate = optNum(d?.funding_rate) ?? optNum(d?.perpetual_details?.funding_rate);
        if (rate === undefined) continue;
        out.push(fundingRow(exchange, sym, p.product_id, rate, coinbaseIntervalHours(d?.funding_interval), {
          markPrice: optNum(p.price),
          indexPrice: optNum(d?.index_price),
        }));
      }
      break;
    }
  }
  return out;
}

export async function fetchOpenInterest(
  exchange: ExchangeId,
  symbols: string[],
): Promise<OpenInterestRow[]> {
  const wanted = [...new Set(symbols.map((s) => normalizeBase(s)))];
  const out: OpenInterestRow[] = [];

  switch (exchange) {
    case "hyperliquid": {
      const resolved = await resolveHyperliquidPerpCoins(symbols);
      for (const entry of await loadHyperliquidPerpUniverse()) {
        if (entry.isDelisted || !resolved.coins.has(entry.coin)) continue;
        const oi = optNum(entry.ctx.openInterest);
        const mark = optNum(entry.ctx.markPx);
        out.push({
          exchange, symbol: entry.coin, contract: entry.coin,
          openInterestBase: oi ?? null,
          openInterestUsd: oi !== undefined && mark ? Math.round(oi * mark) : null,
          markPrice: mark,
        });
      }
      break;
    }
    case "binance": {
      const client = new BinanceUsdmClient();
      const results = await Promise.allSettled(wanted.map(async (sym) => {
        const contract = perpMarketFor(exchange, sym);
        const [oi, mark] = await Promise.all([
          client.getOpenInterest({ symbol: contract }),
          client.getMarkPrice({ symbol: contract }),
        ]);
        const base = optNum(oi.openInterest);
        const markPrice = optNum(Array.isArray(mark) ? mark[0]?.markPrice : mark.markPrice);
        return {
          exchange, symbol: sym, contract,
          openInterestBase: base ?? null,
          openInterestUsd: base !== undefined && markPrice ? Math.round(base * markPrice) : null,
          markPrice,
        } satisfies OpenInterestRow;
      }));
      for (const r of results) if (r.status === "fulfilled") out.push(r.value);
      break;
    }
    case "bybit": {
      const res = await new BybitClient().getTickers({ category: "linear" });
      const set = new Set(wanted);
      for (const item of res.result.list) {
        if (!item.symbol.endsWith("USDT")) continue;
        const sym = item.symbol.slice(0, -4);
        if (!set.has(sym)) continue;
        const base = optNum(item.openInterest);
        const usd = optNum(item.openInterestValue);
        out.push({
          exchange, symbol: sym, contract: item.symbol,
          openInterestBase: base ?? null,
          openInterestUsd: usd !== undefined ? Math.round(usd) : null,
          markPrice: optNum(item.markPrice),
        });
      }
      break;
    }
    case "okx": {
      const client = new OkxClient();
      const results = await Promise.allSettled(wanted.map(async (sym) => {
        const instId = perpMarketFor(exchange, sym);
        const rows = await client.getOpenInterest({ instType: "SWAP", instId });
        const row = rows[0] as { oi?: string; oiCcy?: string; oiUsd?: string } | undefined;
        if (!row) throw new Error("No open interest returned for " + instId);
        const usd = optNum(row.oiUsd);
        return {
          exchange, symbol: sym, contract: instId,
          openInterestBase: optNum(row.oiCcy) ?? null,
          openInterestUsd: usd !== undefined ? Math.round(usd) : null,
        } satisfies OpenInterestRow;
      }));
      for (const r of results) if (r.status === "fulfilled") out.push(r.value);
      break;
    }
    case "bitget": {
      const client = new BitgetClient();
      const results = await Promise.allSettled(wanted.map(async (sym) => {
        const res = await client.getFuturesOpenInterest({ symbol: sym + "USDT", productType: "USDT-FUTURES" });
        const first = res.data.openInterestList?.[0];
        const base = optNum(first?.size);
        return {
          exchange, symbol: sym, contract: sym + "USDT",
          openInterestBase: base ?? null,
          openInterestUsd: null,
          note: "Bitget reports open interest in base units; USD value not provided.",
        } satisfies OpenInterestRow;
      }));
      for (const r of results) if (r.status === "fulfilled") out.push(r.value);
      break;
    }
    case "gate": {
      const list = await new GateClient().getFuturesContracts({ settle: "usdt" });
      const set = new Set(wanted);
      for (const item of list) {
        const name = item.name;
        if (!name || !name.endsWith("_USDT")) continue;
        const sym = name.slice(0, -5);
        if (!set.has(sym)) continue;
        const contracts = optNum(item.position_size);
        const mult = optNum(item.quanto_multiplier);
        const mark = optNum(item.mark_price);
        const base = contracts !== undefined && mult ? contracts * mult : undefined;
        out.push({
          exchange, symbol: sym, contract: name,
          openInterestBase: base !== undefined ? round(base, 6) : null,
          openInterestUsd: base !== undefined && mark ? Math.round(base * mark) : null,
          markPrice: mark,
          note: "Gate reports open interest in contracts; converted with quanto_multiplier.",
        });
      }
      break;
    }
    case "kucoin": {
      const client = new KucoinFuturesClient();
      const results = await Promise.allSettled(wanted.map(async (sym) => {
        const contract = perpMarketFor(exchange, sym);
        const res = await client.getSymbol({ symbol: contract });
        const d = res.data;
        const lots = optNum(d?.openInterest);
        const mult = optNum(d?.multiplier);
        const mark = optNum(d?.markPrice);
        const base = lots !== undefined && mult ? lots * mult : undefined;
        return {
          exchange, symbol: sym, contract,
          openInterestBase: base !== undefined ? round(base, 6) : null,
          openInterestUsd: base !== undefined && mark ? Math.round(base * mark) : null,
          markPrice: mark,
          note: "KuCoin reports open interest in lots; converted with the contract multiplier.",
        } satisfies OpenInterestRow;
      }));
      for (const r of results) if (r.status === "fulfilled") out.push(r.value);
      break;
    }
    case "kraken": {
      const res = await new KrakenDerivativesClient().getTickers();
      const set = new Set(wanted);
      for (const item of res.tickers) {
        const upper = item.symbol.toUpperCase();
        if (!upper.startsWith("PF_") || !upper.endsWith("USD")) continue;
        const rawBase = upper.slice(3, -3);
        const sym = rawBase === "XBT" ? "BTC" : rawBase;
        if (!set.has(sym)) continue;
        const base = optNum(item.openInterest);
        const mark = optNum(item.markPrice);
        out.push({
          exchange, symbol: sym, contract: item.symbol,
          openInterestBase: base ?? null,
          openInterestUsd: base !== undefined && mark ? Math.round(base * mark) : null,
          markPrice: mark,
        });
      }
      break;
    }
    case "htx": {
      const res = await new HtxFuturesClient().getLinearSwapOpenInterest();
      const set = new Set(wanted);
      for (const item of res.data) {
        if (!item.contract_code.endsWith("-USDT")) continue;
        const sym = item.contract_code.slice(0, -5);
        if (!set.has(sym)) continue;
        const base = optNum(item.amount);
        const usd = optNum(item.value);
        out.push({
          exchange, symbol: sym, contract: item.contract_code,
          openInterestBase: base ?? null,
          openInterestUsd: usd !== undefined ? Math.round(usd) : null,
        });
      }
      break;
    }
    case "coinbase": {
      const set = new Set(wanted);
      for (const { sym, p } of await loadCoinbasePerps()) {
        if (!set.has(sym)) continue;
        const d = p.future_product_details;
        const contracts = optNum(d?.open_interest) ?? optNum(d?.perpetual_details?.open_interest);
        const size = optNum(d?.contract_size);
        const price = optNum(p.price);
        const base = contracts !== undefined && size ? contracts * size : undefined;
        out.push({
          exchange, symbol: sym, contract: p.product_id,
          openInterestBase: base !== undefined ? round(base, 6) : null,
          openInterestUsd: base !== undefined && price ? Math.round(base * price) : null,
          markPrice: price,
          note: "Coinbase reports open interest in contracts; converted with contract_size.",
        });
      }
      break;
    }
  }
  return out;
}
