import type { RestClient as HyperliquidClient } from "@siebly/hyperliquid-api";
import { MainClient as BinanceClient } from "binance";
import { RestClientV5 as BybitClient } from "bybit-api";
import { RestClient as OkxClient } from "okx-api";
import { RestClientV2 as BitgetClient } from "bitget-api";
import { SpotClient as KucoinSpotClient } from "kucoin-api";
import { RestClient as GateClient } from "gateio-api";
import { CBAdvancedTradeClient } from "coinbase-api";
import { SpotClient as KrakenSpotClient } from "@siebly/kraken-api";
import { SpotClient as HtxSpotClient } from "@siebly/htx-api";
import { hyperliquidClient, resolveHyperliquidMarket } from "./hyperliquid-symbols.js";
import {
  formatExchangeError,
  hyperliquidOnlyMessage,
  isHyperliquidOnlySymbol,
  normalizeBase,
} from "./exchanges.js";
import { ALL_EXCHANGES, type ExchangeId } from "./types.js";

type Result<F extends (...args: never[]) => Promise<unknown>> = Awaited<ReturnType<F>>;

export type TradeSide = "buy" | "sell";

export interface PublicTrade {
  id: string;
  /** Taker side: the side of the order that removed liquidity. */
  side: TradeSide;
  price: number;
  /** Quantity in base asset units. */
  size: number;
  /** price * size, in the market's quote currency. */
  notional: number;
  timestampMs: number;
  time: string;
}

export interface TradeSummary {
  count: number;
  buyCount: number;
  sellCount: number;
  buyVolume: number;
  sellVolume: number;
  totalVolume: number;
  /** Buy volume minus sell volume, in base asset units. */
  volumeDelta: number;
  buyNotional: number;
  sellNotional: number;
  totalNotional: number;
  vwap: number | null;
  lastPrice: number | null;
  high: number | null;
  low: number | null;
  from: string | null;
  to: string | null;
}

export interface ExchangeTrades {
  exchange: ExchangeId;
  market: string;
  quote: string;
  /** Number of recent trades examined before applying side and notional filters. */
  sampled: number;
  skipped: number;
  summary: TradeSummary;
  trades?: PublicTrade[];
  latencyMs: number;
}

export interface RecentTradesOptions {
  limit?: number;
  side?: TradeSide;
  minNotional?: number;
  includeTrades?: boolean;
}

type Candidate = PublicTrade | null;

function parseSide(value: string): TradeSide | null {
  switch (value.toLowerCase()) {
    case "buy":
    case "b":
      return "buy";
    case "sell":
    case "s":
      return "sell";
    default:
      return null;
  }
}

function toTrade(
  id: string | number,
  side: TradeSide | null,
  rawPrice: string | number,
  rawSize: string | number,
  rawTime: number,
): Candidate {
  const price = Number(rawPrice);
  const size = Number(rawSize);
  const timestampMs = Math.floor(rawTime);
  if (
    side === null ||
    !Number.isFinite(price) || price <= 0 ||
    !Number.isFinite(size) || size <= 0 ||
    !Number.isFinite(price * size) ||
    !Number.isFinite(timestampMs) || timestampMs <= 0 ||
    timestampMs > 8.64e15
  ) {
    return null;
  }
  return {
    id: String(id),
    side,
    price,
    size,
    notional: price * size,
    timestampMs,
    time: new Date(timestampMs).toISOString(),
  };
}

function rows<T>(value: readonly T[] | null | undefined, exchange: string): readonly T[] {
  if (!Array.isArray(value)) {
    throw new Error(`No trade list returned by ${exchange}`);
  }
  return value;
}

/**
 * Map each exchange's public trade format to one shape. Coinbase reports the
 * maker side of a trade, so its trades are inverted to the taker side.
 */
