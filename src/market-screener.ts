import { randomUUID } from "node:crypto";
import { ALL_EXCHANGES, type ExchangeId } from "./types.js";
import { formatExchangeError } from "./exchanges.js";
import {
  RestClient as HyperliquidClient,
  type PerpMetaAndAssetContexts,
} from "@siebly/hyperliquid-api";
import { MainClient as BinanceClient } from "binance";
import {
  RestClientV5 as BybitClient,
  type GetTickersParamsV5,
} from "bybit-api";
import { RestClient as OkxClient } from "okx-api";
import { RestClientV2 as BitgetClient } from "bitget-api";
import { SpotClient as KucoinClient, type AllTickersItem } from "kucoin-api";
import { RestClient as GateClient } from "gateio-api";
import {
  CBAdvancedTradeClient as CoinbaseClient,
  type GetAdvTradePublicProductsRequest,
} from "coinbase-api";
import {
  SpotClient as KrakenClient,
  type SpotAssetPair,
} from "@siebly/kraken-api";
import { SpotClient as HtxClient } from "@siebly/htx-api";

const EXCHANGES = [
  "hyperliquid",
  "binance",
  "bybit",
  "okx",
  "bitget",
  "kucoin",
  "gateio",
  "coinbase",
  "kraken",
  "htx",
] as const;
type Exchange = (typeof EXCHANGES)[number];
type Numeric = string | number | null | undefined;

export interface ScreenerTicker {
  asset: string;
  exchange: ExchangeId;
  symbol: string;
  quote: "USD" | "USDC" | "USDT";
  market: "spot" | "perpetual";
  price: number;
  change24hPercent: number | null;
  high24h: number | null;
  low24h: number | null;
  range24hPercent: number | null;
  rangePositionPercent: number | null;
  quoteVolume24h: number | null;
  bid: number | null;
  ask: number | null;
  spreadBps: number | null;
  fundingRate: number | null;
}

