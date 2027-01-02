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

async function loadSupportResistanceKlines(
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


interface LevelOptions {
  pivot: number;
  tolerance: number;
}

interface SwingPoint {
  type: "high" | "low";
  time: string;
  confirmedAt: string;
  price: number;
}

interface TrackedZone {
  id: number;
  low: number;
  high: number;
  priceSum: number;
  swings: SwingPoint[];
  side: "above" | "below";
  lastBreak: "breakout" | "breakdown" | null;
  retested: boolean;
}

interface LevelEvent {
  id: string;
  type: "breakout" | "breakdown" | "support-retest" | "resistance-retest";
  time: string;
  zoneId: number;
  origin: string;
  low: number;
  high: number;
  close: number;
}

export function calculateLevels(input: Candle[], o: LevelOptions) {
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
  const zones: TrackedZone[] = [];
  const swings: SwingPoint[] = [];
  const events: LevelEvent[] = [];
  const toleranceRatio = o.tolerance / 100;

  const emit = (
    type: LevelEvent["type"],
    c: Candle,
    z: TrackedZone,
  ): void => {
    const time = iso(c.timestamp + INTERVAL_MS[c.interval]);
    events.push({
      id: type + ":" + z.id + ":" + time,
      type,
      time,
      zoneId: z.id,
      origin: z.swings[0]!.time + ":" + z.swings[0]!.type,
      low: z.low,
      high: z.high,
      close: c.close,
    });
  };

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i]!;
    const previous = candles[i - 1];
    const canCompare = previous !== undefined && contiguous(previous, c);
    for (const z of zones) {
      const nextSide =
        c.close > z.high ? "above" : c.close < z.low ? "below" : z.side;
      if (nextSide !== z.side) {
        z.side = nextSide;
        z.lastBreak = nextSide === "above" ? "breakout" : "breakdown";
        z.retested = false;
        if (canCompare) emit(z.lastBreak, c, z);
        else z.lastBreak = null;
      } else if (
        canCompare &&
        z.lastBreak !== null &&
        !z.retested &&
        c.low <= z.high &&
        c.high >= z.low &&
        ((z.lastBreak === "breakout" && c.close > z.high) ||
          (z.lastBreak === "breakdown" && c.close < z.low))
      ) {
        emit(
          z.lastBreak === "breakout" ? "support-retest" : "resistance-retest",
          c,
          z,
        );
        z.retested = true;
      }
    }

    const p = i - o.pivot;
    const first = p - o.pivot;
    if (first < 0) continue;
    let complete = true;
    for (let j = first + 1; j <= i; j++) {
      if (!contiguous(candles[j - 1]!, candles[j]!)) {
        complete = false;
        break;
      }
    }
    if (!complete) continue;
    const middle = candles[p]!;
    let high = true;
    let low = true;
    for (let j = first; j <= i; j++) {
      if (j === p) continue;
      const other = candles[j]!;
      if (j < p) {
        if (other.high >= middle.high) high = false;
        if (other.low <= middle.low) low = false;
      } else {
        if (other.high > middle.high) high = false;
        if (other.low < middle.low) low = false;
      }
    }
    const found: SwingPoint[] = [];
    for (const type of ["high", "low"] as const) {
      if ((type === "high" && high) || (type === "low" && low)) {
        found.push({
          type,
          time: iso(middle.timestamp),
          confirmedAt: iso(c.timestamp + INTERVAL_MS[c.interval]),
          price: type === "high" ? middle.high : middle.low,
        });
      }
    }
    for (const swing of found) {
      swings.push(swing);
      let selected: TrackedZone | undefined;
      let distance = Infinity;
      for (const z of zones) {
        const lowPrice = Math.min(z.low, swing.price);
        const highPrice = Math.max(z.high, swing.price);
        if ((highPrice - lowPrice) / lowPrice > toleranceRatio + 1e-12) continue;
        const delta = Math.abs(z.priceSum / z.swings.length - swing.price);
        if (delta < distance) {
          selected = z;
          distance = delta;
        }
      }
      if (selected) {
        selected.low = Math.min(selected.low, swing.price);
        selected.high = Math.max(selected.high, swing.price);
      selected.priceSum += swing.price;
        selected.swings.push(swing);
        selected.side =
          c.close > selected.high
            ? "above"
            : c.close < selected.low
              ? "below"
              : selected.side;
      } else {
        zones.push({
          id: zones.length + 1,
          low: swing.price,
          high: swing.price,
          priceSum: swing.price,
          swings: [swing],
          side:
            c.close > swing.price
              ? "above"
              : c.close < swing.price
                ? "below"
                : swing.type === "high"
                  ? "below"
                  : "above",
          lastBreak: null,
          retested: false,
        });
      }
    }
  }

  const latest = candles.at(-1);
  const classified = latest
    ? zones.map((z) => {
        const close = latest.close;
        const kind: "support" | "resistance" | "inside" =
          close > z.high ? "support" : close < z.low ? "resistance" : "inside";
        const edge = kind === "support" ? z.high : kind === "resistance" ? z.low : close;
        return {
          id: z.id,
          kind,
          low: z.low,
          high: z.high,
          price: z.priceSum / z.swings.length,
          touches: new Set(z.swings.map((s) => s.time)).size,
          firstTime: z.swings[0]!.time,
          lastTime: z.swings.at(-1)!.time,
          distancePercent: ((edge - close) / close) * 100,
        };
      })
    : [];
  classified.sort((a, b) => b.price - a.price || a.id - b.id);
  const support = classified
    .filter((z) => z.kind === "support")
    .sort((a, b) => b.high - a.high || a.id - b.id);
  const resistance = classified
    .filter((z) => z.kind === "resistance")
    .sort((a, b) => a.low - b.low || a.id - b.id);
  const inside = classified.filter((z) => z.kind === "inside");

  let classicPivots = null;
  if (latest) {
    const { high, low, close } = latest;
    const p = (high + low + close) / 3;
    classicPivots = {
      sourceTime: iso(latest.timestamp),
      forIntervalStarting: iso(latest.timestamp + INTERVAL_MS[latest.interval]),
      resistance3: high + 2 * (p - low),
      resistance2: p + (high - low),
      resistance1: 2 * p - low,
      pivot: p,
      support1: 2 * p - high,
      support2: p - (high - low),
      support3: low - 2 * (high - p),
    };
  }
  return {
    candles,
    zones: classified,
    swings,
    events,
    nearestSupport: support[0] ?? null,
    nearestResistance: resistance[0] ?? null,
    inside,
    classicPivots,
  };
}


