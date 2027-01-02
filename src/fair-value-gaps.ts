import { SpotClient as HtxSpotClient } from "@siebly/htx-api";
import { SpotClient as KucoinSpotClient, type GetSpotKlinesRequest } from "kucoin-api";
import { RestClientV2 as BitgetClient, type SpotHistoricCandlesRequestV2 } from "bitget-api";
import type { KlineResult } from "./market-data.js";
import { formatExchangeError } from "./exchanges.js";
import { INTERVAL_MS, fetchKlines, type Candle as MarketCandle, type KlineInterval, type MarketKind } from "./market-data.js";
import { ALL_EXCHANGES, type ExchangeId } from "./types.js";

type Interval = KlineInterval;
const iso = (time: number): string => new Date(time).toISOString();

interface Candle {
  timestamp: number;
  interval: Interval;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}


const kucoinIntervals: Record<KlineInterval, GetSpotKlinesRequest["type"]> = {
  "1m": "1min", "5m": "5min", "15m": "15min", "1h": "1hour", "4h": "4hour", "1d": "1day"
};
const bitgetIntervals: Record<KlineInterval, SpotHistoricCandlesRequestV2["granularity"]> = {
  "1m": "1min",
  "5m": "5min",
  "15m": "15min",
  "1h": "1h",
  "4h": "4h",
  "1d": "1Dutc",
};

async function loadFairValueGapsKlines(
  exchange: ExchangeId, symbol: string, interval: KlineInterval, limit: number, market?: MarketKind
): Promise<KlineResult> {
  if (exchange === "htx" && interval === "1d") {
    // HTX native daily candles do not start at midnight UTC, so build UTC days from 4-hour candles.
    const reference = await fetchKlines(exchange, symbol, "4h", 1, market);
    const step = INTERVAL_MS["4h"];
    const day = INTERVAL_MS["1d"];
    const res = await new HtxSpotClient().getKlines({
      symbol: reference.symbol.toLowerCase(),
      period: "4hour",
      size: Math.min(2000, (limit + 2) * 6)
    });
    if (!Array.isArray(res.data)) throw new Error("HTX returned an invalid candle response");
    const groups = new Map<number, Map<number, MarketCandle>>();
    for (const k of res.data) {
      const t = Number(k.id) * 1000;
      const c: MarketCandle = {
        openTimeMs: t, openTime: iso(t), open: Number(k.open), high: Number(k.high),
        low: Number(k.low), close: Number(k.close), volume: Number(k.amount)
      };
      if (!Number.isFinite(t) || t % step !== 0) continue;
      const d = Math.floor(t / day) * day;
      let group = groups.get(d);
      if (!group) {
        group = new Map();
        groups.set(d, group);
      }
      group.set(t, c);
    }
    const candles: MarketCandle[] = [];
    for (const [d, group] of [...groups].sort((a, b) => a[0] - b[0])) {
      const parts = [...group.values()].sort((a, b) => a.openTimeMs - b.openTimeMs);
      if (parts.length !== 6) continue;
      candles.push({
        openTimeMs: d, openTime: iso(d),
        open: parts[0]!.open,
        high: Math.max(...parts.map(c => c.high)),
        low: Math.min(...parts.map(c => c.low)),
        close: parts[5]!.close,
        volume: parts.reduce((sum, c) => sum + c.volume, 0)
      });
    }
    const selected = candles.slice(-limit);
    return { ...reference, interval, candles: selected, count: selected.length };
  }

  const loaded = await fetchKlines(exchange, symbol, interval, limit, market);
  if (loaded.market !== "spot" || (exchange !== "kucoin" && exchange !== "bitget")) return loaded;
  const step = INTERVAL_MS[interval];
  const start = Math.floor(Date.now() / step) * step - (limit - 2) * step;
  const map = new Map(loaded.candles.map(c => [c.openTimeMs, c]));
  try {
    for (let page = 0; page < 5; page++) {
      const earliest = Math.min(...map.keys());
      if (!Number.isFinite(earliest) || earliest <= start) break;
      let rows: Array<Array<string | number>> = [];
      if (exchange === "kucoin") {
        const params: GetSpotKlinesRequest = {
          symbol: loaded.symbol, type: kucoinIntervals[interval],
          startAt: Math.floor(start / 1000), endAt: Math.floor(earliest / 1000)
        };
        rows = (await new KucoinSpotClient().getKlines(params)).data;
      } else {
        const params: SpotHistoricCandlesRequestV2 = {
          symbol: loaded.symbol, granularity: bitgetIntervals[interval],
          endTime: String(earliest), limit: "200"
        };
        rows = (await new BitgetClient().getSpotHistoricCandles(params)).data;
      }
      let added = 0;
      for (const row of rows ?? []) {
        const t = Number(row[0]) * (exchange === "kucoin" ? 1000 : 1);
        if (t < start || t >= earliest || map.has(t)) continue;
        map.set(t, {
          openTimeMs: t, openTime: iso(t),
          open: Number(row[1]),
          high: Number(exchange === "kucoin" ? row[3] : row[2]),
          low: Number(exchange === "kucoin" ? row[4] : row[3]),
          close: Number(exchange === "kucoin" ? row[2] : row[4]),
          volume: Number(row[5])
        });
        added++;
      }
      if (!added) break;
    }
  } catch {
    // Return the candles already received; missing candles are reported in the analysis.
  }
  const candles = [...map.values()].sort((a, b) => a.openTimeMs - b.openTimeMs);
  return { ...loaded, candles, count: candles.length };
}