interface RawTicker {
  symbol: string;
  price: Numeric;
  change?: Numeric;
  open?: Numeric;
  high?: Numeric;
  low?: Numeric;
  volume?: Numeric;
  quoteVolume?: Numeric;
  bid?: Numeric;
  ask?: Numeric;
  fundingRate?: Numeric;
  asset?: string;
}
function num(value: Numeric): number | null {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function extraNumber(record: object, key: string): number | null {
  const entry = Object.entries(record).find(([name]) => name === key);
  const value: unknown = entry?.[1];
  return typeof value === "string" || typeof value === "number"
    ? num(value)
    : null;
}

function times(value: Numeric, factor: number): number | null {
  const n = num(value);
  return n === null ? null : n * factor;
}

function check(ok: boolean, message: unknown): void {
  if (!ok)
    throw new Error(
      typeof message === "string" ? message : JSON.stringify(message),
    );
}

const kraken = new KrakenClient();
let krakenPairs: Promise<Record<string, SpotAssetPair>> | undefined;

function getKrakenPairs() {
  if (!krakenPairs) {
    krakenPairs = kraken
      .getAssetPairs()
      .then((res) => {
        check(!res.error?.length, res.error);
        return res.result;
      })
      .catch((error: unknown) => {
        krakenPairs = undefined;
        throw error;
      });
  }
  return krakenPairs;
}

function quoteFor(exchange: Exchange): ScreenerTicker["quote"] {
  return exchange === "hyperliquid"
    ? "USDC"
    : exchange === "coinbase" || exchange === "kraken"
      ? "USD"
      : "USDT";
}

function assetFor(exchange: Exchange, symbol: string): string | null {
  if (exchange === "hyperliquid") return symbol;
  const quote = quoteFor(exchange);
  let suffix = quote as string;
  if (["okx", "kucoin", "coinbase"].includes(exchange)) suffix = "-" + quote;
  else if (exchange === "gateio") suffix = "_" + quote;
  else if (exchange === "kraken") suffix = "/" + quote;
  else if (exchange === "htx") suffix = quote.toLowerCase();
  if (!symbol.endsWith(suffix)) return null;
  let asset = symbol.slice(0, -suffix.length);
  if (exchange === "htx") asset = asset.toUpperCase();
  if (exchange === "kraken" && asset === "XBT") asset = "BTC";
  if (exchange === "kraken" && asset === "XDG") asset = "DOGE";
  return asset || null;
}

// Read all markets in bulk so the screener can discover coins without a watchlist.
async function requestTickers(
  exchange: Exchange,
  hyperliquidMarket: HyperliquidMarket,
  includeHip3: boolean,
): Promise<Map<string, RawTicker>> {
  const result = new Map<string, RawTicker>();
  const add = (
    symbol: string,
    raw: Omit<RawTicker, "symbol">,
    mapped?: string,
  ) => {
    const asset = mapped ?? assetFor(exchange, symbol);
    if (asset) result.set(symbol, { symbol, ...raw, asset });
  };

  switch (exchange) {
    case "hyperliquid": {
      if (hyperliquidMarket === "spot") {
        const [meta, contexts] = await new HyperliquidClient().getSpotAssetContexts();
        const tokens = new Map(meta.tokens.map((t) => [t.index, t.name]));
        const byCoin = new Map(contexts.map((c) => [c.coin, c]));
        for (const pair of meta.universe) {
          const c = byCoin.get(pair.name);
          if (!c || tokens.get(pair.tokens[1]) !== "USDC") continue;
          const asset = tokens.get(pair.tokens[0]);
          if (!asset) continue;
          const price = c.midPx ?? c.markPx;
          add(pair.name, { price, open: c.prevDayPx, volume: c.dayBaseVlm, quoteVolume: c.dayNtlVlm }, asset);
        }
        break;
      }
      const [meta, contexts]: PerpMetaAndAssetContexts =
        await new HyperliquidClient().getPerpAssetContexts();
      meta.universe.forEach((asset, i) => {
        const c = contexts[i];
        if (!c || asset.isDelisted) return;
        const price = c.midPx ?? c.markPx;
        add(asset.name, {
          price,
          open: c.prevDayPx,
          volume: c.dayBaseVlm,
          fundingRate: c.funding,
          quoteVolume: c.dayNtlVlm,
        });
      });
      const hlClient = new HyperliquidClient();
      if (includeHip3) {
        const [dexs, spot] = await Promise.all([
          hlClient.getPerpDexs(),
          hlClient.getSpotMetadata(),
        ]);
        const tokens = new Map(spot.tokens.map((t) => [t.index, t.name]));
        const names = dexs.flatMap((d) => (d ? [d.name] : []));
        for (let i = 0; i < names.length; i += 3) {
          const batch = names.slice(i, i + 3);
          const values = await Promise.all(
            batch.map((dex) => hlClient.getPerpAssetContexts({ dex })),
          );
          for (const [m, cs] of values) {
            if (tokens.get(m.collateralToken) !== "USDC") continue;
            m.universe.forEach((asset, i) => {
              const c = cs[i];
              if (!c || asset.isDelisted) return;
              add(asset.name, {
                price: c.midPx ?? c.markPx,
                open: c.prevDayPx,
                volume: c.dayBaseVlm,
                quoteVolume: c.dayNtlVlm,
                fundingRate: c.funding,
              });
            });
          }
        }
      }
      break;
    }
    case "binance": {
      const tickers = await new BinanceClient().get24hrChangeStatistics({
        type: "FULL",
      });
      for (const t of tickers) {
        if (!("priceChangePercent" in t)) continue;
        add(t.symbol, {
          price: t.lastPrice,
          bid: t.bidPrice,
          ask: t.askPrice,
          change: t.priceChangePercent,
          high: t.highPrice,
          low: t.lowPrice,
          volume: t.volume,
          quoteVolume: t.quoteVolume,
        });
      }
      break;
    }
    case "bybit": {
      const params: GetTickersParamsV5<"spot"> = { category: "spot" };
      const res = await new BybitClient().getTickers(params);
      check(res.retCode === 0, res.retMsg);
      for (const t of res.result.list) {
        add(t.symbol, {
          price: t.lastPrice,
          bid: t.bid1Price,
          ask: t.ask1Price,
          change: times(t.price24hPcnt, 100),
          high: t.highPrice24h,
          low: t.lowPrice24h,
          volume: t.volume24h,
          quoteVolume: t.turnover24h,
        });
      }
      break;
    }
    case "okx": {
      const tickers = await new OkxClient().getTickers({ instType: "SPOT" });
      for (const t of tickers) {
        add(t.instId, {
          price: t.last,
          bid: t.bidPx,
          ask: t.askPx,
          open: t.open24h,
          high: t.high24h,
          low: t.low24h,
          volume: t.vol24h,
          quoteVolume: t.volCcy24h,
        });
      }
      break;
    }
    case "bitget": {
      const bitget = new BitgetClient();
      const [res, info] = await Promise.all([
        bitget.getSpotTicker(),
        bitget.getSpotSymbolInfo(),
      ]);
      check(res.code === "00000", res.msg);
      check(info.code === "00000", info.msg);
      const allowed = new Map(
        info.data
          .filter(
            (p) =>
              p.quoteCoin === "USDT" &&
              p.status === "online" &&
              p.areaSymbol !== "yes",
          )
          .map((p) => [p.symbol, p.baseCoin.toUpperCase()]),
      );
      for (const t of res.data) {
        const asset = allowed.get(t.symbol);
        if (!asset) continue;
        const symbol = t.symbol;
        add(
          symbol,
          {
            price: t.lastPr,
            bid: t.bidPr,
            ask: t.askPr,
            open: t.open,
            high: t.high24h,
            low: t.low24h,
            volume: t.baseVolume,
            quoteVolume: t.quoteVolume,
          },
          asset,
        );
      }
      break;
    }
    case "kucoin": {
      const res = await new KucoinClient().getTickers();
      check(res.code === "200000", res.code);
      // KuCoin returns this bulk ticker format; supported SDK versions may declare the single-ticker type.
      const tickers = res.data.ticker as unknown as AllTickersItem[];
      for (const t of tickers) {
        add(t.symbol, {
          price: t.last,
          bid: t.buy,
          ask: t.sell,
          change: times(t.changeRate, 100),
          high: t.high,
          low: t.low,
          volume: t.vol,
          quoteVolume: t.volValue,
        });
      }
      break;
    }
    case "gateio": {
      const tickers = await new GateClient().getSpotTicker();
      for (const t of tickers) {
        add(t.currency_pair, {
          price: t.last,
          bid: t.highest_bid,
          ask: t.lowest_ask,
          change: t.change_percentage,
          high: t.high_24h,
          low: t.low_24h,
          volume: t.base_volume,
          quoteVolume: t.quote_volume,
        });
      }
      break;
    }
    case "coinbase": {
      const cb = new CoinbaseClient();
      const size = 250;
      for (let offset = 0; ; offset += size) {
        if (offset >= size * 40) throw new Error("Coinbase returned too many product pages.");
        const params: GetAdvTradePublicProductsRequest = {
          product_type: "SPOT",
          limit: size,
          offset,
        };
        const res = await cb.getPublicProducts(params);
        for (const t of res.products) {
          if (
            t.quote_currency_id !== "USD" ||
            t.is_disabled ||
            t.trading_disabled
          )
            continue;
          add(
            t.product_id,
            {
              price: t.price,
              change: t.price_percentage_change_24h,
              high: extraNumber(t, "high_24h"),
              low: extraNumber(t, "low_24h"),
              volume: t.volume_24h,
              quoteVolume: t.approximate_quote_24h_volume,
              bid: extraNumber(t, "best_bid_price"),
              ask: extraNumber(t, "best_ask_price"),
            },
            t.base_currency_id,
          );
        }
        if (res.products.length < size) break;
      }
      break;
    }
    case "kraken": {
      const [pairs, res] = await Promise.all([
        getKrakenPairs(),
        kraken.getTicker(),
      ]);
      check(!res.error?.length, res.error);
      const krakenAssets = new Set<string>();
      for (const [key, t] of Object.entries(res.result)) {
        const pair = pairs[key];
        if (!pair?.wsname || (pair.status && pair.status !== "online"))
          continue;
        const asset = assetFor("kraken", pair.wsname);
        if (!asset || krakenAssets.has(asset)) continue;
        krakenAssets.add(asset);
        // Kraken's opening price is the start of the current UTC day,
        // so the Spot ticker does not provide a rolling 24-hour change.
        result.set(key, {
          asset,
          symbol: key,
          price: t.c[0],
          bid: t.b[0],
          ask: t.a[0],
          high: t.h[1],
          low: t.l[1],
          volume: t.v[1],
          quoteVolume:
            num(t.v[1]) !== null && num(t.p[1]) !== null
              ? Number(t.v[1]) * Number(t.p[1])
              : null,
        });
      }
      break;
    }
    case "htx": {
      const htx = new HtxClient();
      const [res, settings] = await Promise.all([
        htx.getTickers(),
        htx.getSymbolsSettings(),
      ]);
      check(res.status === "ok", res.status);
      check(settings.status === "ok", settings.status);
      const symbols = new Map(
        settings.data
          .filter(
            (p) =>
              p.qc === "usdt" &&
              p.state === "online" &&
              typeof p.bc === "string",
          )
          .map((p) => [p.symbol, String(p.bc).toUpperCase()]),
      );
      for (const t of res.data) {
        const asset = symbols.get(t.symbol);
        if (!asset) continue;
        add(
          t.symbol,
          {
            price: t.close,
            open: t.open,
            high: t.high,
            low: t.low,
            volume: t.amount,
            quoteVolume: t.vol,
            bid: t.bid,
            ask: t.ask,
          },
          asset,
        );
      }
      break;
    }
  }
  return result;
}

function normalise(exchange: Exchange, data: Map<string, RawTicker>, hyperliquidMarket: HyperliquidMarket): ScreenerTicker[] {
  const rows: ScreenerTicker[] = [];
  for (const t of data.values()) {
    const price = num(t.price);
    if (!t.asset || price === null || price <= 0) continue;
    const open = num(t.open);
    const change =
      t.change !== undefined
        ? num(t.change)
        : open !== null && open > 0
          ? ((price - open) / open) * 100
          : null;
    const high = num(t.high);
    const low = num(t.low);
    const bidValue = num(t.bid);
    const askValue = num(t.ask);
    const bid = bidValue !== null && bidValue > 0 ? bidValue : null;
    const ask = askValue !== null && askValue > 0 ? askValue : null;
    rows.push({
      asset: t.asset,
      exchange: exchange === "gateio" ? "gate" : exchange,
      symbol: t.symbol,
      quote: quoteFor(exchange),
      market: exchange === "hyperliquid" && hyperliquidMarket === "perp" ? "perpetual" : "spot",
      price,
      change24hPercent: change,
      high24h: high,
      low24h: low,
      range24hPercent:
        high !== null && low !== null && low > 0
          ? ((high - low) / low) * 100
          : null,
      rangePositionPercent:
        high !== null && low !== null && high > low
          ? ((price - low) / (high - low)) * 100
          : null,
      quoteVolume24h: num(t.quoteVolume),
      bid,
      ask,
      spreadBps:
        bid !== null && ask !== null && ask >= bid
          ? ((ask - bid) / ((ask + bid) / 2)) * 10000
          : null,
      fundingRate: num(t.fundingRate),
    });
  }
  return rows;
}



export const SCREENER_SORTS = ["volume", "gainers", "losers", "range", "spread", "near-high", "near-low"] as const;
export type ScreenerSort = (typeof SCREENER_SORTS)[number];
export type HyperliquidMarket = "perp" | "spot";

export interface ScreenerInput {
  exchanges?: readonly ExchangeId[] | undefined;
  hyperliquidMarket?: HyperliquidMarket | undefined;
  includeHip3?: boolean | undefined;
  assets?: readonly string[] | undefined;
  excludeAssets?: readonly string[] | undefined;
  minQuoteVolume?: number | undefined;
  minChangePercent?: number | undefined;
  maxChangePercent?: number | undefined;
  minPrice?: number | undefined;
  maxPrice?: number | undefined;
  maxSpreadBps?: number | undefined;
  minExchanges?: number | undefined;
  sort?: ScreenerSort | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
  previousSnapshotId?: string | undefined;
  changeThresholdPercent?: number | undefined;
}

export type ScreenerLoader = (
  exchange: ExchangeId,
  hyperliquidMarket: HyperliquidMarket,
  includeHip3: boolean,
) => Promise<ScreenerTicker[]>;

interface ScanSnapshot {
  id: string;
  time: number;
  scope: string;
  exchanges: ExchangeId[];
  succeeded: ExchangeId[];
  errors: { exchange: ExchangeId; error: string }[];
  tickers: ScreenerTicker[];
}

const defaultLoad: ScreenerLoader = async (exchange, hyperliquidMarket, includeHip3) => {
  const source: Exchange = exchange === "gate" ? "gateio" : exchange;
  const raw = await requestTickers(source, hyperliquidMarket, includeHip3);
  const rows = normalise(source, raw, hyperliquidMarket);
  if (!rows.length) throw new Error("Exchange returned no usable market tickers.");
  return rows;
};

const CACHE_MS = 10_000;
const SNAPSHOT_TTL_MS = 60 * 60 * 1000;
const MAX_SNAPSHOTS = 10;
const cache = new Map<string, { at: number; value: Promise<ScreenerTicker[]> }>();

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Request timed out after " + ms / 1000 + " s")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const cachedLoad: ScreenerLoader = (exchange, market, includeHip3) => {
  const k = exchange + ":" + (exchange === "hyperliquid" ? market + ":" + includeHip3 : "");
  const existing = cache.get(k);
  if (existing && Date.now() - existing.at < CACHE_MS) return existing.value;
  const value = withTimeout(defaultLoad(exchange, market, includeHip3), 25_000);
  const entry = { at: Date.now(), value };
  cache.set(k, entry);
  value.catch(() => {
    if (cache.get(k) === entry) cache.delete(k);
  });
  return value;
};

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const m = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[m]! : (sorted[m - 1]! + sorted[m]!) / 2;
}

