import { formatExchangeError } from "./exchanges.js";
import {
  INTERVAL_MS,
  fetchKlines,
  type Candle,
  type KlineInterval,
  type MarketKind,
} from "./market-data.js";
import { ALL_EXCHANGES, type ExchangeId } from "./types.js";

export const CANDLESTICK_PATTERNS = [
  "doji",
  "hammer",
  "hanging_man",
  "inverted_hammer",
  "shooting_star",
  "bullish_engulfing",
  "bearish_engulfing",
  "morning_star",
  "evening_star",
  "three_white_soldiers",
  "three_black_crows",
  "inside_bar",
] as const;
export type CandlestickPattern = (typeof CANDLESTICK_PATTERNS)[number];

export interface PatternInput {
  symbol?: string;
  exchanges?: ExchangeId[];
  interval?: KlineInterval;
  limit?: number;
  market?: MarketKind;
  patterns?: CandlestickPattern[];
  pivotWindow?: number;
  levelTolerancePercent?: number;
  maxResults?: number;
}

type Direction = "bullish" | "bearish" | "neutral";
interface Detected {
  pattern: CandlestickPattern;
  direction: Direction;
  from: string;
  to: string;
  candles: number;
  low: number;
  high: number;
  close: number;
  relativeVolume: number | null;
  confirmation: "confirmed" | "invalidated" | "pending" | "not_applicable";
}

const body = (c: Candle) => Math.abs(c.close - c.open);
const range = (c: Candle) => c.high - c.low;
const upper = (c: Candle) => c.high - Math.max(c.open, c.close);
const lower = (c: Candle) => Math.min(c.open, c.close) - c.low;
const bull = (c: Candle) => c.close > c.open;
const bear = (c: Candle) => c.close < c.open;

function significance(value: number): number {
  return Number(value.toPrecision(10));
}

