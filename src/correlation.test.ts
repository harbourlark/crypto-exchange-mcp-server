import { test } from "node:test";
import assert from "node:assert/strict";
import { compareReturns, getCorrelations, logarithmicReturns } from "./correlation.js";
import { INTERVAL_MS, type Candle, type fetchKlines } from "./market-data.js";

const hour = INTERVAL_MS["1h"];
function series(factor: number, gap = -1): Candle[] {
  return Array.from({ length: 14 }, (_, i) => {
    const close = 100 * Math.exp(factor * Math.sin(i) * 0.03);
    return { openTimeMs: i * hour, openTime: new Date(i * hour).toISOString(), open: close, high: close, low: close, close, volume: 1 };
  }).filter((_, i) => i !== gap);
}

const loader: typeof fetchKlines = async (exchange, symbol, interval) => {
  if (exchange === "okx") throw new Error("OKX unavailable");
  if (symbol === "FAIL") throw new Error("Market unavailable");
  const candles = series(symbol === "ETH" ? 2 : symbol === "SOL" ? -1 : symbol === "FLAT" ? 0 : 1, symbol === "GAP" ? 5 : -1);
  return { exchange, market: "spot", symbol, interval, count: candles.length, candles, latencyMs: 1 };
};

test("correlation matches positive, inverse and constant return series", async () => {
  const r = await getCorrelations(
    { symbols: ["ETH", "SOL", "FLAT"], exchanges: ["hyperliquid", "binance", "okx"], limit: 10, rollingWindow: 5 },
    loader,
    13 * hour,
  );
  assert.equal(r.succeeded, 2);
  assert.equal(r.errors.length, 4);
  const h = r.exchanges[0];
  assert.deepEqual(h.matrixSymbols, ["BTC", "ETH", "SOL", "FLAT"]);
  const eth = h.assets.find((a) => a.input === "ETH");
  assert.deepEqual(eth?.benchmark, { samples: 10, correlation: 1, beta: 2 });
  assert.equal(h.assets.find((a) => a.input === "SOL")?.benchmark?.correlation, -1);
  assert.equal(h.assets.find((a) => a.input === "FLAT")?.benchmark?.correlation, null);
  assert.equal(eth?.rolling?.windows, 6);
  assert.equal(eth?.rolling?.latest?.correlation, 1);
  assert.deepEqual(r.summary[0].correlationRange, { minimum: 1, maximum: 1 });
});

test("correlation skips gaps and unclosed candles", () => {
  const candles = series(1, 5);
  const returns = logarithmicReturns(candles, hour, 13, 13 * hour);
  assert.equal(returns.has(5 * hour), false);
  assert.equal(returns.has(6 * hour), false);
  assert.equal(returns.has(13 * hour), false);
  assert.equal(returns.size, 10);
  candles[12].close = 1_000_000;
  assert.deepEqual([...logarithmicReturns(candles, hour, 13, 13 * hour)], [...returns]);
  assert.deepEqual(compareReturns(new Map([[1, 1]]), new Map([[2, 2]])), { samples: 0, correlation: null, beta: null });
});

test("correlation reports unavailable benchmarks and rejects invalid input", async () => {
  const r = await getCorrelations({ symbols: ["ETH"], benchmark: "FAIL", exchanges: ["hyperliquid"], limit: 10 }, loader, 13 * hour);
  assert.equal(r.exchanges[0].benchmarkAvailable, false);
  assert.equal(r.exchanges[0].assets[0].benchmark, null);
  await assert.rejects(getCorrelations({ limit: 2 }, loader), /limit/);
  await assert.rejects(getCorrelations({ rollingWindow: 2 }, loader), /rollingWindow/);
  await assert.rejects(getCorrelations({ symbols: [" "] }, loader), /symbols/);
  await assert.rejects(getCorrelations({ symbols: ["A", "B", "C", "D", "E", "F"] }, loader), /60/);
});