function canonicalAsset(value: string): string {
  const v = value.trim().toUpperCase();
  if (v === "XBT" || v === "XXBT") return "BTC";
  if (v === "XDG" || v === "XXDG") return "DOGE";
  return v;
}

function tickerKey(t: ScreenerTicker): string {
  return JSON.stringify([t.exchange, t.market, t.symbol]);
}

function breadth(rows: readonly ScreenerTicker[]) {
  let advancing = 0;
  let declining = 0;
  let unchanged = 0;
  let unknown = 0;
  for (const row of rows) {
    const c = row.change24hPercent;
    if (c === null) unknown++;
    else if (c > 0) advancing++;
    else if (c < 0) declining++;
    else unchanged++;
  }
  return {
    markets: rows.length,
    advancing,
    declining,
    unchanged,
    changeUnavailable: unknown,
    medianChange24hPercent: median(rows.flatMap(t => t.change24hPercent === null ? [] : [t.change24hPercent])),
  };
}

function sortValue(t: ScreenerTicker, sort: ScreenerSort): number | null {
  switch (sort) {
    case "volume": return t.quoteVolume24h;
    case "gainers":
    case "losers": return t.change24hPercent;
    case "range": return t.range24hPercent;
    case "spread": return t.spreadBps;
    case "near-high":
    case "near-low": return t.rangePositionPercent;
  }
}

