import { MainClient as BinanceClient } from "binance";
import { RestClientV5 as BybitClient } from "bybit-api";
import { RestClient as OkxClient } from "okx-api";
import { RestClientV2 as BitgetClient } from "bitget-api";
import { SpotClient as KucoinSpotClient } from "kucoin-api";
import { RestClient as GateClient } from "gateio-api";
import { CBAdvancedTradeClient } from "coinbase-api";
import { SpotClient as KrakenSpotClient } from "@siebly/kraken-api";
import { SpotClient as HtxSpotClient } from "@siebly/htx-api";
import type {
  BookLevel,
  ExchangeId,
  HyperliquidPerpSnapshot,
  NormalizedOrderBook,
} from "./types.js";
import {
  hyperliquidClient,
  hyperliquidOnlyMessage,
  isHyperliquidOnlySymbol,
  loadHyperliquidPerpUniverse,
  resolveHyperliquidMarket,
  resolveHyperliquidPerpCoins,
} from "./hyperliquid-symbols.js";

export { hyperliquidOnlyMessage, isHyperliquidOnlySymbol } from "./hyperliquid-symbols.js";

export interface ExchangeDescriptor {
  id: ExchangeId;
  name: string;
  marketFormat: string;
  sdk: string;
  capabilities: string[];
}

export const EXCHANGE_DESCRIPTORS: readonly ExchangeDescriptor[] = [
  {
    id: "hyperliquid",
    name: "Hyperliquid",
    marketFormat: "BTC-PERP",
    sdk: "@siebly/hyperliquid-api",
    capabilities: ["quotes", "orderbook", "orderbook_depth", "perp_candles", "perp_funding", "open_interest", "recent_trades", "technical_indicators", "performance_comparison", "exchange_status"],
  },
  {
    id: "binance",
    name: "Binance",
    marketFormat: "BTCUSDT",
    sdk: "binance",
    capabilities: ["quotes", "orderbook", "orderbook_depth", "spot_candles", "perp_candles", "perp_funding", "open_interest", "recent_trades", "technical_indicators", "performance_comparison", "exchange_status"],
  },
  {
    id: "bybit",
    name: "Bybit",
    marketFormat: "BTCUSDT",
    sdk: "bybit-api",
    capabilities: ["quotes", "orderbook", "orderbook_depth", "spot_candles", "perp_candles", "perp_funding", "open_interest", "recent_trades", "technical_indicators", "performance_comparison", "exchange_status", "options"],
  },
  {
    id: "okx",
    name: "OKX",
    marketFormat: "BTC-USDT",
    sdk: "okx-api",
    capabilities: ["quotes", "orderbook", "orderbook_depth", "spot_candles", "perp_candles", "perp_funding", "open_interest", "recent_trades", "technical_indicators", "performance_comparison", "exchange_status", "options"],
  },
  {
    id: "bitget",
    name: "Bitget",
    marketFormat: "BTCUSDT",
    sdk: "bitget-api",
    capabilities: ["quotes", "orderbook", "orderbook_depth", "spot_candles", "perp_candles", "perp_funding", "open_interest", "recent_trades", "technical_indicators", "performance_comparison", "exchange_status"],
  },
  {
    id: "kucoin",
    name: "KuCoin",
    marketFormat: "BTC-USDT",
    sdk: "kucoin-api",
    capabilities: ["quotes", "orderbook", "orderbook_depth", "spot_candles", "perp_candles", "perp_funding", "open_interest", "recent_trades", "technical_indicators", "performance_comparison", "exchange_status"],
  },
  {
    id: "gate",
    name: "Gate.io",
    marketFormat: "BTC_USDT",
    sdk: "gateio-api",
    capabilities: ["quotes", "orderbook", "orderbook_depth", "spot_candles", "perp_candles", "perp_funding", "open_interest", "recent_trades", "technical_indicators", "performance_comparison", "exchange_status", "options"],
  },
  {
    id: "coinbase",
    name: "Coinbase",
    marketFormat: "BTC-USD",
    sdk: "coinbase-api",
    capabilities: ["quotes", "orderbook", "orderbook_depth", "spot_candles", "perp_funding", "open_interest", "recent_trades", "technical_indicators", "performance_comparison", "exchange_status"],
  },
  {
    id: "kraken",
    name: "Kraken",
    marketFormat: "XBTUSD",
    sdk: "@siebly/kraken-api",
    capabilities: ["quotes", "orderbook", "orderbook_depth", "spot_candles", "perp_funding", "open_interest", "recent_trades", "technical_indicators", "performance_comparison", "exchange_status"],
  },
  {
    id: "htx",
    name: "HTX",
    marketFormat: "btcusdt",
    sdk: "@siebly/htx-api",
    capabilities: ["quotes", "orderbook", "orderbook_depth", "spot_candles", "perp_funding", "open_interest", "recent_trades", "technical_indicators", "performance_comparison", "exchange_status"],
  },
];

