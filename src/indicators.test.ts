import { test } from "node:test";
import assert from "node:assert/strict";
import { calculateIndicators, fetchTechnicalIndicators } from "./indicators.js";
import type { Candle, KlineResult } from "./market-data.js";

const HOUR = 3_600_000;
const START = 1_767_225_600_000;

function series(closes: readonly number[]): Candle[] {
  return closes.map((close, i) => ({
    openTimeMs: START + i * HOUR,
    openTime: new Date(START + i * HOUR).toISOString(),
    open: close,
    high: close + 1,
    low: close - 1,
    close,
    volume: 10,
  }));
}

function calc(candles: Candle[], options: Parameters<typeof calculateIndicators>[2] = {}) {
  return calculateIndicators(candles, "1h", options, START + candles.length * HOUR);
}

function close(actual: unknown, expected: number, tolerance = 1e-5) {
  assert.equal(typeof actual, "number");
  assert.ok(Math.abs((actual as number) - expected) <= tolerance, `${String(actual)} != ${expected}`);
}

test("indicators: flat market has neutral RSI and zero volatility", () => {
  const r = calc(series(Array<number>(40).fill(100)));
  assert.equal(r.indicators.sma, 100);
  assert.equal(r.indicators.ema, 100);
  assert.equal(r.indicators.rsi, 50);
  assert.deepEqual(r.indicators.macd, { macd: 0, signal: 0, histogram: 0 });
  assert.deepEqual(r.indicators.bollinger, { upper: 100, middle: 100, lower: 100, bandwidthPct: 0, percentB: null });
  assert.equal(r.indicators.atr, 2);
  assert.equal(r.indicators.volatility, 0);
  assert.equal(r.summary.relativeVolume, 1);
});

test("indicators: moving averages, Bollinger Bands and Wilder RSI match hand calculations", () => {
  const candles = series([10, 12, 11, 13, 15]);
  const r = calc(candles, { period: 3, history: 5 });
  assert.equal(r.indicators.sma, 13);
  // Seed (10 + 12 + 11) / 3 = 11; alpha 0.5 gives 12, then 13.5.
  assert.equal(r.indicators.ema, 13.5);
  const sd = Math.sqrt(8 / 3);
  const bands = r.indicators.bollinger as { upper: number; lower: number };
  close(bands.upper, 13 + 2 * sd);
  close(bands.lower, 13 - 2 * sd);
  assert.equal(r.history?.[1]?.ema, null);

  const closes = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.10, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28, 46.00];
  const rsi = calc(series(closes), { indicators: ["rsi"], history: 2 });
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= 14; i++) {
    const d = closes[i]! - closes[i - 1]!;
    gain += Math.max(d, 0) / 14;
    loss += Math.max(-d, 0) / 14;
  }
  close(rsi.history?.[0]?.rsi, 100 - 100 / (1 + gain / loss), 1e-4);
  gain = (gain * 13) / 14;
  loss = (loss * 13 + 0.28) / 14;
  close(rsi.indicators.rsi, 100 - 100 / (1 + gain / loss), 1e-4);

  assert.equal(calc(series(Array.from({ length: 20 }, (_, i) => 100 + i)), { indicators: ["rsi"] }).indicators.rsi, 100);
  assert.equal(calc(series(Array.from({ length: 20 }, (_, i) => 100 - i)), { indicators: ["rsi"] }).indicators.rsi, 0);
});

