import { formatExchangeError } from "./exchanges.js";
import {
  INTERVAL_MS,
  fetchKlines,
  type Candle,
  type KlineInterval,
  type MarketKind,
} from "./market-data.js";
import { ALL_EXCHANGES, type ExchangeId } from "./types.js";

import { INTERVAL_MS as MARKET_INTERVAL_MS } from "./market-data.js";

interface SourceCandle {
  exchange: ExchangeId;
  symbol: string;
  interval: KlineInterval;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

const iso = (time: number): string => new Date(time).toISOString();

type Direction = "bullish" | "bearish";
type Trend = Direction | "undetermined";

export const EVENT_TYPES: [StructureEventType, ...StructureEventType[]] = ["bullish-bos","bearish-bos","bullish-choch","bearish-choch","bullish-initial-break","bearish-initial-break","buy-side-liquidity-sweep","sell-side-liquidity-sweep"] as [StructureEventType, ...StructureEventType[]];

interface Swing {
  id: number;
  kind: "high" | "low";
  price: number;
  time: string;
  confirmedAt: string;
  label: "H" | "HH" | "LH" | "EQH" | "L" | "HL" | "LL" | "EQL";
  segment: number;
  status: "active" | "broken" | "swept";
  resolvedAt: string | null;
}

type StructureEventType =
  | "bullish-bos"
  | "bearish-bos"
  | "bullish-choch"
  | "bearish-choch"
  | "bullish-initial-break"
  | "bearish-initial-break"
  | "buy-side-liquidity-sweep"
  | "sell-side-liquidity-sweep";

interface StructureEvent {
  exchange: ExchangeId;
  asset: string;
  interval: KlineInterval;
  type: StructureEventType;
  time: string;
  level: number;
  candleTime: string;
  close: number;
  extreme: number;
  swingIds: number[];
  previousTrend: Trend;
  trend: Trend;
}

interface StructureSettings {
  swing: number;
  breakBuffer: number;
  tolerance: number;
}

export function calculateMarketStructure(
  input: SourceCandle[],
  asset: string,
  settings: StructureSettings,
  intervals: Record<KlineInterval, number> = MARKET_INTERVAL_MS,
) {
  const candles = [...input].sort((a, b) => a.timestamp - b.timestamp);
  const swings: Swing[] = [];
  const events: StructureEvent[] = [];
  let trend: Trend = "undetermined";
  let segmentStart = 0;
  let segment = 0;
  let lastHigh: Swing | undefined;
  let lastLow: Swing | undefined;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i]!;
    if (
      ![c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite) ||
      c.open <= 0 ||
      c.high <= 0 ||
      c.low <= 0 ||
      c.close <= 0 ||
      c.volume < 0 ||
      c.high < Math.max(c.open, c.close, c.low) ||
      c.low > Math.min(c.open, c.close)
    ) {
      throw new Error(c.exchange + " returned an invalid OHLC candle");
    }
    const step = intervals[c.interval];
    const time = iso(c.timestamp + step);
    const candleTime = iso(c.timestamp);
    const previous = candles[i - 1];
    if (previous && c.timestamp !== previous.timestamp + step) {
      segmentStart = i;
      segment++;
      trend = "undetermined";
      lastHigh = undefined;
      lastLow = undefined;
    }

    const active = () =>
      swings.filter((s) => s.segment === segment && s.status === "active");
    const buffer = settings.breakBuffer / 100;
    const highs = active().filter((s) => s.kind === "high");
    const lows = active().filter((s) => s.kind === "low");