interface FairValueGapOptions {
  minSize: number;
}

interface TrackedFairValueGap {
  id: number;
  direction: "bullish" | "bearish";
  low: number;
  high: number;
  price: number;
  sizePercent: number;
  filledPercent: number;
  originTime: string;
  confirmedAt: string;
  retests: number;
  touching: boolean;
  firstTouchAt: string | null;
  lastRetest: string | null;
  midpointAt: string | null;
  filledAt: string | null;
  invertedAt: string | null;
  inverseInvalidatedAt: string | null;
}

interface FairValueGapEvent {
  id: string;
  type:
    | "fair-value-gap-detected"
    | "fair-value-gap-retest"
    | "fair-value-gap-midpoint"
    | "fair-value-gap-filled"
    | "fair-value-gap-inverted"
    | "inverse-fair-value-gap-invalidated";
  time: string;
  gapId: number;
  origin: string;
  direction: "bullish" | "bearish";
  low: number;
  high: number;
  close: number;
  filledPercent: number;
}

export function calculateFairValueGaps(input: Candle[], o: FairValueGapOptions) {
  const candles = [...input].sort((a, b) => a.timestamp - b.timestamp);
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i]!;
    if (i > 0 && c.timestamp === candles[i - 1]!.timestamp)
      throw new Error("Duplicate candle at " + iso(c.timestamp));
    if (
      ![c.timestamp, c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite) ||
      c.low <= 0 ||
      c.high < Math.max(c.open, c.close, c.low) ||
      c.low > Math.min(c.open, c.close) ||
      c.volume < 0
    )
      throw new Error("Invalid candle at " + iso(c.timestamp));
  }
  const contiguous = (a: Candle, b: Candle): boolean =>
    b.timestamp - a.timestamp === INTERVAL_MS[a.interval];
  const gaps: TrackedFairValueGap[] = [];
  const events: FairValueGapEvent[] = [];

  const emit = (type: FairValueGapEvent["type"], c: Candle, z: TrackedFairValueGap): void => {
    const time = iso(c.timestamp + INTERVAL_MS[c.interval]);
    const origin = z.originTime + ":" + z.direction;
    events.push({
      id: type + ":" + origin + ":" + time,
      type,
      time,
      gapId: z.id,
      origin,
      direction: z.direction,
      low: z.low,
      high: z.high,
      close: c.close,
      filledPercent: z.filledPercent,
    });
  };

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i]!;
    const time = iso(c.timestamp + INTERVAL_MS[c.interval]);

    for (const z of gaps) {
      if (z.inverseInvalidatedAt !== null) continue;
      const bullish = z.direction === "bullish";
      if (z.invertedAt !== null) {
        if (bullish ? c.close > z.high : c.close < z.low) {
          z.inverseInvalidatedAt = time;
          emit("inverse-fair-value-gap-invalidated", c, z);
        }
        continue;
      }

      const overlap = bullish ? c.low <= z.high : c.high >= z.low;
      if (z.filledAt === null && overlap) {
        const penetration = bullish
          ? (z.high - c.low) / (z.high - z.low)
          : (c.high - z.low) / (z.high - z.low);
        // A candle that touches the near boundary exactly has entered the gap.
        z.filledPercent = Math.min(100, Math.max(z.filledPercent, penetration * 100));
        if (z.firstTouchAt === null) z.firstTouchAt = time;
        if (!z.touching) {
          z.retests++;
          z.lastRetest = time;
          emit("fair-value-gap-retest", c, z);
        }
        if (z.midpointAt === null && (bullish ? c.low <= z.price : c.high >= z.price)) {
          z.midpointAt = time;
          emit("fair-value-gap-midpoint", c, z);
        }
        if (bullish ? c.low <= z.low : c.high >= z.high) {
          z.filledPercent = 100;
          z.filledAt = time;
          emit("fair-value-gap-filled", c, z);
        }
      }
      z.touching = overlap;
      if (bullish ? c.close < z.low : c.close > z.high) {
        z.invertedAt = time;
        emit("fair-value-gap-inverted", c, z);
      }
    }

    if (i < 2) continue;
    const first = candles[i - 2]!;
    const middle = candles[i - 1]!;
    if (!contiguous(first, middle) || !contiguous(middle, c)) continue;

    const direction =
      c.low > first.high ? "bullish" : c.high < first.low ? "bearish" : null;
    if (direction === null) continue;
    const low = direction === "bullish" ? first.high : c.high;
    const high = direction === "bullish" ? c.low : first.low;
    const sizePercent = ((high - low) / middle.close) * 100;
    if (sizePercent < o.minSize) continue;

    const z: TrackedFairValueGap = {
      id: gaps.length + 1,
      direction,
      low,
      high,
      price: (low + high) / 2,
      sizePercent,
      filledPercent: 0,
      originTime: iso(middle.timestamp),
      confirmedAt: time,
      retests: 0,
      touching: false,
      firstTouchAt: null,
      lastRetest: null,
      midpointAt: null,
      filledAt: null,
      invertedAt: null,
      inverseInvalidatedAt: null,
    };
    gaps.push(z);
    emit("fair-value-gap-detected", c, z);
  }

  const zones = gaps.map((z) => {
    const close = candles[candles.length - 1]!.close;
    const kind:
      | "untouched"
      | "partial"
      | "filled"
      | "inverse"
      | "invalidated" =
      z.inverseInvalidatedAt !== null
        ? "invalidated"
        : z.invertedAt !== null
          ? "inverse"
          : z.filledAt !== null
            ? "filled"
            : z.firstTouchAt !== null
              ? "partial"
              : "untouched";
    const edge = close > z.high ? z.high : close < z.low ? z.low : close;
    let remainingLow: number | null = null;
    let remainingHigh: number | null = null;
    if (kind === "untouched" || kind === "partial") {
      const filled = ((z.high - z.low) * z.filledPercent) / 100;
      remainingLow = z.direction === "bullish" ? z.low : z.low + filled;
      remainingHigh = z.direction === "bullish" ? z.high - filled : z.high;
    }
    return {
      id: z.id,
      direction: z.direction,
      kind,
      low: z.low,
      high: z.high,
      price: z.price,
      sizePercent: z.sizePercent,
      filledPercent: z.filledPercent,
      remainingLow,
      remainingHigh,
      originTime: z.originTime,
      confirmedAt: z.confirmedAt,
      retests: z.retests,
      firstTouchAt: z.firstTouchAt,
      lastRetest: z.lastRetest,
      midpointAt: z.midpointAt,
      filledAt: z.filledAt,
      invertedAt: z.invertedAt,
      inverseInvalidatedAt: z.inverseInvalidatedAt,
      distancePercent: ((edge - close) / close) * 100,
    };
  });
  // Prefer the nearest unfinished gaps; compare against their remaining ranges.
  const distance = (z: (typeof zones)[number]): number => {
    const close = candles[candles.length - 1]!.close;
    const low = z.remainingLow ?? z.low;
    const high = z.remainingHigh ?? z.high;
    return close > high ? close - high : close < low ? low - close : 0;
  };
  const active = zones
    .filter((z) => z.kind === "untouched" || z.kind === "partial")
    .sort((a, b) => distance(a) - distance(b) || b.id - a.id);
  return {
    candles,
    zones,
    events,
    nearestBullish: active.find((z) => z.direction === "bullish") ?? null,
    nearestBearish: active.find((z) => z.direction === "bearish") ?? null,
  };
}