test("indicators: MACD, volatility, drawdown and relative volume", () => {
  const linear = series(Array.from({ length: 60 }, (_, i) => 100 + i));
  const r = calc(linear, { indicators: ["macd"], history: 27 });
  // On a linear series with slope 1, converged EMAs differ by (26 - 12) / 2 = 7.
  const m = r.indicators.macd as { macd: number; signal: number; histogram: number };
  close(m.macd, 7, 0.05);
  close(m.histogram, m.macd - m.signal, 1e-5);
  const macdHistory = calc(linear, { indicators: ["macd"], history: 50 }).history!;
  assert.equal(macdHistory[32 - 10]!.macd, null);
  assert.notEqual(macdHistory[33 - 10]!.macd, null);

  const drop = series([100, 120, 90, 108]);
  drop[3]!.volume = 40;
  const d = calc(drop, { period: 3, indicators: ["volatility"] });
  close(d.summary.changePct, 8);
  close(d.summary.maxDrawdownPct, 25);
  close(d.summary.relativeVolume, 4);

  const growth = series(Array.from({ length: 21 }, (_, i) => 100 * Math.exp(i * 0.01)));
  close(calc(growth, { indicators: ["volatility"] }).indicators.volatility, 0);

  const alternating = series(Array.from({ length: 21 }, (_, i) => 100 * Math.exp((i % 2) * 0.01)));
  const returns = Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? 0.01 : -0.01));
  const sd = Math.sqrt(returns.reduce((s, v) => s + v * v, 0) / 19);
  close(calc(alternating, { indicators: ["volatility"] }).indicators.volatility, sd * Math.sqrt(365 * 24) * 100, 1e-3);
});

test("indicators: open candles are excluded unless requested; gaps and invalid data are reported", () => {
  const candles = series([10, 11, 12, 13, 14]);
  const invalid = { ...candles[4]!, openTimeMs: START + 5 * HOUR, low: 100 };
  const input = [...candles].reverse();
  input.splice(1, 1); // removes the second-to-last candle (13)
  input.push(candles[0]!, invalid);
  const now = START + 4 * HOUR + 1000;

  const closed = calculateIndicators(input, "1h", { indicators: ["sma"], period: 2 }, now);
  assert.equal(closed.candleCount, 3);
  assert.equal(closed.summary.close, 12);
  assert.equal(closed.includesOpenCandle, false);

  const open = calculateIndicators(input, "1h", { indicators: ["sma"], period: 2, includeOpenCandle: true }, now);
  assert.equal(open.candleCount, 4);
  assert.equal(open.summary.close, 14);
  assert.equal(open.includesOpenCandle, true);
  assert.ok(open.warnings.some((w) => w.includes("1 candle interval(s) are missing")));
  assert.ok(open.warnings.some((w) => w.includes("Skipped 1")));
});

test("indicators: insufficient data returns null and tiny prices keep precision", () => {
  const short = calc(series([10, 11, 12]));
  assert.equal(short.indicators.sma, null);
  assert.equal(short.indicators.macd, null);
  assert.ok(short.warnings.some((w) => w.startsWith("Insufficient candles")));

  const tiny = calc(series(Array<number>(40).fill(0.00000123)).map((c) => ({ ...c, high: c.close, low: c.close })), { indicators: ["sma"] });
  assert.equal(tiny.indicators.sma, 0.00000123);
  assert.throws(() => calculateIndicators([], "1h"), /No usable candles/);
});

test("indicators: multi-interval requests deduplicate inputs and isolate exchange errors", async () => {
  const calls: string[] = [];
  const loader = async (...args: Parameters<typeof import("./market-data.js").fetchKlines>): Promise<KlineResult> => {
    const [exchange, symbol, interval, limit] = args;
    calls.push(`${exchange}:${interval}:${limit}`);
    if (exchange === "okx") throw new Error("429 Too Many Requests");
    const data = series(Array.from({ length: 40 }, (_, i) => 100 + i));
    return { exchange, market: "perp", symbol, interval, count: data.length, candles: data, latencyMs: 1 };
  };
  const r = await fetchTechnicalIndicators(
    "BTC",
    ["hyperliquid", "okx", "hyperliquid"],
    { intervals: ["1h", "1d", "1h"], indicators: ["rsi"], lookback: 40 },
    loader,
  );
  assert.deepEqual([...calls].sort(), ["hyperliquid:1d:41", "hyperliquid:1h:41", "okx:1h:41"]);
  assert.equal(r.requestedExchanges, 2);
  assert.equal(r.succeeded, 2);
  assert.equal(r.errors.length, 2);
  assert.match(r.errors[1]!.error, /Skipped after a rate limit/);
  await assert.rejects(fetchTechnicalIndicators("BTC", ["binance"], { period: 1 }, loader), /period/);
  await assert.rejects(fetchTechnicalIndicators(" ", ["binance"], {}, loader), /symbol/);
});
