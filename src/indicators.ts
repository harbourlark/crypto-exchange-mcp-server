import { formatExchangeError } from "./exchanges.js";
import {
  INTERVAL_MS,
  KLINE_INTERVALS,
  fetchKlines,
  type Candle,
  type KlineInterval,
  type MarketKind,
} from "./market-data.js";
import { ALL_EXCHANGES, type ExchangeId } from "./types.js";

export const INDICATORS = ["sma", "ema", "rsi", "macd", "bollinger", "atr", "volatility"] as const;
export type Indicator = (typeof INDICATORS)[number];

export interface IndicatorOptions {
  intervals?: readonly KlineInterval[];
  indicators?: readonly Indicator[];
  period?: number;
  lookback?: number;
  includeOpenCandle?: boolean;
  market?: MarketKind;
  history?: number;
}

type Series = (number | null)[];

function sig(v: number | null | undefined): number | null {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  return Number(v.toPrecision(8));
}

function mean(values: readonly number[]): number {
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

function smaSeries(values: readonly number[], period: number): Series {
  return values.map((_, i) => (i + 1 < period ? null : mean(values.slice(i + 1 - period, i + 1))));
}

/** Exponential average seeded with the simple average of the first period values. */
function smoothedSeries(values: readonly number[], period: number, alpha: number): Series {
  const out: Series = values.map(() => null);
  if (values.length < period) return out;
  let current = mean(values.slice(0, period));
  out[period - 1] = current;
  for (let i = period; i < values.length; i++) {
    current += alpha * (values[i]! - current);
    out[i] = current;
  }
  return out;
}

function emaSeries(values: readonly number[], period: number): Series {
  return smoothedSeries(values, period, 2 / (period + 1));
}

function rsiSeries(closes: readonly number[], period = 14): Series {
  const out: Series = closes.map(() => null);
  if (closes.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const change = closes[i]! - closes[i - 1]!;
    gain += Math.max(change, 0);
    loss += Math.max(-change, 0);
  }
  gain /= period;
  loss /= period;
  const value = (): number => {
    if (gain === 0 && loss === 0) return 50;
    if (loss === 0) return 100;
    return 100 - 100 / (1 + gain / loss);
  };
  out[period] = value();
  for (let i = period + 1; i < closes.length; i++) {
    const change = closes[i]! - closes[i - 1]!;
    gain = (gain * (period - 1) + Math.max(change, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-change, 0)) / period;
    out[i] = value();
  }
  return out;
}

function atrSeries(candles: readonly Candle[], period = 14): Series {
  const ranges = candles.map((c, i) => {
    if (i === 0) return c.high - c.low;
    const previous = candles[i - 1]!.close;
    return Math.max(c.high - c.low, Math.abs(c.high - previous), Math.abs(c.low - previous));
  });
  return smoothedSeries(ranges, period, 1 / period);
}

function macdSeries(closes: readonly number[]) {
  const fast = emaSeries(closes, 12);
  const slow = emaSeries(closes, 26);
  const line: Series = closes.map((_, i) => {
    const f = fast[i];
    const s = slow[i];
    return f !== null && f !== undefined && s !== null && s !== undefined ? f - s : null;
  });
  const start = line.findIndex((v) => v !== null);
  const signal: Series = closes.map(() => null);
  if (start >= 0) {
    const values = line.slice(start).map((v) => v!);
    emaSeries(values, 9).forEach((v, i) => {
      signal[start + i] = v;
    });
  }
  return closes.map((_, i) => {
    const m = line[i];
    const s = signal[i];
    return m !== null && m !== undefined && s !== null && s !== undefined
      ? { macd: sig(m), signal: sig(s), histogram: sig(m - s) }
      : null;
  });
}

function bollingerAt(closes: readonly number[], i: number, period: number) {
  if (i + 1 < period) return null;
  const window = closes.slice(i + 1 - period, i + 1);
  const middle = mean(window);
  const deviation = Math.sqrt(mean(window.map((v) => (v - middle) ** 2)));
  const upper = middle + 2 * deviation;
  const lower = middle - 2 * deviation;
  return {
    upper: sig(upper),
    middle: sig(middle),
    lower: sig(lower),
    bandwidthPct: sig(((upper - lower) / middle) * 100),
    percentB: upper === lower ? null : sig((closes[i]! - lower) / (upper - lower)),
  };
}

function volatilityAt(closes: readonly number[], i: number, period: number, interval: KlineInterval): number | null {
  if (i < period) return null;
  const returns: number[] = [];
  for (let j = i - period + 1; j <= i; j++) {
    returns.push(Math.log(closes[j]! / closes[j - 1]!));
  }
  const average = mean(returns);
  const variance = returns.reduce((sum, r) => sum + (r - average) ** 2, 0) / (period - 1);
  const intervalsPerYear = (365 * 86_400_000) / INTERVAL_MS[interval];
  return sig(Math.sqrt(variance * intervalsPerYear) * 100);
}

function validCandle(c: Candle): boolean {
  return (
    [c.openTimeMs, c.open, c.high, c.low, c.close].every(Number.isFinite) &&
    c.open > 0 && c.high > 0 && c.low > 0 && c.close > 0 &&
    c.high >= Math.max(c.open, c.close, c.low) &&
    c.low <= Math.min(c.open, c.close)
  );
}

function integerOption(name: string, value: number, min: number, max: number): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

export function calculateIndicators(
  input: readonly Candle[],
  interval: KlineInterval,
  options: IndicatorOptions = {},
  nowMs: number = Date.now(),
) {
  const period = integerOption("period", options.period ?? 20, 2, 100);
  const lookback = integerOption("lookback", options.lookback ?? 200, 35, 499);
  const historyCount = integerOption("history", options.history ?? 0, 0, 50);
  const selected = [...new Set(options.indicators && options.indicators.length > 0 ? options.indicators : INDICATORS)];
  const step = INTERVAL_MS[interval];

  const byTime = new Map<number, Candle>();
  let skippedCandles = 0;
  for (const c of input) {
    if (!validCandle(c)) {
      skippedCandles++;
    } else if (c.openTimeMs > nowMs) {
      skippedCandles++;
    } else if (!options.includeOpenCandle && c.openTimeMs + step > nowMs) {
      continue;
    } else {
      byTime.set(c.openTimeMs, c);
    }
  }
  const candles = [...byTime.values()].sort((a, b) => a.openTimeMs - b.openTimeMs).slice(-lookback);
  if (candles.length === 0) throw new Error("No usable candles for technical indicators");

  const closes = candles.map((c) => c.close);
  const first = candles[0]!;
  const last = candles[candles.length - 1]!;
  const end = candles.length - 1;

  const sma = selected.includes("sma") ? smaSeries(closes, period) : undefined;
  const ema = selected.includes("ema") ? emaSeries(closes, period) : undefined;
  const rsi = selected.includes("rsi") ? rsiSeries(closes) : undefined;
  const atr = selected.includes("atr") ? atrSeries(candles) : undefined;
  const macd = selected.includes("macd") ? macdSeries(closes) : undefined;

  const at = (i: number) => {
    const out: Record<string, unknown> = {};
    for (const name of selected) {
      switch (name) {
        case "sma": out.sma = sig(sma?.[i]); break;
        case "ema": out.ema = sig(ema?.[i]); break;
        case "rsi": out.rsi = sig(rsi?.[i]); break;
        case "macd": out.macd = macd?.[i] ?? null; break;
        case "bollinger": out.bollinger = bollingerAt(closes, i, period); break;
        case "atr": out.atr = sig(atr?.[i]); break;
        case "volatility": out.volatility = volatilityAt(closes, i, period, interval); break;
      }
    }
    return out;
  };

  let missingCandles = 0;
  let high = first.high;
  let low = first.low;
  let peak = first.close;
  let maxDrawdownPct = 0;
  candles.forEach((c, i) => {
    high = Math.max(high, c.high);
    low = Math.min(low, c.low);
    peak = Math.max(peak, c.close);
    maxDrawdownPct = Math.max(maxDrawdownPct, ((peak - c.close) / peak) * 100);
    if (i > 0) {
      missingCandles += Math.max(0, Math.round((c.openTimeMs - candles[i - 1]!.openTimeMs) / step) - 1);
    }
  });

  const volumeValid = (c: Candle) => Number.isFinite(c.volume) && c.volume >= 0;
  const previous = end >= period ? candles.slice(end - period, end) : [];
  let relativeVolume: number | null = null;
  if (previous.length === period && volumeValid(last) && previous.every(volumeValid)) {
    const average = mean(previous.map((c) => c.volume));
    if (average > 0) relativeVolume = sig(last.volume / average);
  }

  const indicators = at(end);
  const warnings: string[] = [];
  const unavailable = selected.filter((name) => indicators[name] === null);
  if (unavailable.length > 0) {
    warnings.push(`Insufficient candles for ${unavailable.join(", ")}; these indicators are null.`);
  }
  if (missingCandles > 0) {
    warnings.push(`${missingCandles} candle interval(s) are missing; indicators use the available candles in order.`);
  }
  if (skippedCandles > 0) warnings.push(`Skipped ${skippedCandles} invalid or future candle(s).`);
  if (candles.length < lookback) {
    warnings.push(`Exchange returned ${candles.length} usable candles out of the ${lookback} requested.`);
  }
  if (nowMs - (last.openTimeMs + step) > 2 * step) {
    warnings.push("The latest available candle is more than two intervals old.");
  }

  const history: ({ openTime: string; close: number } & Record<string, unknown>)[] = [];
  for (let i = Math.max(0, candles.length - historyCount); i < candles.length; i++) {
    const c = candles[i]!;
    history.push({ openTime: new Date(c.openTimeMs).toISOString(), close: c.close, ...at(i) });
  }

  return {
    interval,
    candleCount: candles.length,
    from: new Date(first.openTimeMs).toISOString(),
    lastCandleOpenTime: new Date(last.openTimeMs).toISOString(),
    includesOpenCandle: last.openTimeMs + step > nowMs,
    summary: {
      open: first.open,
      close: last.close,
      high,
      low,
      changePct: sig(((last.close - first.open) / first.open) * 100),
      maxDrawdownPct: sig(maxDrawdownPct),
      relativeVolume,
    },
    indicators,
    ...(historyCount > 0 ? { history } : {}),
    warnings,
  };
}

type IndicatorResult = ReturnType<typeof calculateIndicators> & {
  exchange: ExchangeId;
  market: MarketKind;
  symbol: string;
};

interface IndicatorError {
  exchange: ExchangeId;
  interval: KlineInterval;
  error: string;
}

async function withTimeout<T>(promise: Promise<T>, exchange: ExchangeId): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${exchange} did not return candles within 15 seconds`)), 15_000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function fetchTechnicalIndicators(
  symbol: string,
  exchanges?: readonly ExchangeId[],
  options: IndicatorOptions = {},
  loadCandles: typeof fetchKlines = fetchKlines,
) {
  if (!symbol.trim()) throw new Error("symbol must not be empty");
  const intervals = [...new Set(options.intervals && options.intervals.length > 0 ? options.intervals : ["1h" as const])];
  if (intervals.length > 3) throw new Error("intervals accepts at most 3 intervals");
  for (const interval of intervals) {
    if (!KLINE_INTERVALS.includes(interval)) throw new Error("Unsupported interval: " + interval);
  }
  const selected = options.indicators && options.indicators.length > 0 ? options.indicators : INDICATORS;
  for (const name of selected) {
    if (!INDICATORS.includes(name)) throw new Error("Unsupported indicator: " + name);
  }
  const period = integerOption("period", options.period ?? 20, 2, 100);
  const lookback = integerOption("lookback", options.lookback ?? 200, 35, 499);
  integerOption("history", options.history ?? 0, 0, 50);

  const targets = [...new Set(exchanges && exchanges.length > 0 ? exchanges : ALL_EXCHANGES)];
  const perExchange = await Promise.all(
    targets.map(async (exchange) => {
      const results: IndicatorResult[] = [];
      const errors: IndicatorError[] = [];
      // Sequential intervals keep the request rate per exchange low.
      for (let n = 0; n < intervals.length; n++) {
        const interval = intervals[n]!;
        try {
          const requestedAt = Date.now();
          const data = await withTimeout(
            loadCandles(exchange, symbol, interval, lookback + (options.includeOpenCandle ? 0 : 1), options.market),
            exchange,
          );
          const calculated = calculateIndicators(data.candles, interval, { ...options, period, lookback }, requestedAt);
          results.push({ exchange, market: data.market, symbol: data.symbol, ...calculated });
        } catch (err) {
          const error = formatExchangeError(err);
          errors.push({ exchange, interval, error });
          if (/\b429\b|rate.?limit|too many requests/i.test(error)) {
            for (const remaining of intervals.slice(n + 1)) {
              errors.push({ exchange, interval: remaining, error: "Skipped after a rate limit response: " + error });
            }
            break;
          }
        }
      }
      return { results, errors };
    }),
  );

  const results = perExchange.flatMap((p) => p.results);
  const errors = perExchange.flatMap((p) => p.errors);
  return {
    intervals,
    requestedMarket: options.market ?? "default",
    period,
    lookback,
    requestedExchanges: targets.length,
    succeeded: results.length,
    results,
    errors,
  };
}