export interface SupportResistanceInput {
  symbol?: string;
  exchanges?: ExchangeId[];
  interval?: KlineInterval;
  market?: MarketKind;

  count?: number;
  pivot?: number;
  tolerance?: number;
  limit?: number;
  maxZones?: number;
  includeSeries?: boolean;
}

function levelSummary(input: Candle[], start: number, end: number, interval: Interval,
  options: { pivot?: number; tolerance?: number; limit?: number; maxZones?: number; includeSeries?: boolean }) {
  const step = INTERVAL_MS[interval];
  const pivot = options.pivot ?? 3;
  const tolerance = options.tolerance ?? 1;
  const a = calculateLevels(input, { pivot, tolerance });
  if (a.candles.length < 2 * pivot + 1) throw new Error("Not enough closed candles for support and resistance.");
  const latest = a.candles.at(-1)!;
  const stale = latest.timestamp !== end - step;
  const found = a.events.filter(e => Date.parse(e.time) > start);
  const zones = [...a.zones]
    .sort((p, q) => Math.abs(p.distancePercent) - Math.abs(q.distancePercent) || q.touches - p.touches || p.id - q.id)
    .slice(0, options.maxZones ?? 10)
    .sort((p, q) => q.price - p.price);
  return {
    stale,
    latest: { time: iso(latest.timestamp), close: latest.close },
    nearestSupport: stale ? null : a.nearestSupport,
    nearestResistance: stale ? null : a.nearestResistance,
    totalZones: a.zones.length,
    zones,
    classicPivots: stale ? null : a.classicPivots,
    totalEvents: found.length,
    events: found.slice(-(options.limit ?? 10)).reverse(),
    ...(options.includeSeries ? {
      series: a.candles.map(c => ({ time: iso(c.timestamp), open: c.open, high: c.high, low: c.low, close: c.close }))
    } : {})
  };
}