export function analyseCandlestickPatterns(
  candles: readonly Candle[],
  step: number,
  options: Pick<PatternInput, "patterns" | "pivotWindow" | "levelTolerancePercent" | "maxResults"> = {},
) {
  if (!candles.length) throw new Error("No closed candles are available");
  const selected = new Set<CandlestickPattern>(options.patterns ?? CANDLESTICK_PATTERNS);
  const window = options.pivotWindow ?? 3;
  const tolerance = (options.levelTolerancePercent ?? 0.5) / 100;
  const maxResults = options.maxResults ?? 30;
  const detected: (Detected & { index: number })[] = [];
  const last = candles[candles.length - 1];

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const candidates: { pattern: CandlestickPattern; direction: Direction; length: number }[] = [];
    const add = (pattern: CandlestickPattern, direction: Direction, length: number) => {
      const start = i - length + 1;
      for (let j = start + 1; j <= i; j++) {
        if (candles[j].openTimeMs - candles[j - 1].openTimeMs !== step) return;
      }
      candidates.push({ pattern, direction, length });
    };
    const trend = (length: number): Direction => {
      const end = i - length;
      const start = end - 5;
      if (start < 0) return "neutral";
      for (let j = start + 1; j <= end; j++) {
        if (candles[j].openTimeMs - candles[j - 1].openTimeMs !== step) return "neutral";
      }
      if (candles[end].close > candles[start].close) return "bullish";
      if (candles[end].close < candles[start].close) return "bearish";
      return "neutral";
    };

    const b = body(c);
    const r = range(c);
    if (r > 0 && b <= r * 0.1) add("doji", "neutral", 1);
    if (r > 0 && b > r * 0.1) {
      if (lower(c) >= 2 * b && upper(c) <= Math.max(b, r * 0.1)) {
        if (trend(1) === "bearish") add("hammer", "bullish", 1);
        if (trend(1) === "bullish") add("hanging_man", "bearish", 1);
      }
      if (upper(c) >= 2 * b && lower(c) <= Math.max(b, r * 0.1)) {
        if (trend(1) === "bearish") add("inverted_hammer", "bullish", 1);
        if (trend(1) === "bullish") add("shooting_star", "bearish", 1);
      }
    }
    if (i >= 1) {
      const p = candles[i - 1];
      if (bear(p) && bull(c) && c.open <= p.close && c.close >= p.open && body(c) > body(p)) {
        add("bullish_engulfing", "bullish", 2);
      }
      if (bull(p) && bear(c) && c.open >= p.close && c.close <= p.open && body(c) > body(p)) {
        add("bearish_engulfing", "bearish", 2);
      }
      if (c.high < p.high && c.low > p.low) add("inside_bar", "neutral", 2);
    }
    if (i >= 2) {
      const a = candles[i - 2];
      const m = candles[i - 1];
      if (
        bear(a) && range(a) > 0 && body(a) >= range(a) * 0.6 &&
        body(m) <= body(a) * 0.5 &&
        Math.max(m.open, m.close) <= a.open &&
        bull(c) && c.close > (a.open + a.close) / 2 &&
        trend(3) === "bearish"
      ) add("morning_star", "bullish", 3);
      if (
        bull(a) && range(a) > 0 && body(a) >= range(a) * 0.6 &&
        body(m) <= body(a) * 0.5 &&
        Math.min(m.open, m.close) >= a.open &&
        bear(c) && c.close < (a.open + a.close) / 2 &&
        trend(3) === "bullish"
      ) add("evening_star", "bearish", 3);
      const longUp = (x: Candle) => bull(x) && range(x) > 0 && body(x) >= range(x) * 0.6;
      const longDown = (x: Candle) => bear(x) && range(x) > 0 && body(x) >= range(x) * 0.6;
      if (
        [a, m, c].every(longUp) &&
        m.close > a.close && c.close > m.close &&
        m.open >= a.open && m.open <= a.close &&
        c.open >= m.open && c.open <= m.close
      ) add("three_white_soldiers", "bullish", 3);
      if (
        [a, m, c].every(longDown) &&
        m.close < a.close && c.close < m.close &&
        m.open <= a.open && m.open >= a.close &&
        c.open <= m.open && c.open >= m.close
      ) add("three_black_crows", "bearish", 3);
    }

    for (const candidate of candidates) {
      if (!selected.has(candidate.pattern)) continue;
      const start = i - candidate.length + 1;
      const group = candles.slice(start, i + 1);
      const low = Math.min(...group.map((x) => x.low));
      const high = Math.max(...group.map((x) => x.high));
      const previous = candles.slice(Math.max(0, start - 20), start);
      const averageVolume = previous.length
        ? previous.reduce((sum, x) => sum + x.volume, 0) / previous.length
        : 0;
      const patternVolume = group.reduce((sum, x) => sum + x.volume, 0) / group.length;

      let confirmation: Detected["confirmation"] =
        candidate.direction === "neutral" ? "not_applicable" : "pending";
      if (candidate.direction !== "neutral") {
        for (let j = i + 1; j < candles.length; j++) {
          if (candles[j].openTimeMs - candles[j - 1].openTimeMs !== step) break;
          const close = candles[j].close;
          if (candidate.direction === "bullish") {
            if (close < low) { confirmation = "invalidated"; break; }
            if (close > high) { confirmation = "confirmed"; break; }
          } else {
            if (close > high) { confirmation = "invalidated"; break; }
            if (close < low) { confirmation = "confirmed"; break; }
          }
        }
      }
      detected.push({
        index: i,
        pattern: candidate.pattern,
        direction: candidate.direction,
        from: candles[start].openTime,
        to: c.openTime,
        candles: candidate.length,
        low,
        high,
        close: c.close,
        relativeVolume: averageVolume > 0 ? significance(patternVolume / averageVolume) : null,
        confirmation,
      });
    }
  }

  const pivots: { price: number; time: string }[] = [];
  for (let i = window; i < candles.length - window; i++) {
    let contiguous = true;
    let isHigh = true;
    let isLow = true;
    const c = candles[i];
    for (let j = i - window; j <= i + window; j++) {
      if (j > i - window && candles[j].openTimeMs - candles[j - 1].openTimeMs !== step) {
        contiguous = false;
      }
      if (j === i) continue;
      const other = candles[j];
      // Equal neighbouring highs or lows form one pivot at the first occurrence.
      if (j < i) {
        if (other.high >= c.high) isHigh = false;
        if (other.low <= c.low) isLow = false;
      } else {
        if (other.high > c.high) isHigh = false;
        if (other.low < c.low) isLow = false;
      }
    }
    if (!contiguous) continue;
    if (isHigh) pivots.push({ price: c.high, time: c.openTime });
    if (isLow) pivots.push({ price: c.low, time: c.openTime });
  }

  pivots.sort((a, b) => a.price - b.price);
  const clusters: { price: number; time: string }[][] = [];
  for (const pivot of pivots) {
    const current = clusters[clusters.length - 1];
    if (current && pivot.price - current[0].price <= current[0].price * tolerance) {
      current.push(pivot);
    } else {
      clusters.push([pivot]);
    }
  }
  const levels = clusters.map((cluster) => {
    const price = cluster.reduce((sum, p) => sum + p.price, 0) / cluster.length;
    const times = cluster.map((p) => p.time).sort();
    return {
      price: significance(price),
      low: cluster[0].price,
      high: cluster[cluster.length - 1].price,
      touches: cluster.length,
      firstSeen: times[0],
      lastSeen: times[times.length - 1],
      distancePercent: significance(((price - last.close) / last.close) * 100),
    };
  });
  // Prefer levels below the latest close as support and levels above it as resistance.
  const support = levels
    .filter((l) => l.price < last.close)
    .sort((a, b) => b.price - a.price)
    .slice(0, 5);
  const resistance = levels
    .filter((l) => l.price > last.close)
    .sort((a, b) => a.price - b.price)
    .slice(0, 5);
  const atCurrentPrice = levels.filter((l) => l.price === significance(last.close));

  const counts: Partial<Record<CandlestickPattern, number>> = {};
  for (const item of detected) counts[item.pattern] = (counts[item.pattern] ?? 0) + 1;
  let missingIntervals = 0;
  for (let i = 1; i < candles.length; i++) {
    missingIntervals += Math.max(0, Math.round((candles[i].openTimeMs - candles[i - 1].openTimeMs) / step) - 1);
  }
  const latestStart = candles[candles.length - 1].openTimeMs;

  return {
    from: candles[0].openTime,
    to: last.openTime,
    candles: candles.length,
    missingIntervals,
occurrences: detected.reduce<Partial<Record<CandlestickPattern, string[]>>>((all, item) => {
      (all[item.pattern] ??= []).push(item.to);
      return all;
    }, {}),
    lastClose: last.close,
    totalPatterns: detected.length,
    counts,
    latestPatterns: detected.filter((d) => candles[d.index].openTimeMs === latestStart).map((d) => d.pattern),
    patterns: detected
      .slice(-maxResults)
      .reverse()
      .map(({ index, ...item }) => {
        void index;
        return item;
      }),
    support,
    resistance,
    atCurrentPrice,
  };
}

