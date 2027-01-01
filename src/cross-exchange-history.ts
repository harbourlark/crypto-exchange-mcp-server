import { formatExchangeError, normalizeBase } from "./exchanges.js";
import { hyperliquidClient } from "./hyperliquid-symbols.js";
import {
  INTERVAL_MS,
  fetchKlines,
  type Candle,
  type KlineInterval,
  type MarketKind,
} from "./market-data.js";
import { ALL_EXCHANGES, type ExchangeId } from "./types.js";

export interface CrossExchangeHistoryInput {
  symbol?: string;
  exchanges?: ExchangeId[];
  referenceExchange?: ExchangeId;
  interval?: KlineInterval;
  limit?: number;
  market?: MarketKind;
  thresholdBps?: number;
  includeHistory?: boolean;
}

type SpotMetadata = Awaited<ReturnType<ReturnType<typeof hyperliquidClient>["getSpotMetadata"]>>;

interface HyperliquidSpot {
  coin: string;
  pair: string;
  wrapped: boolean;
}

const UNIT_TOKENS: Readonly<Record<string, string>> = {
  BTC: "UBTC",
  ETH: "UETH",
  SOL: "USOL",
};

function hyperliquidBase(symbol: string): string {
  const unquoted = symbol.replace(/[-/_]?(USDT|USDC|USD|PERP)$/i, "");
  return /^k[A-Z0-9]+$/.test(unquoted) ? unquoted : normalizeBase(symbol);
}

export function findHyperliquidSpot(meta: SpotMetadata, symbol: string): HyperliquidSpot {
  const tokens = new Map(meta.tokens.map((t) => [t.index, t.name]));
  const base = hyperliquidBase(symbol);
  const pairs = [...meta.universe]
    .sort((a, b) => Number(b.isCanonical ?? false) - Number(a.isCanonical ?? false) || a.index - b.index)
    .flatMap((u) => {
      const b = tokens.get(u.tokens[0]);
      const q = tokens.get(u.tokens[1]);
      return b && q === "USDC" ? [{ coin: u.name, base: b, pair: b + "/" + q }] : [];
    });
  const exact = pairs.find((p) => p.base === base);
  if (exact) return { coin: exact.coin, pair: exact.pair, wrapped: false };
  const unit = Object.prototype.hasOwnProperty.call(UNIT_TOKENS, base) ? UNIT_TOKENS[base] : undefined;
  const wrapped = unit ? pairs.find((p) => p.base === unit) : undefined;
  if (wrapped) return { coin: wrapped.coin, pair: wrapped.pair, wrapped: true };
  throw new Error("No Hyperliquid USDC spot pair found for " + base);
}

const round = (n: number): number => Number(n.toFixed(6));
const iso = (t: number): string => new Date(t).toISOString();

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

interface Loaded {
  exchange: ExchangeId;
  market: MarketKind;
  symbol: string;
  closes: Map<number, number>;
  invalidCandles: number;
  duplicateCandles: number;
  misalignedCandles: number;
  note?: string;
}

function aggregateDays(candles: readonly Candle[], start: number, end: number): Candle[] {
  const day = INTERVAL_MS["1d"];
  const quarter = INTERVAL_MS["4h"];
  const groups = new Map<number, Map<number, Candle>>();
  for (const c of candles) {
    if (!Number.isFinite(c.openTimeMs) || c.openTimeMs < start || c.openTimeMs >= end) continue;
    if (c.openTimeMs % quarter !== 0) continue;
    const key = Math.floor(c.openTimeMs / day) * day;
    const group = groups.get(key) ?? new Map<number, Candle>();
    group.set(c.openTimeMs, c);
    groups.set(key, group);
  }
  const result: Candle[] = [];
  for (const [key, group] of groups) {
    const parts = Array.from({ length: 6 }, (_, i) => group.get(key + i * quarter));
    if (parts.some((p) => p === undefined)) continue;
    const complete = parts as Candle[];
    const valid = complete.every((c) =>
      [c.open, c.high, c.low, c.close].every((p) => Number.isFinite(p) && p > 0)
      && c.high >= Math.max(c.open, c.close, c.low)
      && c.low <= Math.min(c.open, c.close, c.high)
      && Number.isFinite(c.volume) && c.volume >= 0
    );
    result.push({
      openTimeMs: key,
      openTime: iso(key),
      open: valid ? complete[0].open : NaN,
      high: Math.max(...complete.map((c) => c.high)),
      low: Math.min(...complete.map((c) => c.low)),
      close: complete[5].close,
      volume: complete.reduce((sum, c) => sum + c.volume, 0),
    });
  }
  return result;
}

async function defaultHyperliquidSpot(symbol: string): Promise<HyperliquidSpot> {
  return findHyperliquidSpot(await hyperliquidClient().getSpotMetadata(), symbol);
}