function rank(rows: readonly ScreenerTicker[], sort: ScreenerSort): ScreenerTicker[] {
  const ascending = sort === "losers" || sort === "spread" || sort === "near-low";
  return rows
    .filter(t => sort !== "gainers" && sort !== "losers" ||
      (t.change24hPercent !== null && (sort === "gainers" ? t.change24hPercent > 0 : t.change24hPercent < 0)))
    .sort((a, b) => {
      const x = sortValue(a, sort);
      const y = sortValue(b, sort);
      if (x === null && y !== null) return 1;
      if (y === null && x !== null) return -1;
      if (x !== null && y !== null && x !== y) return ascending ? x - y : y - x;
      return (b.quoteVolume24h ?? 0) - (a.quoteVolume24h ?? 0) ||
        a.asset.localeCompare(b.asset) || a.exchange.localeCompare(b.exchange) || a.symbol.localeCompare(b.symbol);
    });
}

function aggregate(rows: readonly ScreenerTicker[]) {
  const groups = new Map<string, ScreenerTicker[]>();
  for (const row of rows) {
    // Unit spot tokens retain their own names because matching tickers alone do not establish equivalence.
    const name = canonicalAsset(row.asset);
    const group = groups.get(name);
    if (group) group.push(row);
    else groups.set(name, [row]);
  }
  return [...groups.entries()].map(([asset, group]) => {
    const prices = group.map(t => t.price);
    const exchanges = [...new Set(group.map(t => t.exchange))];
    const mid = median(prices);
    const low = Math.min(...prices);
    const high = Math.max(...prices);
    return {
      asset,
      exchanges,
      exchangeCount: exchanges.length,
      markets: group.length,
      medianPrice: mid,
      lowestPrice: low,
      highestPrice: high,
      priceDispersionPercent: exchanges.length > 1 && mid !== null && mid > 0 ? ((high - low) / mid) * 100 : null,
      medianChange24hPercent: median(group.flatMap(t => t.change24hPercent === null ? [] : [t.change24hPercent])),
      largestMarket: rank(group, "volume")[0]!,
    };
  }).sort((a, b) => b.exchangeCount - a.exchangeCount ||
    (b.largestMarket.quoteVolume24h ?? 0) - (a.largestMarket.quoteVolume24h ?? 0) ||
    a.asset.localeCompare(b.asset));
}

