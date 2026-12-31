import { test } from "node:test";
import assert from "node:assert/strict";
import { analyseCandlestickPatterns, getCandlestickPatterns } from "./candlestick-patterns.js";
import type { Candle, KlineResult } from "./market-data.js";

const hour = 3_600_000;
function candles(rows: number[][]): Candle[] {
  return rows.map(([open, high, low, close], i) => ({
    openTimeMs: i * hour,
    openTime: new Date(i * hour).toISOString(),
    open,
    high,
    low,
    close,
    volume: 10,
  }));
}

test("candlestick patterns detect engulfing candles and subsequent confirmation", () => {
  const data = candles([
    [110, 111, 104, 105],
    [104, 113, 103, 112],
    [112, 116, 111, 115],
  ]);
  const result = analyseCandlestickPatterns(data, hour, { patterns: ["bullish_engulfing"] });
  assert.equal(result.totalPatterns, 1);
  assert.equal(result.patterns[0].direction, "bullish");
  assert.equal(result.patterns[0].confirmation, "confirmed");
  assert.equal(result.patterns[0].relativeVolume, null);

  const gap = data.map((c, i) => i === 0 ? c : { ...c, openTimeMs: c.openTimeMs + hour });
  assert.equal(analyseCandlestickPatterns(gap, hour, { patterns: ["bullish_engulfing"] }).totalPatterns, 0);

  const inverse = candles([
    [105, 111, 104, 110],
    [111, 112, 102, 103],
    [103, 115, 102, 114],
  ]);
  const bearish = analyseCandlestickPatterns(inverse, hour, { patterns: ["bearish_engulfing"] });
  assert.equal(bearish.patterns[0].confirmation, "invalidated");
});

test("support and resistance use confirmed swing points", () => {
  const closes = [100, 105, 110, 105, 100, 95, 100, 105, 110, 105, 100, 95, 100];
  const data = candles(closes.map((c) => [c, c + 1, c - 1, c]));
  const result = analyseCandlestickPatterns(data, hour, { pivotWindow: 2 });
  assert.equal(result.support.length, 1);
  assert.equal(result.support[0].price, 94);
  assert.equal(result.support[0].touches, 1);
  assert.equal(result.resistance.length, 1);
  assert.equal(result.resistance[0].price, 111);
  assert.equal(result.resistance[0].touches, 2);
});

test("candlestick pattern tool covers all 10 exchanges and isolates failures", async () => {
  const data = candles(Array.from({ length: 12 }, (_, i) =>
    i === 4 ? [110, 111, 104, 105] : i === 5 ? [104, 113, 103, 112] : [108, 109, 107, 108]));
  const now = 11 * hour + 1000;
  const loader = async (...args: Parameters<typeof import("./market-data.js").fetchKlines>): Promise<KlineResult> => {
    const [exchange, symbol, interval, , market] = args;
    if (exchange === "okx") throw new Error("connection failed");
    return {
      exchange,
      market: market ?? (exchange === "hyperliquid" ? "perp" : "spot"),
      symbol,
      interval,
      count: data.length,
      candles: data,
      latencyMs: 1,
    };
  };
  const result = await getCandlestickPatterns({ limit: 20 }, loader, now);
  assert.equal(result.requested, 10);
  assert.equal(result.succeeded, 9);
  assert.equal(result.errors[0].exchange, "okx");
  assert.ok(result.results.every((r) => r.candles === 11));
  assert.ok(result.results.every((r) => !("occurrences" in r)));
  assert.equal(result.crossExchange.find((p) => p.pattern === "bullish_engulfing")?.exchanges.length, 9);
  await assert.rejects(getCandlestickPatterns({ exchanges: [] }, loader, now), /supported exchanges/);
  await assert.rejects(getCandlestickPatterns({ pivotWindow: 0 }, loader, now), /pivotWindow/);
});