export async function compareCrossExchangeHistory(
  input: CrossExchangeHistoryInput = {},
  loader: typeof fetchKlines = fetchKlines,
  now: number = Date.now(),
  spotResolver: (symbol: string) => Promise<HyperliquidSpot> = defaultHyperliquidSpot,
) {
  const symbol = (input.symbol ?? "BTC").trim();
  const exchanges = [...new Set(input.exchanges ?? [...ALL_EXCHANGES])];
  const interval = input.interval ?? "1h";
  const limit = input.limit ?? 48;
  const thresholdBps = input.thresholdBps ?? 50;

  if (!symbol || symbol.length > 50) throw new Error("Provide a symbol of 1 to 50 characters");
  if (symbol.includes(":") || symbol.startsWith("@")) {
    throw new Error("Provide a base asset or trading pair shared by several exchanges, such as BTC or BTC/USDT");
  }
  if (!normalizeBase(symbol)) throw new Error("Provide a base asset, such as BTC");
  if (exchanges.length < 2 || exchanges.length > 10 || exchanges.some((e) => !ALL_EXCHANGES.includes(e))) {
    throw new Error("Provide between 2 and 10 different supported exchanges");
  }
  if (input.referenceExchange !== undefined && !exchanges.includes(input.referenceExchange)) {
    throw new Error("referenceExchange must be one of the requested exchanges");
  }
  if (!Object.prototype.hasOwnProperty.call(INTERVAL_MS, interval)) throw new Error("Unsupported interval");
  if (!Number.isInteger(limit) || limit < 2 || limit > 198) {
    throw new Error("limit must be an integer between 2 and 198");
  }
  if (!Number.isFinite(thresholdBps) || thresholdBps < 0 || thresholdBps > 10_000) {
    throw new Error("thresholdBps must be between 0 and 10000");
  }
  if (input.market !== undefined && input.market !== "spot" && input.market !== "perp") {
    throw new Error("market must be spot or perp");
  }

  const step = INTERVAL_MS[interval];
  const end = Math.floor(now / step) * step;
  const start = end - limit * step;
  const times = Array.from({ length: limit }, (_, i) => start + i * step);
  const errors: { exchange: ExchangeId; error: string }[] = [];

  const settled = await Promise.allSettled(exchanges.map(async (exchange): Promise<Loaded> => {
    let requested = symbol;
    let note: string | undefined;
    if (exchange === "hyperliquid") {
      if (input.market === "spot") {
        const spot = await spotResolver(symbol);
        requested = spot.coin;
        note = "Hyperliquid spot pair " + spot.pair
          + (spot.wrapped ? " uses a wrapped Unit token." : ".");
      } else {
        requested = hyperliquidBase(symbol);
      }
    }
    const market = input.market ?? (exchange === "hyperliquid" ? "perp" : "spot");
let result = await loader(
      exchange,
      requested,
      exchange === "htx" && interval === "1d" ? "4h" : interval,
      exchange === "htx" && interval === "1d" ? limit * 6 + 6 : limit + 2,
      market,
    );
    if (exchange === "htx" && interval === "1d") {
      result = { ...result, interval, candles: aggregateDays(result.candles, start, end) };
      note = "UTC daily candles are aggregated from six HTX 4h candles, because HTX daily candles open at 16:00 UTC. HTX returns only about 82 days of 4h candles; older days are counted as missing.";
    }
    if (result.market !== market) {
      throw new Error("Requested " + market + " candles but received " + result.market + " candles");
    }
    const closes = new Map<number, number>();
    let invalidCandles = 0;
    let duplicateCandles = 0;
    let misalignedCandles = 0;
    for (const c of result.candles as readonly Candle[]) {
      if (!Number.isFinite(c.openTimeMs)) {
        invalidCandles++;
        continue;
      }
      if (c.openTimeMs < start || c.openTimeMs >= end) continue;
      if ((c.openTimeMs - start) % step !== 0) {
        misalignedCandles++;
        continue;
      }
      const prices = [c.open, c.high, c.low, c.close];
      if (
        !prices.every((p) => Number.isFinite(p) && p > 0)
        || c.high < Math.max(c.open, c.close, c.low)
        || c.low > Math.min(c.open, c.close, c.high)
        || !Number.isFinite(c.volume)
        || c.volume < 0
      ) {
        invalidCandles++;
        continue;
      }
      if (closes.has(c.openTimeMs)) duplicateCandles++;
      closes.set(c.openTimeMs, c.close);
    }
    if (!closes.size) throw new Error("No valid closed candles in the requested time window");
    return {
      exchange,
      market: result.market,
      symbol: result.symbol,
      closes,
      invalidCandles,
      duplicateCandles,
      misalignedCandles,
      ...(note ? { note } : {}),
    };
  }));

  const loaded: Loaded[] = [];
  settled.forEach((item, i) => {
    if (item.status === "fulfilled") loaded.push(item.value);
    else errors.push({ exchange: exchanges[i], error: formatExchangeError(item.reason) });
  });

  const reference = input.referenceExchange !== undefined
    ? loaded.find((l) => l.exchange === input.referenceExchange)
    : loaded.find((l) => l.exchange === "hyperliquid") ?? loaded[0];

  const outliers: {
    exchange: ExchangeId;
    openTime: string;
    close: number;
    referenceClose: number;
    deviationBps: number;
  }[] = [];

  const results = loaded.map((item) => {
    const missing = times.filter((t) => !item.closes.has(t));
    const deviations: { time: number; bps: number; close: number; referenceClose: number }[] = [];
    if (reference) {
      for (const t of times) {
        const close = item.closes.get(t);
        const referenceClose = reference.closes.get(t);
        if (close !== undefined && referenceClose !== undefined) {
          const bps = (close - referenceClose) / referenceClose * 10_000;
          deviations.push({ time: t, bps, close, referenceClose });
          if (item.exchange !== reference.exchange && Math.abs(bps) > thresholdBps) {
            outliers.push({
              exchange: item.exchange,
              openTime: iso(t),
              close,
              referenceClose,
              deviationBps: round(bps),
            });
          }
        }
      }
    }
    const latest = deviations[deviations.length - 1];
    const absolute = deviations.map((d) => Math.abs(d.bps)).sort((a, b) => a - b);
    const largest = deviations.reduce<(typeof deviations)[number] | undefined>(
      (max, d) => !max || Math.abs(d.bps) > Math.abs(max.bps) ? d : max,
      undefined,
    );
    const available = [...item.closes.keys()].sort((a, b) => a - b);
    const last = available[available.length - 1];
    return {
      exchange: item.exchange,
      market: item.market,
      symbol: item.symbol,
      ...(item.note ? { note: item.note } : {}),
      validCandles: item.closes.size,
      missingCandles: missing.length,
      missingTimes: missing.slice(0, 10).map(iso),
      invalidCandles: item.invalidCandles,
      duplicateCandles: item.duplicateCandles,
      misalignedCandles: item.misalignedCandles,
      latestAvailableTime: iso(last),
      stale: last < end - step,
      matchedCandles: deviations.length,
      latest: latest ? {
        openTime: iso(latest.time),
        close: latest.close,
        referenceClose: latest.referenceClose,
        deviationBps: round(latest.bps),
      } : null,
      meanDeviationBps: deviations.length
        ? round(deviations.reduce((sum, d) => sum + d.bps, 0) / deviations.length)
        : null,
      meanAbsoluteDeviationBps: absolute.length
        ? round(absolute.reduce((sum, d) => sum + d, 0) / absolute.length)
        : null,
      p95AbsoluteDeviationBps: absolute.length
        ? round(absolute[Math.ceil(absolute.length * 0.95) - 1])
        : null,
      largestDeviation: largest ? { openTime: iso(largest.time), deviationBps: round(largest.bps) } : null,
      thresholdBreaches: item.exchange === reference?.exchange
        ? 0
        : deviations.filter((d) => Math.abs(d.bps) > thresholdBps).length,
    };
  });

  const history = times.flatMap((t) => {
    const prices = loaded.flatMap((l) => {
      const close = l.closes.get(t);
      return close === undefined ? [] : [{ exchange: l.exchange, close }];
    });
    if (!prices.length) return [];
    const mid = median(prices.map((p) => p.close));
    const low = prices.reduce((a, b) => b.close < a.close ? b : a);
    const high = prices.reduce((a, b) => b.close > a.close ? b : a);
    return [{
      openTime: iso(t),
      exchanges: prices.length,
      medianClose: round(mid),
      lowest: low,
      highest: high,
      dispersionBps: prices.length >= 2 ? round((high.close - low.close) / mid * 10_000) : null,
    }];
  });

  const dispersions = history.flatMap((h) => h.dispersionBps === null ? [] : [h.dispersionBps]);
  const widest = history.reduce<(typeof history)[number] | undefined>(
    (max, h) => h.dispersionBps !== null
      && (!max || h.dispersionBps > (max.dispersionBps ?? -1)) ? h : max,
    undefined,
  );
  outliers.sort((a, b) => Math.abs(b.deviationBps) - Math.abs(a.deviationBps)
    || a.openTime.localeCompare(b.openTime));

  const markets = new Set(loaded.map((l) => l.market));
  return {
    symbol,
    interval,
    window: { from: iso(start), to: iso(end), expectedCandles: limit },
    referenceExchange: reference?.exchange ?? null,
    referenceFallback: input.referenceExchange === undefined
      && reference !== undefined && reference.exchange !== "hyperliquid",
    thresholdBps,
    succeeded: loaded.length,
    comparableIntervals: dispersions.length,
    summary: {
      meanDispersionBps: dispersions.length
        ? round(dispersions.reduce((sum, d) => sum + d, 0) / dispersions.length)
        : null,
      widestInterval: widest ?? null,
      outlierCount: outliers.length,
    },
    results,
    outliers: outliers.slice(0, 20),
    outliersTruncated: outliers.length > 20,
    ...(input.includeHistory ? { history } : {}),
    errors,
    notes: [
      "Only closed candles at identical UTC opening times are compared. Missing candles are not filled.",
      "Each exchange retains its own quote currency, mostly USDT, USDC or USD. Differences between those currencies are included in the deviations.",
      ...(markets.size > 1
        ? ["This comparison includes both spot and perpetual markets. Set market to spot to compare spot markets only."]
        : []),
    ],
  };
}
