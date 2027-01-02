import { formatExchangeError } from "./exchanges.js";
import {
  INTERVAL_MS,
  fetchKlines,
  type Candle,
  type KlineInterval,
  type MarketKind,
} from "./market-data.js";
import { ALL_EXCHANGES, type ExchangeId } from "./types.js";

export interface AdxInput {
  symbols?: string[];
  exchanges?: ExchangeId[];
  interval?: KlineInterval;
  limit?: number;
  market?: MarketKind;
  period?: number;
  threshold?: number;
  minAdx?: number;
  direction?: "up" | "down" | "neutral";
  history?: number;
}

interface AdxRow {
  time: string;
  closeTime: string;
  close: number;
  plusDi: number | null;
  minusDi: number | null;
  adx: number | null;
}

interface AdxEvent {
  time: string;
  type: "directional-up" | "directional-down" | "trend-strengthened" | "trend-weakened";
  close: number;
  adx: number | null;
}

export function calculateAdx(
  candles: readonly Candle[],
  interval: KlineInterval,
  period = 14,
  threshold = 25,
) {
  const step = INTERVAL_MS[interval];
  let start = 0;
  let missingIntervals = 0;
  for (let i = 1; i < candles.length; i++) {
    const difference = candles[i].openTimeMs - candles[i - 1].openTimeMs;
    if (difference !== step) {
      start = i;
      missingIntervals += Math.max(0, Math.round(difference / step) - 1);
    }
  }
  const data = candles.slice(start);
  if (data.length < period * 2) {
    throw new Error("ADX needs at least " + period * 2 + " consecutive closed candles; found " + data.length);
  }
  let tr = 0, plus = 0, minus = 0, dxSum = 0;
  let adx: number | null = null;
  let direction = 0;
  const rows: AdxRow[] = [];
  const events: AdxEvent[] = [];

  for (let i = 0; i < data.length; i++) {
    const c = data[i];
    const closeTime = new Date(c.openTimeMs + step).toISOString();
    const row: AdxRow = {
      time: new Date(c.openTimeMs).toISOString(),
      closeTime,
      close: c.close,
      plusDi: null,
      minusDi: null,
      adx: null,
    };
    if (i > 0) {
      const p = data[i - 1];
      const up = c.high - p.high;
      const down = p.low - c.low;
      const dmPlus = up > down && up > 0 ? up : 0;
      const dmMinus = down > up && down > 0 ? down : 0;
      const range = Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
      if (i <= period) {
        tr += range;
        plus += dmPlus;
        minus += dmMinus;
      } else {
        tr = tr - tr / period + range;
        plus = plus - plus / period + dmPlus;
        minus = minus - minus / period + dmMinus;
      }
      if (i >= period) {
        const a = tr === 0 ? 0 : 100 * plus / tr;
        const b = tr === 0 ? 0 : 100 * minus / tr;
        const dx = a + b === 0 ? 0 : 100 * Math.abs(a - b) / (a + b);
        const previousAdx = adx;
        if (i <= 2 * period - 1) {
          dxSum += dx;
          if (i === 2 * period - 1) adx = dxSum / period;
        } else if (adx !== null) {
          adx = (adx * (period - 1) + dx) / period;
        }
        row.plusDi = a;
        row.minusDi = b;
        row.adx = adx;
        const emit = (type: AdxEvent["type"]) => events.push({ time: closeTime, type, close: c.close, adx });
        const current = Math.sign(a - b);
        if (current !== 0) {
          if (direction !== 0 && direction !== current)
            emit(current > 0 ? "directional-up" : "directional-down");
          direction = current;
        }
        if (previousAdx !== null && adx !== null) {
          if (previousAdx < threshold && adx >= threshold) emit("trend-strengthened");
          if (previousAdx >= threshold && adx < threshold) emit("trend-weakened");
        }
      }
    }
    rows.push(row);
  }
  const latest = rows[rows.length - 1];
  const previous = rows[rows.length - 2];
  return {
    candlesUsed: data.length,
    missingIntervals,
    discardedBeforeGap: start,
    latest: {
      ...latest,
      plusDi: latest.plusDi!,
      minusDi: latest.minusDi!,
      adx: latest.adx!,
      change: previous.adx === null ? null : latest.adx! - previous.adx,
      direction: (latest.plusDi! > latest.minusDi! ? "up" : latest.plusDi! < latest.minusDi! ? "down" : "neutral") as "up" | "down" | "neutral",
      strength: latest.adx! >= threshold ? "strong" : "weak",
    },
    recentEvents: events.slice(-10),
    rows,
  };
}

function valid(c: Candle): boolean {
  return [c.openTimeMs, c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite) &&
    c.low > 0 && c.open > 0 && c.close > 0 && c.volume >= 0 &&
    c.high >= Math.max(c.open, c.close, c.low) && c.low <= Math.min(c.open, c.close);
}