    for (const kind of ["high", "low"] as const) {
      const levels = kind === "high" ? highs : lows;
      const broken = levels.filter((s) =>
        kind === "high"
          ? c.close > s.price * (1 + buffer)
          : c.close < s.price * (1 - buffer),
      );
      const swept = levels.filter((s) =>
        kind === "high"
          ? c.high > s.price && c.close <= s.price
          : c.low < s.price && c.close >= s.price,
      );
      if (swept.length) {
        const selected = swept.reduce((a, b) =>
          kind === "high"
            ? b.price > a.price
              ? b
              : a
            : b.price < a.price
              ? b
              : a,
        );
        for (const s of swept) {
          s.status = "swept";
          s.resolvedAt = time;
        }
        events.push({
          exchange: c.exchange,
          asset,
          interval: c.interval,
          type:
            kind === "high"
              ? "buy-side-liquidity-sweep"
              : "sell-side-liquidity-sweep",
          time,
          level: selected.price,
          candleTime,
          close: c.close,
          extreme: kind === "high" ? c.high : c.low,
          swingIds: swept.map((s) => s.id),
          previousTrend: trend,
          trend,
        });
      }
      if (broken.length) {
        const selected = broken.reduce((a, b) =>
          kind === "high"
            ? b.price > a.price
              ? b
              : a
            : b.price < a.price
              ? b
              : a,
        );
        const direction: Direction = kind === "high" ? "bullish" : "bearish";
        const previousTrend = trend;
        const type: StructureEventType =
          trend === "undetermined"
            ? direction === "bullish"
              ? "bullish-initial-break"
              : "bearish-initial-break"
            : trend === direction
              ? direction === "bullish"
                ? "bullish-bos"
                : "bearish-bos"
              : direction === "bullish"
                ? "bullish-choch"
                : "bearish-choch";
        trend = direction;
        for (const s of broken) {
          s.status = "broken";
          s.resolvedAt = time;
        }
        events.push({
          exchange: c.exchange,
          asset,
          interval: c.interval,
          type,
          time,
          level: selected.price,
          candleTime,
          close: c.close,
          extreme: kind === "high" ? c.high : c.low,
          swingIds: broken.map((s) => s.id),
          previousTrend,
          trend,
        });
      }
    }

    // Confirm a pivot only after the required candles on its right have closed.
    // It becomes available to later candles, which prevents look-ahead bias.
    const p = i - settings.swing;
    if (p - settings.swing < segmentStart) continue;
    const pivot = candles[p]!;
    let high = true;
    let low = true;
    for (let j = p - settings.swing; j <= i; j++) {
      if (j === p) continue;
      const other = candles[j]!;
      if (j < p) {
        if (pivot.high <= other.high) high = false;
        if (pivot.low >= other.low) low = false;
      } else {
        if (pivot.high < other.high) high = false;
        if (pivot.low > other.low) low = false;
      }
    }
    for (const kind of ["high", "low"] as const) {
      if (kind === "high" ? !high : !low) continue;
      const price = kind === "high" ? pivot.high : pivot.low;
      const prior = kind === "high" ? lastHigh : lastLow;
      let label: Swing["label"] = kind === "high" ? "H" : "L";
      if (prior) {
        const difference = (100 * (price - prior.price)) / prior.price;
        if (Math.abs(difference) <= settings.tolerance)
          label = kind === "high" ? "EQH" : "EQL";
        else if (kind === "high") label = difference > 0 ? "HH" : "LH";
        else label = difference > 0 ? "HL" : "LL";
      }
      const swing: Swing = {
        id: swings.length + 1,
        kind,
        price,
        time: iso(pivot.timestamp),
        confirmedAt: time,
        label,
        segment,
        status: "active",
        resolvedAt: null,
      };
      swings.push(swing);
      if (kind === "high") lastHigh = swing;
      else lastLow = swing;
    }
  }

  const active = swings.filter(
    (s) => s.segment === segment && s.status === "active",
  );
  const liquidity: {
    kind: "equal-highs" | "equal-lows";
    lower: number;
    upper: number;
    swingIds: number[];
  }[] = [];
  for (const kind of ["high", "low"] as const) {
    const sorted = active
      .filter((s) => s.kind === kind)
      .sort((a, b) => a.price - b.price);
    let group: Swing[] = [];
    const flush = () => {
      if (group.length >= 2)
        liquidity.push({
          kind: kind === "high" ? "equal-highs" : "equal-lows",
          lower: group[0]!.price,
          upper: group[group.length - 1]!.price,
          swingIds: group.map((s) => s.id),
        });
      group = [];
    };
    for (const s of sorted) {
      const first = group[0];
      if (
        first &&
        ((s.price - first.price) / first.price) * 100 > settings.tolerance
      )
        flush();
      group.push(s);
    }
    flush();
  }

  const last = candles.at(-1);
  let range: {
    low: number;
    high: number;
    midpoint: number;
    position: "premium" | "discount" | "equilibrium" | "outside";
  } | null = null;
  const lastBreak = last
    ? [...events]
        .reverse()
        .find(
          (e) =>
            !e.type.includes("sweep") &&
            Date.parse(e.candleTime) >= candles[segmentStart]!.timestamp,
        )
    : undefined;
  if (last && lastBreak) {
    const bullish = lastBreak.trend === "bullish";
    const anchor = [...swings]
      .reverse()
      .find(
        (swing) =>
          swing.segment === segment &&
          swing.kind === (bullish ? "low" : "high") &&
          Date.parse(swing.confirmedAt) <= Date.parse(lastBreak.candleTime),
      );
    if (anchor) {
      const leg = candles.slice(
        candles.findIndex((c) => iso(c.timestamp) === anchor.time),
      );
      const low = bullish ? anchor.price : Math.min(...leg.map((c) => c.low));
      const high = bullish ? Math.max(...leg.map((c) => c.high)) : anchor.price;
      if (high > low) {
        const midpoint = (low + high) / 2;
        range = {
          low,
          high,
          midpoint,
          position:
            last.close < low || last.close > high
              ? "outside"
              : last.close > midpoint
                ? "premium"
                : last.close < midpoint
                  ? "discount"
                  : "equilibrium",
        };
      }
    }
  }
  const above = last
    ? active
        .filter((s) => s.kind === "high" && s.price >= last.close)
        .sort((a, b) => a.price - b.price)[0]
    : undefined;
  const below = last
    ? active
        .filter((s) => s.kind === "low" && s.price <= last.close)
        .sort((a, b) => b.price - a.price)[0]
    : undefined;
  return {
    trend,
    swings,
    events,
    liquidity,
    range,
    nearestHigh: above?.price ?? null,
    nearestLow: below?.price ?? null,
  };
}