function parseTupleLevels(
  rows: ReadonlyArray<ReadonlyArray<string | number>>,
): BookLevel[] {
  const levels: BookLevel[] = [];
  for (const row of rows) {
    const price = Number(row[0]);
    const size = Number(row[1]);
    if (Number.isFinite(price) && Number.isFinite(size) && price > 0 && size > 0) {
      levels.push({ price, size });
    }
  }
  return levels;
}

export function normalizeBase(symbol: string): string {
  return symbol
    .trim()
    .toUpperCase()
    .replace(/[-/_]?(USDT|USDC|USD|PERP)$/, "");
}

export async function fetchExchangeOrderBook(
  exchange: ExchangeId,
  rawSymbol: string,
  depth = 50,
): Promise<NormalizedOrderBook> {
  if (exchange !== "hyperliquid" && isHyperliquidOnlySymbol(rawSymbol)) {
    throw new Error(hyperliquidOnlyMessage(rawSymbol));
  }
  const base = normalizeBase(rawSymbol);
  const started = performance.now();

  switch (exchange) {
    case "hyperliquid": {
      const client = hyperliquidClient();
      const hl = await resolveHyperliquidMarket(rawSymbol);
      const book = await client.getOrderBook({ coin: hl.coin });
      if (!book || !book.levels) {
        throw new Error(`No order book returned for ${hl.coin} on Hyperliquid`);
      }
      const [rawBids, rawAsks] = book.levels;
      if (rawBids.length === 0 && rawAsks.length === 0) {
        throw new Error(`The order book for ${hl.coin} on Hyperliquid is empty (the market may be delisted)`);
      }
      return {
        exchange,
        market: hl.market,
        symbol: hl.coin,
        bids: rawBids.map((l) => ({ price: Number(l.px), size: Number(l.sz) })),
        asks: rawAsks.map((l) => ({ price: Number(l.px), size: Number(l.sz) })),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }

    case "binance": {
      const client = new BinanceClient();
      const market = `${base}USDT`;
      const book = await client.getOrderBook({
        symbol: market,
        limit: Math.min(depth, 500),
      });
      return {
        exchange,
        market,
        symbol: base,
        bids: parseTupleLevels(book.bids),
        asks: parseTupleLevels(book.asks),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }

    case "bybit": {
      const client = new BybitClient();
      const market = `${base}USDT`;
      const res = await client.getOrderbook({
        category: "spot",
        symbol: market,
        limit: Math.min(depth, 200),
      });
      if (res.retCode !== 0 || !Array.isArray(res.result?.b) || !Array.isArray(res.result?.a)) {
        throw new Error(`No order book returned for ${market} on Bybit: ${res.retMsg} (code ${res.retCode})`);
      }
      return {
        exchange,
        market,
        symbol: base,
        bids: parseTupleLevels(res.result.b),
        asks: parseTupleLevels(res.result.a),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }

    case "okx": {
      const client = new OkxClient();
      const market = `${base}-USDT`;
      const books = await client.getOrderBook({
        instId: market,
        sz: String(Math.min(depth, 400)),
      });
      const first = books[0];
      if (!first) {
        throw new Error(`No order book returned for ${market} on OKX`);
      }
      return {
        exchange,
        market,
        symbol: base,
        bids: parseTupleLevels(first.bids),
        asks: parseTupleLevels(first.asks),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }

    case "bitget": {
      const client = new BitgetClient();
      const market = `${base}USDT`;
      const res = await client.getSpotOrderBookDepth({
        symbol: market,
        type: "step0",
        limit: String(Math.min(depth, 150)),
      });
      return {
        exchange,
        market,
        symbol: base,
        bids: parseTupleLevels(res.data.bids),
        asks: parseTupleLevels(res.data.asks),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }

    case "kucoin": {
      const client = new KucoinSpotClient();
      const market = `${base}-USDT`;
      const res = await client.getOrderBookLevel100({ symbol: market });
      if (!res.data || !Array.isArray(res.data.bids) || !Array.isArray(res.data.asks)) {
        throw new Error(`No order book returned for ${market} on KuCoin`);
      }
      return {
        exchange,
        market,
        symbol: base,
        bids: parseTupleLevels(res.data.bids),
        asks: parseTupleLevels(res.data.asks),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }

    case "gate": {
      const client = new GateClient();
      const market = `${base}_USDT`;
      const book = await client.getSpotOrderBook({
        currency_pair: market,
        limit: Math.min(depth, 100),
      });
      return {
        exchange,
        market,
        symbol: base,
        bids: parseTupleLevels(book.bids),
        asks: parseTupleLevels(book.asks),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }

    case "coinbase": {
      const client = new CBAdvancedTradeClient();
      const market = `${base}-USD`;
      const res = await client.getPublicProductBook({
        product_id: market,
        limit: Math.min(depth, 200),
      });
      return {
        exchange,
        market,
        symbol: base,
        bids: res.pricebook.bids.map((l) => ({
          price: Number(l.price),
          size: Number(l.size),
        })),
        asks: res.pricebook.asks.map((l) => ({
          price: Number(l.price),
          size: Number(l.size),
        })),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }

    case "kraken": {
      const client = new KrakenSpotClient();
      const krakenBase = base === "BTC" ? "XBT" : base;
      const market = `${krakenBase}USD`;
      const res = await client.getOrderBook({
        pair: market,
        count: Math.min(depth, 500),
      });
      const pairKey = Object.keys(res.result)[0];
      if (!pairKey) {
        throw new Error(`No order book returned for ${market} on Kraken`);
      }
      const book = res.result[pairKey];
      return {
        exchange,
        market: pairKey,
        symbol: base,
        bids: parseTupleLevels(book.bids),
        asks: parseTupleLevels(book.asks),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }

    case "htx": {
      const client = new HtxSpotClient();
      const market = `${base.toLowerCase()}usdt`;
      const res = await client.getMarketDepth({
        symbol: market,
        type: "step0",
        depth: 20,
      });
      return {
        exchange,
        market: market.toUpperCase(),
        symbol: base,
        bids: parseTupleLevels(res.tick.bids),
        asks: parseTupleLevels(res.tick.asks),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }
  }
}

export interface HyperliquidPerpsResult {
  markets: HyperliquidPerpSnapshot[];
  /** Requested coins that are Hyperliquid spot pairs, which have no perpetual snapshot. */
  spotCoins: string[];
  /** Requested coins that could not be resolved. */
  unknownCoins: string[];
}

export async function fetchHyperliquidPerps(
  coins?: string[],
  limit = 15,
): Promise<HyperliquidPerpsResult> {
  const universe = await loadHyperliquidPerpUniverse();
  const filtered = coins !== undefined && coins.length > 0;
  const resolved = filtered ? await resolveHyperliquidPerpCoins(coins) : null;

  const rows: HyperliquidPerpSnapshot[] = [];
  for (const entry of universe) {
    if (entry.isDelisted) continue;
    if (resolved && !resolved.coins.has(entry.coin)) continue;
    const ctx = entry.ctx;
    const fundingRate1h = Number(ctx.funding);
    rows.push({
      coin: entry.coin,
      midPrice: ctx.midPx ? Number(ctx.midPx) : null,
      markPrice: Number(ctx.markPx),
      oraclePrice: Number(ctx.oraclePx),
      fundingRate1h,
      fundingRateAnnualisedPct: Number((fundingRate1h * 24 * 365 * 100).toFixed(2)),
      openInterest: Number(ctx.openInterest),
      dayNotionalVolumeUsd: Math.round(Number(ctx.dayNtlVlm)),
      ...(entry.dex ? { dex: entry.dex } : {}),
    });
  }

  rows.sort((a, b) => b.dayNotionalVolumeUsd - a.dayNotionalVolumeUsd);
  return {
    markets: resolved ? rows : rows.slice(0, limit),
    spotCoins: resolved?.spot ?? [],
    unknownCoins: resolved?.unknown ?? [],
  };
}

/** Remove SDK developer hints that are not useful to an MCP client. */
export function stripSdkHints(message: string): string {
  return message
    .replace(/\s*Call refreshAssetMetadata\(\) after a new listing\.?/g, "")
    .trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readText(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.trim() !== "" && value !== "OK" ? value : undefined;
}

/**
 * Turn an exchange failure into a readable message. Several Siebly SDKs reject
 * with a plain response object rather than an Error, which String() renders as
 * "[object Object]".
 */
export function formatExchangeError(reason: unknown): string {
  if (reason instanceof Error) return stripSdkHints(reason.message);
  if (typeof reason === "string") return reason;
  if (!isRecord(reason)) return String(reason);

  const body = isRecord(reason.body) ? reason.body : undefined;
  const messages: string[] = [];
  const push = (value: string | undefined) => {
    if (value && !messages.includes(value)) messages.push(value);
  };
  for (const key of ["retMsg", "msg", "message", "error"]) push(readText(reason, key));
  if (body) {
    for (const key of ["err-msg", "err_msg", "message", "msg"]) push(readText(body, key));
  }
  if (messages.length === 0) {
    try {
      return JSON.stringify(reason) ?? "Unknown exchange error";
    } catch {
      return "Unknown exchange error";
    }
  }
  const code = body?.["err-code"] ?? body?.code ?? reason.retCode ?? reason.code;
  return typeof code === "string" || typeof code === "number"
    ? messages.join(": ") + " (code " + String(code) + ")"
    : messages.join(": ");
}