type Filter = (t: ScreenerTicker) => boolean;

function compareSnapshots(
  before: ScanSnapshot,
  after: ScanSnapshot,
  matches: Filter,
  threshold: number,
  limit: number,
) {
  const comparable = after.succeeded.filter(e => before.succeeded.includes(e));
  const venues = new Set(comparable);
  const oldRows = new Map(before.tickers.filter(t => venues.has(t.exchange)).map(t => [tickerKey(t), t]));
  const newRows = new Map(after.tickers.filter(t => venues.has(t.exchange)).map(t => [tickerKey(t), t]));
  const changes: {
    exchange: ExchangeId;
    asset: string;
    symbol: string;
    status: "appeared" | "disappeared" | "entered-filter" | "left-filter" | "price-move";
    previousPrice: number | null;
    price: number | null;
    priceChangePercent: number | null;
    quoteVolumeChangePercent: number | null;
  }[] = [];
  for (const k of new Set([...oldRows.keys(), ...newRows.keys()])) {
    const a = oldRows.get(k);
    const b = newRows.get(k);
    const t = b ?? a;
    if (!t) continue;
    const was = a !== undefined && matches(a);
    const is = b !== undefined && matches(b);
    const priceChangePercent = a && b ? ((b.price - a.price) / a.price) * 100 : null;
    const quoteVolumeChangePercent =
      a?.quoteVolume24h != null && b?.quoteVolume24h != null && a.quoteVolume24h > 0
        ? ((b.quoteVolume24h - a.quoteVolume24h) / a.quoteVolume24h) * 100
        : null;
    let status: (typeof changes)[number]["status"];
    if (!a && is) status = "appeared";
    else if (!b && was) status = "disappeared";
    else if (!was && is) status = "entered-filter";
    else if (was && !is) status = "left-filter";
    else if (is && priceChangePercent !== null && Math.abs(priceChangePercent) >= threshold) status = "price-move";
    else continue;
    changes.push({
      exchange: t.exchange,
      asset: t.asset,
      symbol: t.symbol,
      status,
      previousPrice: a?.price ?? null,
      price: b?.price ?? null,
      priceChangePercent,
      quoteVolumeChangePercent,
    });
  }
  changes.sort((a, b) => Math.abs(b.priceChangePercent ?? 0) - Math.abs(a.priceChangePercent ?? 0) ||
    a.exchange.localeCompare(b.exchange) || a.symbol.localeCompare(b.symbol));
  return {
    previousSnapshotId: before.id,
    previousTime: new Date(before.time).toISOString(),
    comparableExchanges: comparable,
    skippedExchanges: [...new Set([...before.exchanges, ...after.exchanges])].filter(e => !venues.has(e)),
    total: changes.length,
    changes: changes.slice(0, limit),
    truncated: changes.length > limit,
  };
}

