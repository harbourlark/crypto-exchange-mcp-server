import { formatExchangeError } from "./exchanges.js";
import {
  INTERVAL_MS,
  fetchKlines,
  type Candle,
  type KlineInterval,
  type KlineResult,
  type MarketKind,
} from "./market-data.js";
import type { ExchangeId } from "./types.js";

export interface PerformanceInput {
  symbols?: string[];
  exchanges?: ExchangeId[];
  interval?: KlineInterval;
  limit?: number;
  market?: MarketKind;
  benchmark?: string;
}

export type CandleLoader = typeof fetchKlines;

interface Loaded {
  id: string;
  requestedSymbol: string;
  result: KlineResult;
  candles: Candle[];
}

function round(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function stats(a: readonly number[], b: readonly number[]) {
  const ma = mean(a);
  const mb = mean(b);
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] - ma;
    const y = b[i] - mb;
    ab += x * y;
    aa += x * x;
    bb += y * y;
  }
  const denominator = a.length - 1;
  return {
    correlation: aa > 0 && bb > 0 ? Math.max(-1, Math.min(1, ab / Math.sqrt(aa * bb))) : null,
    beta: bb > 0 ? ab / bb : null,
    covariance: denominator > 0 ? ab / denominator : 0,
  };
}

function returns(candles: readonly Candle[], step: number): Map<number, number> {
  const result = new Map<number, number>();
  for (let i = 1; i < candles.length; i++) {
    const previous = candles[i - 1];
    const current = candles[i];
    if (current.openTimeMs - previous.openTimeMs === step) {
      result.set(current.openTimeMs, Math.log(current.close / previous.close));
    }
  }
  return result;
}

function summary(candles: readonly Candle[], interval: KlineInterval) {
  const first = candles[0];
  const last = candles[candles.length - 1];
  let peak = first.close;
  let peakTime = first.openTime;
  let maxDrawdown = 0;
  let drawdownPeak: string | null = null;
  let drawdownTrough: string | null = null;
  for (const c of candles) {
    if (c.close > peak) {
      peak = c.close;
      peakTime = c.openTime;
    }
    const drawdown = c.close / peak - 1;
    if (drawdown < maxDrawdown) {
      maxDrawdown = drawdown;
      drawdownPeak = peakTime;
      drawdownTrough = c.openTime;
    }
  }
  const step = INTERVAL_MS[interval];
  const r = [...returns(candles, step).values()];
  let volatility: number | null = null;
  if (r.length >= 2) {
    const m = mean(r);
    const variance = r.reduce((sum, x) => sum + (x - m) ** 2, 0) / (r.length - 1);
    volatility = Math.sqrt(variance) * Math.sqrt((365 * 86_400_000) / step) * 100;
  }
  let missingIntervals = 0;
  for (let i = 1; i < candles.length; i++) {
    missingIntervals += Math.max(0, Math.round((candles[i].openTimeMs - candles[i - 1].openTimeMs) / step) - 1);
  }
  return {
    from: first.openTime,
    to: last.openTime,
    candles: candles.length,
    startClose: first.close,
    endClose: last.close,
    returnPercent: round((last.close / first.close - 1) * 100),
    annualisedVolatilityPercent: volatility === null ? null : round(volatility),
    maxDrawdownPercent: round(maxDrawdown * 100),
    drawdownPeak,
    drawdownTrough,
    highest: Math.max(...candles.map((c) => c.high)),
    lowest: Math.min(...candles.map((c) => c.low)),
    positiveIntervals: r.filter((x) => x > 0).length,
    returnIntervals: r.length,
    missingIntervals,
  };
}