export interface FairValueGapsInput {
  symbol?: string;
  exchanges?: ExchangeId[];
  interval?: KlineInterval;
  market?: MarketKind;

  count?: number;
  minSize?: number;
  limit?: number;
  maxZones?: number;
  includeSeries?: boolean;
}

function levelSummary(input: Candle[], start: number, end: number, interval: Interval,
  options: { minSize?: number; limit?: number; maxZones?: number; includeSeries?: boolean }) {
  const step = INTERVAL_MS[interval];
  const minSize = options.minSize ?? 0.1;
  const a = calculateFairValueGaps(input, { minSize });
  if (a.candles.length < 3) throw new Error("Not enough closed candles for fair value gaps.");
  const latest = a.candles.at(-1)!;
  const stale = latest.timestamp !== end - step;
  const found = a.events.filter(e => Date.parse(e.time) > start);
  const priority = { untouched: 0, partial: 0, inverse: 1, filled: 2, invalidated: 3 };
  const zones = [...a.zones]
    .sort((p, q) => priority[p.kind] - priority[q.kind] || Math.abs(p.distancePercent) - Math.abs(q.distancePercent) || q.id - p.id)
    .slice(0, options.maxZones ?? 10)
    .sort((p, q) => q.price - p.price);
  return {
    stale,
    latest: { time: iso(latest.timestamp), close: latest.close },
    nearestBullish: stale ? null : a.nearestBullish,
    nearestBearish: stale ? null : a.nearestBearish,
    totalZones: a.zones.length,
    zones,
    totalEvents: found.length,
    events: found.slice(-(options.limit ?? 10)).reverse(),
    ...(options.includeSeries ? {
      series: a.candles.map(c => ({ time: iso(c.timestamp), open: c.open, high: c.high, low: c.low, close: c.close }))
    } : {})
  };
}