export async function getCandlestickPatterns(
  input: PatternInput = {},
  loader: typeof fetchKlines = fetchKlines,
  now: number = Date.now(),
) {
  const symbol = (input.symbol ?? "BTC").trim();
  const exchanges = [...new Set(input.exchanges ?? ALL_EXCHANGES)];
  const interval = input.interval ?? "1h";
  const limit = input.limit ?? 100;
  const pivotWindow = input.pivotWindow ?? 3;
  const levelTolerancePercent = input.levelTolerancePercent ?? 0.5;
  const maxResults = input.maxResults ?? 30;
  if (!symbol || symbol.length > 50) throw new Error("Provide a symbol of 1 to 50 characters");
  if (!exchanges.length || exchanges.length > 10 || exchanges.some((e) => !ALL_EXCHANGES.includes(e))) {
    throw new Error("Provide between 1 and 10 supported exchanges");
  }
  if (!Object.prototype.hasOwnProperty.call(INTERVAL_MS, interval)) throw new Error("Unsupported interval");
  if (!Number.isInteger(limit) || limit < 10 || limit > 299) {
    throw new Error("limit must be an integer between 10 and 299");
  }
  if (!Number.isInteger(pivotWindow) || pivotWindow < 1 || pivotWindow > 10) {
    throw new Error("pivotWindow must be an integer between 1 and 10");
  }
  if (!Number.isFinite(levelTolerancePercent) || levelTolerancePercent < 0.05 || levelTolerancePercent > 5) {
    throw new Error("levelTolerancePercent must be between 0.05 and 5");
  }
  if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > 100) {
    throw new Error("maxResults must be an integer between 1 and 100");
  }
  if (input.patterns && (!input.patterns.length || input.patterns.some((p) => !CANDLESTICK_PATTERNS.includes(p)))) {
    throw new Error("Select at least one supported candlestick pattern");
  }

  const step = INTERVAL_MS[interval];
  const settled = await Promise.all(
    exchanges.map(async (exchange) => {
      try {
        const result = await loader(exchange, symbol, interval, limit + 1, input.market);
        const map = new Map<number, Candle>();
        for (const c of result.candles) {
          if (
            ![c.openTimeMs, c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite) ||
            !(c.low > 0) ||
            c.high < c.low ||
            c.high < Math.max(c.open, c.close) ||
            c.low > Math.min(c.open, c.close) ||
            c.volume < 0 ||
            c.openTimeMs + step > now
          ) continue;
          map.set(c.openTimeMs, c);
        }
        const candles = [...map.values()].sort((a, b) => a.openTimeMs - b.openTimeMs).slice(-limit);
        if (!candles.length) throw new Error("No closed candles are available");
        return { exchange, result, candles };
      } catch (error) {
        return { exchange, error: formatExchangeError(error) };
      }
    }),
  );

  type Loaded = Extract<(typeof settled)[number], { candles: Candle[] }>;
  const loaded: Loaded[] = [];
  const errors: { exchange: ExchangeId; error: string }[] = [];
  for (const item of settled) {
    if ("candles" in item && item.candles && item.result) loaded.push(item as Loaded);
    else if ("error" in item && item.error !== undefined) errors.push({ exchange: item.exchange, error: item.error });
  }
  const start = loaded.length ? Math.max(...loaded.map((s) => s.candles[0].openTimeMs)) : 0;
  const end = loaded.length ? Math.min(...loaded.map((s) => s.candles[s.candles.length - 1].openTimeMs)) : 0;
  const results = loaded.flatMap((s) => {
    const candles = s.candles.filter((c) => c.openTimeMs >= start && c.openTimeMs <= end);
    if (!candles.length) {
      errors.push({ exchange: s.exchange, error: "No candles in the common time window" });
      return [];
    }
    return [{
      exchange: s.exchange,
      symbol: s.result.symbol,
      market: s.result.market,
      ...analyseCandlestickPatterns(candles, step, {
        patterns: input.patterns,
        pivotWindow,
        levelTolerancePercent,
        maxResults,
      }),
    }];
  });

  const crossExchange = CANDLESTICK_PATTERNS.flatMap((pattern) => {
    const byTime = new Map<string, ExchangeId[]>();
    for (const result of results) {
      // Count matches across the full window, not only the truncated results list.
      for (const time of result.occurrences[pattern] ?? []) {
        const list = byTime.get(time) ?? [];
        list.push(result.exchange);
        byTime.set(time, list);
      }
    }
    return [...byTime]
      .filter(([, matches]) => matches.length >= 2)
      .sort((a, b) => b[0].localeCompare(a[0]))
      .slice(0, 3)
      .map(([time, matches]) => ({ pattern, time, exchanges: matches }));
  }).sort((a, b) => b.exchanges.length - a.exchanges.length || b.time.localeCompare(a.time));

  return {
    symbol,
    interval,
    commonWindow:
      results.length > 0
        ? { from: new Date(start).toISOString(), to: new Date(end).toISOString() }
        : null,
    requested: exchanges.length,
    succeeded: results.length,
    results: results.map(({ occurrences, ...result }) => {
      void occurrences;
      return result;
    }),
    crossExchange: crossExchange.slice(0, 20),
    errors,
    notes:
      "Rule-based descriptions of historical closed candles, not predictions. Patterns spanning missing candles are excluded. Support and resistance are clustered from confirmed swing highs and lows and classified relative to the latest close. Results are listed newest first.",
  };
}