export const normaliseTrades = {
  hyperliquid(data: Result<HyperliquidClient["getRecentTrades"]>): Candidate[] {
    return rows(data, "Hyperliquid").map((t) =>
      toTrade(t.tid, t.side === "B" ? "buy" : t.side === "A" ? "sell" : null, t.px, t.sz, t.time),
    );
  },
  binance(data: Result<BinanceClient["getRecentTrades"]>): Candidate[] {
    return rows(data, "Binance").map((t) =>
      toTrade(t.id, t.isBuyerMaker ? "sell" : "buy", t.price, t.qty, t.time),
    );
  },
  bybit(data: Result<BybitClient["getPublicTradingHistory"]>): Candidate[] {
    if (data.retCode !== 0) {
      throw new Error(`Bybit trade request failed: ${data.retMsg} (code ${data.retCode})`);
    }
    return rows(data.result?.list, "Bybit").map((t) =>
      toTrade(t.execId, parseSide(String(t.side)), t.price, t.size, Number(t.time)),
    );
  },
  okx(data: Result<OkxClient["getTrades"]>): Candidate[] {
    return rows(data, "OKX").map((t) =>
      toTrade(t.tradeId, parseSide(t.side), t.px, t.sz, Number(t.ts)),
    );
  },
  bitget(data: Result<BitgetClient["getSpotRecentTrades"]>): Candidate[] {
    if (data.code !== "00000") {
      throw new Error(`Bitget trade request failed: ${data.msg} (code ${data.code})`);
    }
    return rows(data.data, "Bitget").map((t) =>
      toTrade(t.tradeId, parseSide(t.side), t.price, t.size, Number(t.ts)),
    );
  },
  kucoin(data: Result<KucoinSpotClient["getTradeHistories"]>): Candidate[] {
    // KuCoin timestamps are in nanoseconds.
    return rows(data.data, "KuCoin").map((t) =>
      toTrade(t.sequence, parseSide(t.side), t.price, t.size, t.time / 1_000_000),
    );
  },
  gate(data: Result<GateClient["getSpotTrades"]>): Candidate[] {
    return rows(data, "Gate.io").map((t) =>
      toTrade(
        t.id,
        parseSide(t.side),
        t.price,
        t.amount,
        t.create_time_ms ? Number(t.create_time_ms) : Number(t.create_time) * 1000,
      ),
    );
  },
  coinbase(data: Result<CBAdvancedTradeClient["getPublicMarketTrades"]>): Candidate[] {
    return rows(data.trades, "Coinbase").map((t) => {
      const maker = parseSide(t.side);
      const taker = maker === null ? null : maker === "buy" ? "sell" : "buy";
      return toTrade(t.trade_id, taker, t.price, t.size, Date.parse(t.time));
    });
  },
  kraken(data: Result<KrakenSpotClient["getRecentTrades"]>): { market: string; trades: Candidate[] } {
    if (data.error?.length) {
      throw new Error(`Kraken trade request failed: ${data.error.join(", ")}`);
    }
    const entry = Object.entries(data.result ?? {}).find(
      (e): e is [string, Exclude<typeof e[1], string>] => e[0] !== "last" && Array.isArray(e[1]),
    );
    if (!entry) throw new Error("No trade list returned by Kraken");
    const [market, list] = entry;
    return {
      market,
      trades: list.map((t) => {
        const [price, volume, time, side] = t;
        const id = t[6] !== undefined ? t[6] : `${time}:${price}:${volume}:${side}`;
        return toTrade(id, parseSide(side), price, volume, time * 1000);
      }),
    };
  },
  htx(data: Result<HtxSpotClient["getHistoryTrades"]>): Candidate[] {
    // HTX's generic id exceeds JavaScript's safe integer range; trade-id does not.
    return rows(data.data, "HTX").flatMap((group) =>
      rows(group.data, "HTX").map((t) =>
        toTrade(t["trade-id"], parseSide(t.direction), t.price, t.amount, t.ts),
      ),
    );
  },
};

/** Newest first. Numeric trade ids break ties between trades in the same millisecond. */
export function newestFirst(a: PublicTrade, b: PublicTrade): number {
  if (a.timestampMs !== b.timestampMs) return b.timestampMs - a.timestampMs;
  if (/^\d+$/.test(a.id) && /^\d+$/.test(b.id)) {
    const x = BigInt(a.id);
    const y = BigInt(b.id);
    return x === y ? 0 : x < y ? 1 : -1;
  }
  return 0;
}