function validateLevels(o: { count?: number; minSize?: number; limit?: number; maxZones?: number }) {
  const check = (name: string, value: number, min: number, max: number) => {
    if (!Number.isInteger(value) || value < min || value > max)
      throw new Error(name + " must be an integer between " + min + " and " + max);
  };
  const count = o.count ?? 90;
  const minSize = o.minSize ?? 0.1;
  check("count", count, 10, 280);
  check("limit", o.limit ?? 10, 1, 50);
  check("maxZones", o.maxZones ?? 10, 1, 50);
  if (!Number.isFinite(minSize) || minSize < 0 || minSize > 10)
    throw new Error("minSize must be a percentage between 0 and 10.");
}

export function analyseCrossExchangeFairValueGaps(input: MarketCandle[], interval: KlineInterval,
  options: FairValueGapsInput = {}, end = Math.floor(Date.now() / INTERVAL_MS[interval]) * INTERVAL_MS[interval]) {
  const step = INTERVAL_MS[interval];
  const count = options.count ?? 90;
  const start = end - count * step;
  const map = new Map<number, Candle>();
  let invalidCandles = 0;
  for (const c of input) {
    if (c.openTimeMs < start || c.openTimeMs >= end) continue;
    if (![c.openTimeMs, c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite) ||
        c.openTimeMs % step !== 0 || c.low <= 0 || c.volume < 0 ||
        c.high < Math.max(c.open, c.close, c.low) || c.low > Math.min(c.open, c.close)) {
      invalidCandles++;
      continue;
    }
    map.set(c.openTimeMs, { timestamp: c.openTimeMs, interval, open: c.open, high: c.high,
      low: c.low, close: c.close, volume: c.volume });
  }
  const candles = [...map.values()].sort((a, b) => a.timestamp - b.timestamp);
  return {
    candleCount: candles.length,
    missingCandles: Math.max(0, count - candles.length),
    invalidCandles,
    ...levelSummary(candles, start, end, interval, options)
  };
}