export async function compareAssetPerformance(
  input: PerformanceInput = {},
  loader: CandleLoader = fetchKlines,
  now: number = Date.now(),
) {
  const symbols = [...new Set((input.symbols ?? ["BTC", "ETH", "SOL"]).map((s) => s.trim()))];
  const exchanges = [...new Set(input.exchanges ?? ["hyperliquid" as ExchangeId])];
  const interval = input.interval ?? "1h";
  const limit = input.limit ?? 100;
  if (!symbols.length || symbols.length > 10 || symbols.some((s) => !s || s.length > 50)) {
    throw new Error("Provide between 1 and 10 non-empty symbols of at most 50 characters");
  }
  if (!exchanges.length || exchanges.length > 10) throw new Error("Provide between 1 and 10 exchanges");
  if (!Object.prototype.hasOwnProperty.call(INTERVAL_MS, interval)) throw new Error("Unsupported interval");
  if (!Number.isInteger(limit) || limit < 10 || limit > 299) {
    throw new Error("limit must be an integer between 10 and 299");
  }
  const benchmark = (input.benchmark ?? symbols[0]).trim();
  if (!benchmark || benchmark.length > 50) throw new Error("Invalid benchmark");
  const pairs: { exchange: ExchangeId; symbol: string }[] = [];
  for (const exchange of exchanges) {
    for (const symbol of new Set([...symbols, benchmark])) pairs.push({ exchange, symbol });
  }
  if (pairs.length > 40) throw new Error("Reduce the number of symbols or exchanges to at most 40 series");

  const loaded: Loaded[] = [];
  const errors: { exchange: ExchangeId; symbol: string; error: string }[] = [];
  let next = 0;
  const settled: ({ value: Loaded } | { error: (typeof errors)[number] })[] = new Array(pairs.length);
  async function worker() {
    while (next < pairs.length) {
      const index = next++;
      const { exchange, symbol } = pairs[index];
      try {
        // Request one additional candle so that removing the open candle still leaves enough data.
        const result = await loader(exchange, symbol, interval, limit + 1, input.market);
        const map = new Map<number, Candle>();
        for (const c of result.candles) {
          if (
            !Number.isFinite(c.openTimeMs) ||
            !(c.open > 0) ||
            !(c.high > 0) ||
            !(c.low > 0) ||
            !(c.close > 0) ||
            ![c.open, c.high, c.low, c.close].every(Number.isFinite)
          ) continue;
          if (c.openTimeMs + INTERVAL_MS[interval] > now) continue;
          map.set(c.openTimeMs, c);
        }
        const candles = [...map.values()].sort((a, b) => a.openTimeMs - b.openTimeMs).slice(-limit);
        if (candles.length < 3) throw new Error("Fewer than three closed candles are available");
        settled[index] = {
          value: { id: exchange + ":" + symbol, requestedSymbol: symbol, result, candles },
        };
      } catch (error) {
        settled[index] = { error: { exchange, symbol, error: formatExchangeError(error) } };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, pairs.length) }, () => worker()));
  for (const item of settled) {
    if ("value" in item) loaded.push(item.value);
    else errors.push(item.error);
  }

  const start = loaded.length ? Math.max(...loaded.map((s) => s.candles[0].openTimeMs)) : 0;
  const end = loaded.length ? Math.min(...loaded.map((s) => s.candles[s.candles.length - 1].openTimeMs)) : 0;
  const common = new Map<string, Candle[]>();
  for (const s of loaded) {
    common.set(s.id, end > start ? s.candles.filter((c) => c.openTimeMs >= start && c.openTimeMs <= end) : []);
  }
  const series = loaded.map((s) => {
    const aligned = common.get(s.id) ?? [];
    return {
      id: s.id,
      exchange: s.result.exchange,
      requestedSymbol: s.requestedSymbol,
      symbol: s.result.symbol,
      market: s.result.market,
      benchmarkOnly: !symbols.includes(s.requestedSymbol),
      ...(aligned.length >= 2 ? summary(aligned, interval) : null),
      availableCandles: s.candles.length,
      alignedCandles: aligned.length,
    };
  });
  // Benchmark differences use each series' reference on the same exchange when available.
  const output = series.map((s) => {
    const reference =
      series.find((r) => r.requestedSymbol === benchmark && r.exchange === s.exchange) ??
      series.find((r) => r.requestedSymbol === benchmark);
    const a = common.get(s.id) ?? [];
    const b = reference ? common.get(reference.id) ?? [] : [];
    let correlation: number | null = null;
    let beta: number | null = null;
    let pairedReturns = 0;
    if (reference) {
      const step = INTERVAL_MS[interval];
      const ar = returns(a, step);
      const br = returns(b, step);
      const av: number[] = [];
      const bv: number[] = [];
      for (const [time, value] of ar) {
        const other = br.get(time);
        if (other !== undefined) {
          av.push(value);
          bv.push(other);
        }
      }
      pairedReturns = av.length;
      if (pairedReturns >= 3) {
        const result = stats(av, bv);
        correlation = result.correlation === null ? null : round(result.correlation);
        beta = result.beta === null ? null : round(result.beta);
      }
    }
    const difference =
      reference &&
      "returnPercent" in s &&
      "returnPercent" in reference &&
      s.returnPercent !== undefined &&
      reference.returnPercent !== undefined
        ? round(s.returnPercent - reference.returnPercent)
        : null;
    return {
      ...s,
      benchmark: reference?.id ?? null,
      differenceFromBenchmarkPercentagePoints: difference,
      correlationWithBenchmark: correlation,
      betaToBenchmark: beta,
      pairedReturns,
    };
  });
  output.sort((a, b) => {
    const x = "returnPercent" in a && typeof a.returnPercent === "number" ? a.returnPercent : -Infinity;
    const y = "returnPercent" in b && typeof b.returnPercent === "number" ? b.returnPercent : -Infinity;
    return x === y ? 0 : y - x;
  });

  const crossExchange = symbols.flatMap((symbol) => {
    const rows = output.filter(
      (s) => s.requestedSymbol === symbol && "returnPercent" in s && typeof s.returnPercent === "number",
    );
    if (rows.length < 2) return [];
    const values = rows.map((r) => ("returnPercent" in r && typeof r.returnPercent === "number" ? r.returnPercent : 0));
    return [{
      symbol,
      exchanges: rows.map((r) => r.exchange),
      minimumReturnPercent: Math.min(...values),
      maximumReturnPercent: Math.max(...values),
      returnSpreadPercentagePoints: round(Math.max(...values) - Math.min(...values)),
    }];
  });

  return {
    interval,
    commonWindow:
      end > start
        ? { from: new Date(start).toISOString(), to: new Date(end).toISOString() }
        : null,
    requested: pairs.length,
    succeeded: loaded.length,
    series: output,
    crossExchange,
    errors,
    notes: "Closed candles only. Returns and maximum drawdown use closing prices. Volatility and correlations use consecutive logarithmic returns. Series are ranked by return over the common time window.",
  };
}