function validateLevels(o: { count?: number; pivot?: number; tolerance?: number; limit?: number; maxZones?: number }) {
  const check = (name: string, value: number, min: number, max: number) => {
    if (!Number.isInteger(value) || value < min || value > max)
      throw new Error(name + " must be an integer between " + min + " and " + max);
  };
  const count = o.count ?? 90;
  const pivot = o.pivot ?? 3;
  const tolerance = o.tolerance ?? 1;
  check("count", count, 10, 280);
  check("pivot", pivot, 1, 20);
  check("limit", o.limit ?? 10, 1, 50);
  check("maxZones", o.maxZones ?? 10, 1, 50);
  if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance > 10)
    throw new Error("tolerance must be a percentage between 0 and 10");
  if (count < 2 * pivot + 1) throw new Error("count must be at least twice pivot plus one");
}

export function analyseCrossExchangeSupportResistance(input: MarketCandle[], interval: KlineInterval,
  options: SupportResistanceInput = {}, end = Math.floor(Date.now() / INTERVAL_MS[interval]) * INTERVAL_MS[interval]) {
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

export async function getCrossExchangeSupportResistance(
  input: SupportResistanceInput = {},
  loader: typeof fetchKlines = loadSupportResistanceKlines,
  now = Date.now()
) {
  const symbol = (input.symbol ?? "BTC").trim();
  const exchanges = [...new Set<ExchangeId>(input.exchanges ?? ALL_EXCHANGES)];
  const interval = input.interval ?? "1d";
  const count = input.count ?? 90;
  const pivot = input.pivot ?? 3;
  const tolerance = input.tolerance ?? 1;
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
        ...analyseCrossExchangeSupportResistance(loaded.candles, interval, input, end) };
      const all = analyseCrossExchangeSupportResistance(loaded.candles, interval, { ...input, maxZones: count, includeSeries: false }, end);
      return { result, allZones: all.zones };
    } catch (error) {
      errors.push({ exchange, error: formatExchangeError(error) });
      return null;
    }
  }));
  const successful = settled.filter((r): r is NonNullable<typeof r> => r !== null);
  const results = successful.map(r => r.result);
  const candidates = successful.filter(r => !r.result.stale)
    .flatMap(r => r.allZones.map(z => ({ exchange: r.result.exchange, price: z.price, low: z.low, high: z.high })))
    .sort((a, b) => a.price - b.price);
  const clusters: (typeof candidates)[] = [];
  for (const candidate of candidates) {
    const cluster = clusters.at(-1);
    const first = cluster?.[0];
    if (cluster && first && (candidate.price - first.price) / first.price <= tolerance / 100 &&
        !cluster.some(c => c.exchange === candidate.exchange)) cluster.push(candidate);
    else clusters.push([candidate]);
  }
  const sharedZones = clusters.filter(c => c.length >= 2).map(c => ({
    price: c.reduce((sum, z) => sum + z.price, 0) / c.length,
    low: Math.min(...c.map(z => z.low)),
    high: Math.max(...c.map(z => z.high)),
    exchanges: c.map(z => z.exchange)
  })).sort((a, b) => b.exchanges.length - a.exchanges.length || b.price - a.price);
  return {
    symbol, interval, pivot, tolerance, endTime: iso(end), requested: exchanges.length, succeeded: results.length,
    totalSharedZones: sharedZones.length,
    sharedZones: sharedZones.slice(0, maxZones),
    results, errors,
    notes: "Calculated from closed candles. Swing highs and lows are grouped into zones. Support is below the latest close and resistance is above it. Breakouts and breakdowns require a close beyond the zone. Classic pivot points use the latest closed candle and apply to the following interval. Shared zones group centre prices from different exchanges."
  };
}