export interface MarketStructureInput {
  symbols?: string[];
  exchanges?: ExchangeId[];
  intervals?: KlineInterval[];
  limit?: number;
  market?: MarketKind;
  swing?: number;
  breakBuffer?: number;
  tolerance?: number;
  trend?: Trend;
  eventType?: StructureEventType;
  recentEvents?: number;
}

function valid(c: Candle): boolean {
  return [c.openTimeMs, c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite) &&
    c.low > 0 && c.open > 0 && c.close > 0 && c.volume >= 0 &&
    c.high >= Math.max(c.open, c.close, c.low) && c.low <= Math.min(c.open, c.close);
}

export async function getMarketStructure(
  input: MarketStructureInput = {},
  loader: typeof fetchKlines = fetchKlines,
  now: number = Date.now(),
) {
  const symbols = [...new Set((input.symbols ?? ["BTC"]).map(s => s.trim()))];
  const exchanges = [...new Set<ExchangeId>(input.exchanges ?? ALL_EXCHANGES)];
  const intervals = [...new Set<KlineInterval>(input.intervals ?? ["1h"])];
  const limit = input.limit ?? 250;
  const swing = input.swing ?? 3;
  const breakBuffer = input.breakBuffer ?? 0;
  const tolerance = input.tolerance ?? 0.2;
  const recentEvents = input.recentEvents ?? 10;
  if (!symbols.length || symbols.length > 10 || symbols.some(s => !s || s.length > 50))
    throw new Error("Provide between 1 and 10 symbols, each with 1 to 50 characters");
  if (!exchanges.length || exchanges.length > 10 || exchanges.some(e => !ALL_EXCHANGES.includes(e)))
    throw new Error("Provide between 1 and 10 supported exchanges");
  if (!intervals.length || intervals.length > 4 || intervals.some(i => !Object.prototype.hasOwnProperty.call(INTERVAL_MS, i)))
    throw new Error("Provide between 1 and 4 supported intervals");
  if (symbols.length * exchanges.length * intervals.length > 50)
    throw new Error("Request at most 50 symbol, exchange and interval combinations");
  const check = (name: string, value: number, min: number, max: number, whole = true) => {
    if (!Number.isFinite(value) || value < min || value > max || (whole && !Number.isInteger(value)))
      throw new Error(name + " must be " + (whole ? "an integer" : "a number") + " between " + min + " and " + max);
  };
  check("swing", swing, 1, 20);
  check("limit", limit, 10, 299);
  check("breakBuffer", breakBuffer, 0, 5, false);
  check("tolerance", tolerance, 0, 5, false);
  check("recentEvents", recentEvents, 0, 50);
  if (limit < swing * 2 + 1) throw new Error("limit must be at least twice swing plus 1");
  if (input.trend !== undefined && !["bullish", "bearish", "undetermined"].includes(input.trend))
    throw new Error("trend must be bullish, bearish or undetermined");
  if (input.eventType !== undefined && !EVENT_TYPES.includes(input.eventType))
    throw new Error("Unsupported event type");
  if (input.eventType !== undefined && recentEvents === 0)
    throw new Error("recentEvents must be greater than 0 when filtering by eventType");

  const jobs = symbols.flatMap(symbol => exchanges.flatMap(exchange =>
    intervals.map(interval => ({ symbol, exchange, interval }))));
  type Analysis = ReturnType<typeof calculateMarketStructure>;
  type Result = {
    exchange: ExchangeId;
    requestedSymbol: string;
    symbol: string;
    market: MarketKind;
    interval: KlineInterval;
    invalidCandles: number;
    candlesUsed: number;
    missingIntervals: number;
    closeTime: string;
    close: number;
    trend: Trend;
    events: Omit<StructureEvent, "exchange" | "asset" | "interval">[];
    recentSwings: Swing[];
    liquidity: Analysis["liquidity"];
    range: Analysis["range"];
    nearestHigh: number | null;
    nearestLow: number | null;
  };
  const ordered: (Result | undefined)[] = new Array(jobs.length);
  const errors: { exchange: ExchangeId; requestedSymbol: string; interval: KlineInterval; error: string }[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(5, jobs.length) }, async () => {
    while (next < jobs.length) {
      const i = next++;
      const { symbol, exchange, interval } = jobs[i];
      try {
        const step = INTERVAL_MS[interval];
        const response = await loader(exchange, symbol, interval, limit + 1, input.market);
        const map = new Map<number, SourceCandle>();
        let invalidCandles = 0;
        for (const c of response.candles) {
          if (!valid(c)) { invalidCandles++; continue; }
          if (c.openTimeMs + step <= now) map.set(c.openTimeMs, {
            exchange, symbol: response.symbol, interval,
            timestamp: c.openTimeMs, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume,
          });
        }
        const candles = [...map.values()].sort((a, b) => a.timestamp - b.timestamp).slice(-limit);
        const last = candles[candles.length - 1];
        if (!last || now - (last.timestamp + step) >= step || now < last.timestamp + step)
          throw new Error("The latest closed candle is unavailable");
        let missingIntervals = 0;
        let consecutive = 1;
        for (let j = 1; j < candles.length; j++) {
          const difference = candles[j].timestamp - candles[j - 1].timestamp;
          if (difference !== step) {
            missingIntervals += Math.max(0, Math.round(difference / step) - 1);
            consecutive = 1;
          } else consecutive++;
        }
        if (consecutive < swing * 2 + 1)
          throw new Error("Market structure needs at least " + (swing * 2 + 1) + " consecutive closed candles; found " + consecutive);
        const a = calculateMarketStructure(candles, symbol, { swing, breakBuffer, tolerance }, INTERVAL_MS);
        const filtered = a.events.filter(e => !input.eventType || e.type === input.eventType);
        const events = (recentEvents > 0 ? filtered.slice(-recentEvents) : [])
          .map(({ exchange: _exchange, asset: _asset, interval: _interval, ...e }) => e);
        ordered[i] = {
          exchange, requestedSymbol: symbol, symbol: response.symbol, market: response.market, interval,
          invalidCandles, candlesUsed: candles.length, missingIntervals,
          closeTime: new Date(last.timestamp + step).toISOString(), close: last.close,
          trend: a.trend, events, recentSwings: a.swings.slice(-10),
          liquidity: a.liquidity, range: a.range, nearestHigh: a.nearestHigh, nearestLow: a.nearestLow,
        };
      } catch (error) {
        errors.push({ exchange, requestedSymbol: symbol, interval, error: formatExchangeError(error) });
      }
    }
  }));
  const available = ordered.filter((r): r is Result => r !== undefined);
  const results = available.filter(r =>
    (input.trend === undefined || r.trend === input.trend) &&
    (input.eventType === undefined || r.events.length > 0));
  const summary = symbols.flatMap(symbol => exchanges.map(exchange => {
    const group = available.filter(r => r.requestedSymbol === symbol && r.exchange === exchange);
    const trends = new Set(group.map(r => r.trend));
    return {
      symbol, exchange,
      timeframes: intervals.map(interval => ({
        interval,
        trend: group.find(r => r.interval === interval)?.trend ?? null,
      })),
      alignment: group.length !== intervals.length ? "incomplete"
        : trends.size === 1 && !trends.has("undetermined") ? group[0].trend : "mixed",
    };
  }));
  return {
    intervals,
    settings: { swing, breakBuffer, tolerance },
    requested: jobs.length,
    succeeded: available.length,
    filteredOut: available.length - results.length,
    summary,
    results,
    errors,
    notes: "Detected from closed candles using confirmed swing points. BOS continues the existing structure; CHoCH reverses it. Liquidity sweeps pass a swing level and close back at or within that level. The analysis restarts after a missing candle. The summary includes all available markets before filtering.",
  };
}