export async function getAdx(
  input: AdxInput = {},
  loader: typeof fetchKlines = fetchKlines,
  now: number = Date.now(),
) {
  const symbols = [...new Set((input.symbols ?? ["BTC"]).map(s => s.trim()))];
  const exchanges = [...new Set<ExchangeId>(input.exchanges ?? ALL_EXCHANGES)];
  const interval = input.interval ?? "1h";
  const limit = input.limit ?? 250;
  const period = input.period ?? 14;
  const threshold = input.threshold ?? 25;
  const history = input.history ?? 0;
  if (!symbols.length || symbols.length > 10 || symbols.some(s => !s || s.length > 50))
    throw new Error("Provide between 1 and 10 symbols, each with 1 to 50 characters");
  if (!exchanges.length || exchanges.length > 10 || exchanges.some(e => !ALL_EXCHANGES.includes(e)))
    throw new Error("Provide between 1 and 10 supported exchanges");
  if (symbols.length * exchanges.length > 50)
    throw new Error("Request at most 50 symbol and exchange combinations");
  if (!Object.prototype.hasOwnProperty.call(INTERVAL_MS, interval))
    throw new Error("Unsupported interval");
  const check = (name: string, value: number, min: number, max: number, whole = true) => {
    if (!Number.isFinite(value) || value < min || value > max || (whole && !Number.isInteger(value)))
      throw new Error(name + " must be " + (whole ? "an integer" : "a number") + " between " + min + " and " + max);
  };
  check("period", period, 2, 100);
  check("limit", limit, 10, 299);
  check("threshold", threshold, 1, 100, false);
  check("history", history, 0, 100);
  if (input.minAdx !== undefined) check("minAdx", input.minAdx, 0, 100, false);
  if (input.direction !== undefined && !["up", "down", "neutral"].includes(input.direction))
    throw new Error("direction must be up, down or neutral");
  if (limit < period * 2) throw new Error("limit must be at least twice period");

  const step = INTERVAL_MS[interval];
  const jobs = symbols.flatMap(symbol => exchanges.map(exchange => ({ symbol, exchange })));
  type Result = {
    exchange: ExchangeId;
    requestedSymbol: string;
    symbol: string;
    market: MarketKind;
    invalidCandles: number;
    candlesUsed: number;
    missingIntervals: number;
    discardedBeforeGap: number;
    latest: ReturnType<typeof calculateAdx>["latest"];
    recentEvents: AdxEvent[];
    history?: AdxRow[];
  };
  const ordered: (Result | undefined)[] = new Array(jobs.length);
  const errors: { exchange: ExchangeId; requestedSymbol: string; error: string }[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(5, jobs.length) }, async () => {
    while (next < jobs.length) {
      const i = next++;
      const { symbol, exchange } = jobs[i];
      try {
        const response = await loader(exchange, symbol, interval, limit + 1, input.market);
        const map = new Map<number, Candle>();
        let invalidCandles = 0;
        for (const c of response.candles) {
          if (!valid(c)) { invalidCandles++; continue; }
          if (c.openTimeMs + step <= now) map.set(c.openTimeMs, c);
        }
        const candles = [...map.values()].sort((a, b) => a.openTimeMs - b.openTimeMs).slice(-limit);
        const last = candles[candles.length - 1];
        // Some exchanges start daily candles at a time other than 00:00 UTC.
        if (!last || now - (last.openTimeMs + step) >= step || now < last.openTimeMs + step)
          throw new Error("The latest closed candle is unavailable");
        const { rows, ...calculated } = calculateAdx(candles, interval, period, threshold);
        ordered[i] = {
          exchange,
          requestedSymbol: symbol,
          symbol: response.symbol,
          market: response.market,
          invalidCandles,
          ...calculated,
          ...(history > 0 ? { history: rows.slice(-history) } : {}),
        };
      } catch (error) {
        errors.push({ exchange, requestedSymbol: symbol, error: formatExchangeError(error) });
      }
    }
  }));
  const available = ordered.filter((r): r is Result => r !== undefined);
  const results = available.filter(r =>
    (input.minAdx === undefined || r.latest.adx >= input.minAdx) &&
    (input.direction === undefined || r.latest.direction === input.direction),
  ).sort((a, b) => b.latest.adx - a.latest.adx);
  const summary = symbols.map(symbol => {
    const group = available.filter(r => r.requestedSymbol === symbol);
    const values = group.map(r => r.latest.adx).sort((a, b) => a - b);
    const mid = Math.floor(values.length / 2);
    return {
      symbol,
      available: group.length,
      medianAdx: values.length === 0 ? null : values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2,
      up: group.filter(r => r.latest.direction === "up").map(r => r.exchange),
      down: group.filter(r => r.latest.direction === "down").map(r => r.exchange),
      neutral: group.filter(r => r.latest.direction === "neutral").map(r => r.exchange),
      strong: group.filter(r => r.latest.strength === "strong").map(r => r.exchange),
    };
  });
  return {
    interval,
    period,
    threshold,
    requested: jobs.length,
    succeeded: available.length,
    filteredOut: available.length - results.length,
    summary,
    results,
    errors,
    notes: "Calculated from closed candles using Wilder's smoothing. ADX measures trend strength; +DI and -DI indicate direction. If candles are missing, only the consecutive candles after the latest gap are used. The summary includes all available markets before filtering.",
  };
}