function integer(value: number, min: number, max: number, name: string): number {
  if (!Number.isInteger(value) || value < min || value > max)
    throw new Error(name + " must be an integer from " + min + " to " + max + ".");
  return value;
}

export function createMarketScreener(loader: ScreenerLoader = cachedLoad, now: () => number = Date.now) {
  const snapshots = new Map<string, ScanSnapshot>();
  return async function screenMarkets(input: ScreenerInput = {}) {
    const exchanges = [...new Set(input.exchanges ?? ALL_EXCHANGES)];
    if (!exchanges.length) throw new Error("exchanges must not be empty.");
    for (const e of exchanges) if (!ALL_EXCHANGES.includes(e)) throw new Error("Unknown exchange: " + e);
    const market = input.hyperliquidMarket ?? "perp";
    const hip3 = input.includeHip3 ?? false;
    if (hip3 && market === "spot") throw new Error("includeHip3 cannot be used with hyperliquidMarket spot.");
    const scope = market + ":" + (hip3 ? "hip3" : "default");
    const limit = integer(input.limit ?? 20, 1, 100, "limit");
    const offset = integer(input.offset ?? 0, 0, 100000, "offset");
    const minExchanges = integer(input.minExchanges ?? 1, 1, 10, "minExchanges");
    const minVolume = input.minQuoteVolume ?? 100_000;
    const threshold = input.changeThresholdPercent ?? 5;
    for (const [name, value] of Object.entries(input)) {
      if (typeof value === "number" && !Number.isFinite(value)) throw new Error(name + " must be finite.");
    }
    if (minVolume < 0) throw new Error("minQuoteVolume must not be negative.");
    if (threshold < 0) throw new Error("changeThresholdPercent must not be negative.");
    if (input.maxSpreadBps !== undefined && input.maxSpreadBps < 0) throw new Error("maxSpreadBps must not be negative.");
    if (input.minPrice !== undefined && input.maxPrice !== undefined && input.minPrice > input.maxPrice)
      throw new Error("minPrice must not exceed maxPrice.");
    if (input.minChangePercent !== undefined && input.maxChangePercent !== undefined && input.minChangePercent > input.maxChangePercent)
      throw new Error("minChangePercent must not exceed maxChangePercent.");
    const sort = input.sort ?? "volume";
    if (!SCREENER_SORTS.includes(sort)) throw new Error("Unknown sort: " + sort);

    for (const [id, s] of snapshots) if (now() - s.time >= SNAPSHOT_TTL_MS) snapshots.delete(id);
    const previous = input.previousSnapshotId === undefined ? undefined : snapshots.get(input.previousSnapshotId);
    if (input.previousSnapshotId !== undefined) {
      if (!previous) throw new Error("Previous snapshot is unavailable or expired. Run a new scan and use its snapshotId.");
      if (previous.scope !== scope) throw new Error("Use the same hyperliquidMarket and includeHip3 settings as the previous snapshot.");
    }

    const settled = await Promise.allSettled(exchanges.map(async e => {
      const rows = await withTimeout(loader(e, market, hip3), 30_000);
      if (!rows.length) throw new Error("Exchange returned no usable market tickers.");
      return rows;
    }));
    const snapshot: ScanSnapshot = {
      id: randomUUID(),
      time: now(),
      scope,
      exchanges,
      succeeded: [],
      errors: [],
      tickers: [],
    };
    settled.forEach((r, i) => {
      const exchange = exchanges[i]!;
      if (r.status === "fulfilled") {
        snapshot.succeeded.push(exchange);
        snapshot.tickers.push(...r.value);
      } else {
        snapshot.errors.push({ exchange, error: formatExchangeError(r.reason) });
      }
    });

    const assets = new Set((input.assets ?? []).map(canonicalAsset));
    const excluded = new Set((input.excludeAssets ?? []).map(canonicalAsset));
    const assetMatches = (t: ScreenerTicker) => {
      const asset = canonicalAsset(t.asset);
      return (!assets.size || assets.has(asset)) && !excluded.has(asset);
    };
    const listedOn = new Map<string, Set<ExchangeId>>();
    for (const t of snapshot.tickers) {
      const asset = canonicalAsset(t.asset);
      let set = listedOn.get(asset);
      if (!set) {
        set = new Set();
        listedOn.set(asset, set);
      }
      set.add(t.exchange);
    }
    // Exchange coverage is evaluated separately for each snapshot below.
    const matches: Filter = t =>
      assetMatches(t) &&
      (minVolume === 0 || (t.quoteVolume24h !== null && t.quoteVolume24h >= minVolume)) &&
      (input.minChangePercent === undefined || (t.change24hPercent !== null && t.change24hPercent >= input.minChangePercent)) &&
      (input.maxChangePercent === undefined || (t.change24hPercent !== null && t.change24hPercent <= input.maxChangePercent)) &&
      (input.minPrice === undefined || t.price >= input.minPrice) &&
      (input.maxPrice === undefined || t.price <= input.maxPrice) &&
      (input.maxSpreadBps === undefined || (t.spreadBps !== null && t.spreadBps <= input.maxSpreadBps));
    const filtered = snapshot.tickers.filter(t => matches(t) && (listedOn.get(canonicalAsset(t.asset))?.size ?? 0) >= minExchanges);
    const ranked = rank(filtered, sort);
    const page = ranked.slice(offset, offset + limit);

    if (snapshot.succeeded.length) {
      snapshots.set(snapshot.id, { ...snapshot, tickers: [...snapshot.tickers] });
      while (snapshots.size > MAX_SNAPSHOTS) {
        const first = snapshots.keys().next().value;
        if (first === undefined) break;
        snapshots.delete(first);
      }
    }
    const volumeByCurrency: Partial<Record<ScreenerTicker["quote"], number>> = {};
    for (const t of filtered) {
      if (t.quoteVolume24h !== null)
        volumeByCurrency[t.quote] = (volumeByCurrency[t.quote] ?? 0) + t.quoteVolume24h;
    }
    const groups = aggregate(filtered);
    const summaryLimit = Math.min(limit, 10);
    return {
      snapshotId: snapshot.succeeded.length ? snapshot.id : null,
      time: new Date(snapshot.time).toISOString(),
      hyperliquidMarket: market,
      succeeded: snapshot.succeeded.length,
      failed: snapshot.errors.length,
      errors: snapshot.errors,
      breadth: breadth(filtered),
      quoteVolume24hByCurrency: volumeByCurrency,
      byExchange: snapshot.succeeded.map(exchange => {
        const rows = filtered.filter(t => t.exchange === exchange);
        return {
          exchange,
          scannedMarkets: snapshot.tickers.filter(t => t.exchange === exchange).length,
          quote: quoteFor(exchange === "gate" ? "gateio" : exchange),
          ...breadth(rows),
          quoteVolume24h: rows.reduce<number | null>((sum, t) =>
            t.quoteVolume24h === null ? sum : (sum ?? 0) + t.quoteVolume24h, null),
        };
      }),
      topGainers: rank(filtered, "gainers").slice(0, Math.min(limit, 5)),
      topLosers: rank(filtered, "losers").slice(0, Math.min(limit, 5)),
      sort,
      total: ranked.length,
      offset,
      nextOffset: offset + page.length < ranked.length ? offset + page.length : null,
      markets: page,
      assetCount: groups.length,
      assets: groups.slice(0, summaryLimit),
      comparison: previous ? compareSnapshots(
        previous,
        snapshot,
        t => matches(t) && (minExchanges === 1 || (listedOn.get(canonicalAsset(t.asset))?.size ?? 0) >= minExchanges),
        threshold,
        limit,
      ) : null,
      notes: [
        "Prices and volumes retain their quote currencies: USDC on Hyperliquid, USD on Coinbase and Kraken, and USDT on the other exchanges. No currency conversion is applied.",
        "Kraken does not report a rolling 24-hour price change in its Spot ticker, so Kraken markets are excluded from gainers, losers and price-change filters.",
        "Hyperliquid bulk tickers do not include 24-hour highs, lows or bid and ask prices. These values are null; use get_orderbook for spreads.",
        "Assets are grouped by ticker symbol. The same symbol can represent different tokens on different exchanges.",
        "Appeared and disappeared markets mean that a usable ticker appeared or disappeared; this does not by itself confirm a listing or delisting.",
      ],
    };
  };
}

export const screenMarkets = createMarketScreener();