function round(value: number, decimals: number): number {
  if (value === 0) return 0;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function summariseTrades(trades: readonly PublicTrade[]): TradeSummary {
  let buyCount = 0;
  let sellCount = 0;
  let buyVolume = 0;
  let sellVolume = 0;
  let buyNotional = 0;
  let sellNotional = 0;
  let high = -Infinity;
  let low = Infinity;
  let first = Infinity;
  let last: PublicTrade | undefined;

  for (const t of trades) {
    if (t.side === "buy") {
      buyCount++;
      buyVolume += t.size;
      buyNotional += t.notional;
    } else {
      sellCount++;
      sellVolume += t.size;
      sellNotional += t.notional;
    }
    high = Math.max(high, t.price);
    low = Math.min(low, t.price);
    first = Math.min(first, t.timestampMs);
    if (!last || newestFirst(t, last) < 0) last = t;
  }

  const totalVolume = buyVolume + sellVolume;
  const totalNotional = buyNotional + sellNotional;
  const vwap = totalVolume > 0 ? totalNotional / totalVolume : null;
  return {
    count: trades.length,
    buyCount,
    sellCount,
    buyVolume: round(buyVolume, 10),
    sellVolume: round(sellVolume, 10),
    totalVolume: round(totalVolume, 10),
    volumeDelta: round(buyVolume - sellVolume, 10),
    buyNotional: round(buyNotional, 4),
    sellNotional: round(sellNotional, 4),
    totalNotional: round(totalNotional, 4),
    vwap: vwap === null ? null : Number(vwap.toPrecision(12)),
    lastPrice: last?.price ?? null,
    high: trades.length ? high : null,
    low: trades.length ? low : null,
    from: trades.length ? new Date(first).toISOString() : null,
    to: last ? last.time : null,
  };
}

export function selectTrades(
  candidates: readonly Candidate[],
  options: RecentTradesOptions = {},
): { sample: PublicTrade[]; trades: PublicTrade[]; skipped: number } {
  const limit = options.limit ?? 20;
  const seen = new Set<string>();
  const valid: PublicTrade[] = [];
  let skipped = 0;
  for (const t of candidates) {
    if (!t) {
      skipped++;
      continue;
    }
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    valid.push(t);
  }
  if (candidates.length > 0 && valid.length === 0) {
    throw new Error("The exchange returned trades, but none had a valid price, size, side and time");
  }
  const sample = valid.sort(newestFirst).slice(0, limit);
  const trades = sample.filter(
    (t) =>
      (!options.side || t.side === options.side) &&
      (options.minNotional === undefined || t.notional >= options.minNotional),
  );
  return { sample, trades, skipped };
}

interface RawResult {
  market: string;
  quote: string;
  candidates: Candidate[];
}

async function loadTrades(exchange: ExchangeId, symbol: string, limit: number): Promise<RawResult> {
  if (exchange === "hyperliquid") {
    const hl = await resolveHyperliquidMarket(symbol);
    const client = hyperliquidClient();
    let quote = "USDC";
    if (hl.kind === "spot") {
      const pair = hl.market.split(" (")[0] ?? "";
      quote = pair.includes("/") ? pair.split("/")[1] ?? quote : quote;
    }
    const [data, collateral] = await Promise.all([
      client.getRecentTrades({ coin: hl.coin }),
      hl.kind === "hip3"
        ? Promise.all([client.getPerpAssetContexts({ dex: hl.dex }), client.getSpotMetadata()])
        : Promise.resolve(null),
    ]);
    if (collateral) {
      const [[meta], spot] = collateral;
      quote = spot.tokens.find((t) => t.index === meta.collateralToken)?.name ?? "unknown";
    }
    return { market: hl.market, quote, candidates: normaliseTrades.hyperliquid(data) };
  }
  if (isHyperliquidOnlySymbol(symbol)) {
    throw new Error(hyperliquidOnlyMessage(symbol));
  }
  const base = normalizeBase(symbol);
  if (!base || !/^[A-Z0-9]+$/.test(base)) {
    throw new Error(`Invalid symbol "${symbol}". Use a base asset such as BTC or ETH.`);
  }

  switch (exchange) {
    case "binance": {
      const market = `${base}USDT`;
      const data = await new BinanceClient().getRecentTrades({ symbol: market, limit });
      return { market, quote: "USDT", candidates: normaliseTrades.binance(data) };
    }
    case "bybit": {
      const market = `${base}USDT`;
      // Bybit returns at most 60 recent spot trades.
      const data = await new BybitClient().getPublicTradingHistory({
        category: "spot",
        symbol: market,
        limit: Math.min(limit, 60),
      });
      return { market, quote: "USDT", candidates: normaliseTrades.bybit(data) };
    }
    case "okx": {
      const market = `${base}-USDT`;
      const data = await new OkxClient().getTrades({ instId: market, limit: limit });
      return { market, quote: "USDT", candidates: normaliseTrades.okx(data) };
    }
    case "bitget": {
      const market = `${base}USDT`;
      const data = await new BitgetClient().getSpotRecentTrades({ symbol: market, limit: String(limit) });
      return { market, quote: "USDT", candidates: normaliseTrades.bitget(data) };
    }
    case "kucoin": {
      const market = `${base}-USDT`;
      const data = await new KucoinSpotClient().getTradeHistories({ symbol: market });
      return { market, quote: "USDT", candidates: normaliseTrades.kucoin(data) };
    }
    case "gate": {
      const market = `${base}_USDT`;
      const data = await new GateClient().getSpotTrades({ currency_pair: market, limit });
      return { market, quote: "USDT", candidates: normaliseTrades.gate(data) };
    }
    case "coinbase": {
      const market = `${base}-USD`;
      const data = await new CBAdvancedTradeClient().getPublicMarketTrades({ product_id: market, limit });
      return { market, quote: "USD", candidates: normaliseTrades.coinbase(data) };
    }
    case "kraken": {
      const pair = `${base === "BTC" ? "XBT" : base}USD`;
      const data = await new KrakenSpotClient().getRecentTrades({ pair, count: limit });
      const { market, trades } = normaliseTrades.kraken(data);
      return { market, quote: "USD", candidates: trades };
    }
    case "htx": {
      const market = `${base.toLowerCase()}usdt`;
      const data = await new HtxSpotClient().getHistoryTrades({ symbol: market, size: limit });
      return { market: market.toUpperCase(), quote: "USDT", candidates: normaliseTrades.htx(data) };
    }
  }
}

async function withTimeout<T>(promise: Promise<T>, ms: number, exchange: ExchangeId): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${exchange} did not return trades within ${ms / 1000} seconds`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function fetchRecentTrades(
  symbol: string,
  exchanges?: readonly ExchangeId[],
  options: RecentTradesOptions = {},
) {
  const limit = options.limit ?? 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new Error("limit must be an integer between 1 and 100");
  }
  const targets = [...new Set(exchanges && exchanges.length > 0 ? exchanges : ALL_EXCHANGES)];
  const collected = new Map<ExchangeId, PublicTrade[]>();

  const settled = await Promise.allSettled(
    targets.map(async (exchange): Promise<ExchangeTrades> => {
      const started = performance.now();
      const raw = await withTimeout(loadTrades(exchange, symbol, limit), 15_000, exchange);
      const { sample, trades, skipped } = selectTrades(raw.candidates, options);
      collected.set(exchange, trades);
      return {
        exchange,
        market: raw.market,
        quote: raw.quote,
        sampled: sample.length,
        skipped,
        summary: summariseTrades(trades),
        ...(options.includeTrades === false ? {} : { trades }),
        latencyMs: Math.round(performance.now() - started),
      };
    }),
  );

  const results: ExchangeTrades[] = [];
  const errors: { exchange: ExchangeId; error: string }[] = [];
  settled.forEach((outcome, i) => {
    if (outcome.status === "fulfilled") results.push(outcome.value);
    else errors.push({ exchange: targets[i]!, error: formatExchangeError(outcome.reason) });
  });

  const merged = results
    .flatMap((r) => (collected.get(r.exchange) ?? []).map((trade) => ({ exchange: r.exchange, trade })))
    .sort((a, b) => b.trade.timestampMs - a.trade.timestampMs);
  const all = merged.map((m) => m.trade);
  const totals = summariseTrades(all);

  return {
    requestedExchanges: targets.length,
    succeeded: results.length,
    results,
    combined: {
      count: totals.count,
      buyVolume: totals.buyVolume,
      sellVolume: totals.sellVolume,
      volumeDelta: totals.volumeDelta,
      totalVolume: totals.totalVolume,
      buyNotional: totals.buyNotional,
      sellNotional: totals.sellNotional,
      totalNotional: totals.totalNotional,
      vwap: totals.vwap,
      from: totals.from,
      to: totals.to,
      latest: merged[0]
        ? { exchange: merged[0].exchange, price: merged[0].trade.price, time: merged[0].trade.time, side: merged[0].trade.side }
        : null,
    },
    note: "Each exchange covers its own recent sample window. Combined notional treats USD, USDT and USDC as equivalent.",
    errors,
  };
}
