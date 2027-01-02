import { it } from "node:test";
import assert from "node:assert/strict";
import { calculateExchangeVwap, getCrossExchangeVwap, parseVwapSelection } from "./vwap.js";
import type { Candle, KlineInterval, MarketKind, fetchKlines } from "./market-data.js";
import { INTERVAL_MS } from "./market-data.js";
import type { ExchangeId } from "./types.js";

const NOW = Date.parse("2027-01-02T03:00:00Z");

function makeCandle(t: number, close: number, volume: number): Candle {
  return { openTimeMs: t, openTime: new Date(t).toISOString(), open: close, high: close, low: close, close, volume };
}

function loader(calls: { exchange: ExchangeId; interval: KlineInterval; limit: number }[], now = NOW): typeof fetchKlines {
  return async (exchange: ExchangeId, symbol: string, interval: KlineInterval, limit: number, market?: MarketKind) => {
    calls.push({ exchange, interval, limit });
    if (exchange === "okx") throw new Error("unavailable");
    const step = INTERVAL_MS[interval];
    const end = Math.floor(now / step) * step;
    const candles: Candle[] = [];
    for (let i = limit; i >= 1; i--) {
      const t = end - i * step;
      candles.push(i % 2 === 0 ? makeCandle(t, 100, 2) : makeCandle(t, 110, 8));
    }
    candles.push(makeCandle(end, 1000, 1000));
    return { exchange, symbol, interval, count: candles.length, latencyMs: 0, market: market ?? (exchange === "hyperliquid" ? "perp" : "spot"), candles };
  };
}

it("calculates VWAP and weighted bands", () => {
  const s = parseVwapSelection({ interval: "1h", source: "close" }, Date.parse("2027-01-02T02:00:00Z"));
  const r = calculateExchangeVwap([
    makeCandle(Date.parse("2027-01-02T00:00:00Z"), 100, 2),
    makeCandle(Date.parse("2027-01-02T01:00:00Z"), 110, 8),
  ], s, s.plans[0]!);
  assert.ok(Math.abs(r.latest.vwap! - 108) < 1e-8);
  assert.ok(Math.abs(r.latest.standardDeviation! - 4) < 1e-8);
  assert.equal(r.latest.cross, "above");
  assert.equal(r.partial, false);
});

it("compares exchanges and keeps results when one exchange fails", async () => {
  const calls: { exchange: ExchangeId; interval: KlineInterval; limit: number }[] = [];
  const r = await getCrossExchangeVwap({
    exchanges: ["hyperliquid", "binance", "okx"], modes: ["daily", "weekly", "anchored", "rolling"],
    anchor: "2027-01-01T12:00:00Z", window: 5, history: 3,
  }, loader(calls), NOW);
  assert.equal(r.succeeded, 2);
  assert.equal(r.errors[0]!.exchange, "okx");
  assert.equal(calls.length, 3);
  for (const result of r.results) {
    assert.equal(result.values.length, 4);
    for (const v of result.values) {
      assert.equal(v.partial, false);
      assert.equal(v.history!.length, 3);
      assert.ok(Date.parse(v.latest.time) < NOW);
      assert.ok(v.latest.close < 1000);
    }
  }
});

it("marks missing candles and returns the previous period immediately after a reset", async () => {
  const s = parseVwapSelection({ interval: "1h" }, NOW);
  const r = calculateExchangeVwap([makeCandle(Date.parse("2027-01-02T01:00:00Z"), 100, 1)], s, s.plans[0]!);
  assert.equal(r.missingCandles, 2);
  assert.equal(r.partial, true);
  assert.equal(r.stale, true);
  assert.equal(r.latest.standardDeviation, 0);

  const reset = Date.parse("2027-01-04T00:00:00Z");
  const p = parseVwapSelection({ modes: ["daily", "weekly"] }, reset);
  assert.ok(p.plans.every(x => x.previousPeriod));
  assert.equal(new Date(p.plans[0]!.start).toISOString(), "2027-01-03T00:00:00.000Z");
  assert.equal(new Date(p.plans[1]!.start).toISOString(), "2026-12-28T00:00:00.000Z");
});

it("rejects invalid input before loading candles", async () => {
  const calls: { exchange: ExchangeId; interval: KlineInterval; limit: number }[] = [];
  for (const input of [
    { modes: ["anchored" as const] },
    { modes: ["anchored" as const], anchor: "2026-02-30" },
    { modes: ["monthly" as const], anchor: "2027-01-01" },
    { interval: "1m" as const, modes: ["weekly" as const] },
    { exchanges: [] },
  ]) {
    await assert.rejects(getCrossExchangeVwap(input, loader(calls), NOW));
  }
  assert.equal(calls.length, 0);
});
