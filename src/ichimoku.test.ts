import { test } from "node:test";
import assert from "node:assert/strict";
import { calculateIchimoku, getIchimoku } from "./ichimoku.js";
import type { Candle, KlineResult } from "./market-data.js";

const H = 3_600_000;
function candles(count: number, direction = 1): Candle[] {
  return Array.from({ length: count }, (_, i) => {
    const close = 500 + direction * i;
    return { openTimeMs: i * H, openTime: new Date(i * H).toISOString(), open: close, high: close + 2, low: close - 2, close, volume: 10 };
  });
}
const mid = (period: number, end: number, direction = 1) => 500 + direction * (end - (period - 1) / 2);
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-8, a + " != " + b);

test("Ichimoku shifts leading spans forward and the lagging close backward", () => {
  const data = candles(100);
  const r = calculateIchimoku(data, "1h", { conversionPeriod: 9, basePeriod: 26, leadingPeriod: 52, displacement: 26, history: 3 });
  near(r.latest.conversion, mid(9, 99));
  near(r.latest.base, mid(26, 99));
  near(r.latest.cloud.spanA, (mid(9, 73) + mid(26, 73)) / 2);
  near(r.latest.cloud.spanB, mid(52, 73));
  near(r.projectedCloud.at(-1)!.spanB, mid(52, 99));
  assert.equal(r.projectedCloud.at(-1)!.time, new Date(125 * H).toISOString());
  assert.equal(r.latest.lagging.time, new Date(73 * H).toISOString());
  assert.equal(r.latest.alignment, "bullish");
  assert.equal(r.history?.length, 3);
});

test("Ichimoku reports bearish alignment, reversals and gaps", () => {
  assert.equal(calculateIchimoku(candles(100, -1), "1h").latest.alignment, "bearish");
  const data = candles(160).map((c, i) => {
    if (i < 100) return c;
    const close = 599 - (i - 99) * 4;
    return { ...c, open: close, high: close + 2, low: close - 2, close };
  });
  const r = calculateIchimoku(data, "1h");
  assert.ok(r.recentEvents.some(e => e.type === "conversion-base cross" && e.to === "below"));
  assert.ok(r.recentEvents.some(e => e.type === "cloud position change"));
  assert.ok(r.recentEvents.some(e => e.type === "cloud twist"));
  const gap = [...candles(10), ...candles(100).slice(10).filter((_, i) => i !== 0)];
  const g = calculateIchimoku(gap, "1h");
  assert.equal(g.missingIntervals, 1);
  assert.equal(g.discardedBeforeGap, 10);
  assert.throws(() => calculateIchimoku(candles(70), "1h"), /at least 78/);
});

test("cross-exchange Ichimoku excludes open candles and isolates failures", async () => {
  const loader = async (exchange: Parameters<typeof import("./market-data.js").fetchKlines>[0]): Promise<KlineResult> => {
    if (exchange === "okx") throw new Error("unavailable");
    const data = candles(101, exchange === "binance" ? -1 : 1);
    return { exchange, market: "spot", symbol: "BTC", interval: "1h", count: data.length, candles: [...data, data[0]], latencyMs: 1 };
  };
  const r = await getIchimoku({ exchanges: ["hyperliquid", "binance", "okx", "binance"], interval: "1h", limit: 100 }, loader, 100 * H);
  assert.equal(r.requested, 3);
  assert.equal(r.succeeded, 2);
  assert.equal(r.errors[0].exchange, "okx");
  assert.deepEqual(r.summary.above, ["hyperliquid"]);
  assert.deepEqual(r.summary.below, ["binance"]);
  assert.equal(r.results[0].candlesUsed, 100);
  await assert.rejects(getIchimoku({ limit: 50 }, loader), /limit must be at least/);
  await assert.rejects(getIchimoku({ conversionPeriod: 30 }, loader), /Periods must satisfy/);
});
