import { it } from "node:test";
import assert from "node:assert/strict";
import { analyseCrossExchangeSupportResistance, getCrossExchangeSupportResistance } from "./support-resistance.js";
import { INTERVAL_MS, type Candle, type KlineInterval, type MarketKind, type fetchKlines } from "./market-data.js";
import type { ExchangeId } from "./types.js";

const NOW = Date.parse("2027-01-02T03:00:00Z");
function data(interval: KlineInterval, limit: number): Candle[] {
  const step = INTERVAL_MS[interval];
  const end = Math.floor(NOW / step) * step;
  return Array.from({ length: limit }, (_, i) => {
    const t = end - (limit - i) * step;
    const v = 150 + 30 * Math.sin(i / 5);
    return { openTimeMs: t, openTime: new Date(t).toISOString(), open: v, high: v, low: v, close: v, volume: 1 };
  });
}

it("calculates cross-exchange support and resistance from closed candles", () => {
  const candles = data("1d", 100);
  const end = Math.floor(NOW / INTERVAL_MS["1d"]) * INTERVAL_MS["1d"];
  const options = { limit: 50, includeSeries: true };
  const r = analyseCrossExchangeSupportResistance(candles, "1d", options, end);
  assert.equal(r.candleCount, 90);
  assert.ok(r.totalZones > 0);
  assert.ok(r.zones.length <= 10);
  assert.ok(r.totalEvents > 0);
  for (const z of r.zones) {
    assert.ok(z.high >= z.low);
    assert.ok((z.high - z.low) / z.low <= 0.010000001);
    assert.equal(z.kind, r.latest.close > z.high ? "support" : r.latest.close < z.low ? "resistance" : "inside");
  }
  const open = { ...candles.at(-1)!, openTimeMs: end };
  assert.deepEqual(analyseCrossExchangeSupportResistance([...candles, open], "1d", options, end), r);
  const stale = analyseCrossExchangeSupportResistance(candles.slice(0, -1), "1d", {}, end);
  assert.equal(stale.stale, true);
  assert.equal(stale.nearestResistance, null);
  const flat = candles.map(c => ({ ...c, open: 100, high: 100, low: 100, close: 100 }));
  assert.equal(analyseCrossExchangeSupportResistance(flat, "1d", {}, end).totalZones, 0);
});

it("finds shared zones and keeps results after an exchange failure", async () => {
  const loader: typeof fetchKlines = async (exchange: ExchangeId, symbol: string, interval: KlineInterval, limit: number, market?: MarketKind) => {
    if (exchange === "okx") throw new Error("unavailable");
    const candles = data(interval, limit);
    return { exchange, symbol, interval, count: candles.length, latencyMs: 0, market: market ?? "spot", candles };
  };
  const r = await getCrossExchangeSupportResistance({ exchanges: ["hyperliquid", "binance", "okx"] }, loader, NOW);
  assert.equal(r.succeeded, 2);
  assert.equal(r.errors[0]?.exchange, "okx");
  assert.ok(r.sharedZones.length > 0);
  assert.deepEqual([...r.sharedZones[0]!.exchanges].sort(), ["binance", "hyperliquid"]);
  const longer = await getCrossExchangeSupportResistance({ exchanges: ["binance"], count: 280 }, loader, NOW);
  assert.equal(longer.results[0]!.candleCount, 280);
  await assert.rejects(getCrossExchangeSupportResistance({ count: 281 }), /count/);
  await assert.rejects(getCrossExchangeSupportResistance({ tolerance: -1 }), /tolerance/);
  await assert.rejects(getCrossExchangeSupportResistance({ exchanges: [] }), /supported exchanges/);
});