export async function getCrossExchangeFairValueGaps(
  input: FairValueGapsInput = {},
  loader: typeof fetchKlines = loadFairValueGapsKlines,
  now = Date.now()
) {
  const symbol = (input.symbol ?? "BTC").trim();
  const exchanges = [...new Set<ExchangeId>(input.exchanges ?? ALL_EXCHANGES)];
  const interval = input.interval ?? "1d";
  const count = input.count ?? 90;
  const minSize = input.minSize ?? 0.1;
  const maxZones = input.maxZones ?? 10;
  if (!symbol || symbol.length > 50) throw new Error("Provide a symbol of 1 to 50 characters");
  if (!exchanges.length || exchanges.length > 10 || exchanges.some(e => !ALL_EXCHANGES.includes(e)))
    throw new Error("Provide between 1 and 10 supported exchanges");
  if (!Object.prototype.hasOwnProperty.call(INTERVAL_MS, interval)) throw new Error("Unsupported interval");
  validateLevels(input);
  const step = INTERVAL_MS[interval];
  const end = Math.floor(now / step) * step;
  const errors: { exchange: ExchangeId; error: string }[] = [];
  const settled = await Promise.all(exchanges.map(async exchange => {
    try {
      const loaded = await loader(exchange, symbol, interval, count + 2, input.market);
      const result = { exchange, symbol: loaded.symbol, market: loaded.market,
        ...analyseCrossExchangeFairValueGaps(loaded.candles, interval, input, end) };
      const all = analyseCrossExchangeFairValueGaps(loaded.candles, interval, { ...input, maxZones: count, includeSeries: false }, end);
      return { result, allZones: all.zones };
    } catch (error) {
      errors.push({ exchange, error: formatExchangeError(error) });
      return null;
    }
  }));
  const successful = settled.filter((r): r is NonNullable<typeof r> => r !== null);
  const results = successful.map(r => r.result);
  const candidates = successful.filter(r => !r.result.stale)
    .flatMap(r => r.allZones.filter(z => (z.kind === 'untouched' || z.kind === 'partial')).map(z => ({ exchange: r.result.exchange, direction: z.direction, price: z.price, low: z.remainingLow ?? z.low, high: z.remainingHigh ?? z.high })))
    .sort((a, b) => a.price - b.price);
  const clusters: (typeof candidates)[] = [];
  for (const candidate of candidates) {
    const cluster = clusters.find(items => items[0]!.direction === candidate.direction &&
      !items.some(c => c.exchange === candidate.exchange) &&
      Math.max(candidate.low, ...items.map(c => c.low)) <= Math.min(candidate.high, ...items.map(c => c.high)));
    if (cluster) cluster.push(candidate);
    else clusters.push([candidate]);
  }
  const sharedZones = clusters.filter(c => c.length >= 2).map(c => {
    const low = Math.max(...c.map(z => z.low));
    const high = Math.min(...c.map(z => z.high));
    return { direction: c[0]!.direction, price: (low + high) / 2, low, high, exchanges: c.map(z => z.exchange) };
  }).sort((a, b) => b.exchanges.length - a.exchanges.length || b.price - a.price);

  return {
    symbol, interval, minSize, endTime: iso(end), requested: exchanges.length, succeeded: results.length,
    totalSharedZones: sharedZones.length,
    sharedZones: sharedZones.slice(0, maxZones),
    results, errors,
    notes: "Calculated from closed candles. A bullish fair value gap lies between the high of the first candle and the low of the third; a bearish fair value gap lies between the high of the third candle and the low of the first. Later candles determine how much of each gap has filled. A close beyond the far boundary creates an inverse fair value gap." + " Shared zones are overlapping unfilled portions of fair value gaps with the same direction on different exchanges."
  };
}
