import { it } from "node:test";
import assert from "node:assert/strict";
import { analyseCrossExchangeMacd, getCrossExchangeMacd } from "./macd.js";
import { INTERVAL_MS, type Candle, type KlineInterval, type MarketKind, type fetchKlines } from "./market-data.js";
import type { ExchangeId } from "./types.js";

const NOW = Date.parse("2027-01-02T03:00:00Z");
function data(interval: KlineInterval, limit: number): Candle[] {
  const step = INTERVAL_MS[interval];
  const end = Math.floor(NOW / step) * step;
  return Array.from({ length: limit }, (_, i) => {
    const t = end - (limit - i) * step;
    const v = 150 + 30 * Math.sin(i / 30);
    return { openTimeMs: t, openTime: new Date(t).toISOString(), open: v, high: v, low: v, close: v, volume: 1 };
  });
}

it("calculates cross-exchange MACD from closed candles", () => {
  const candles = data("1d", 290);
  const end = Math.floor(NOW / INTERVAL_MS["1d"]) * INTERVAL_MS["1d"];
  const options = { limit: 50, includeSeries: true };
  const r = analyseCrossExchangeMacd(candles, "1d", options, end);
  assert.equal(r.candleCount, 90);
  assert.equal(r.warmupCandles, 87);
  assert.ok(r.events.length > 0);
  for (const s of r.series!) {
    assert.ok(s.macd !== null && s.signal !== null && s.histogram !== null);
    assert.ok(Math.abs(s.macd - s.signal - s.histogram) < 1e-6);
  }
  const open = { ...candles.at(-1)!, openTimeMs: end };
  assert.deepEqual(analyseCrossExchangeMacd([...candles, open], "1d", options, end), r);
  const stale = analyseCrossExchangeMacd(candles.slice(0, -1), "1d", {}, end);
  assert.equal(stale.latest.macdVsSignal, "unavailable");
  const flat = candles.map(c => ({ ...c, open: 100, high: 100, low: 100, close: 100 }));
  const unchanged = analyseCrossExchangeMacd(flat, "1d", {}, end);
  assert.equal(unchanged.latest.macd, 0);
  assert.equal(unchanged.latest.histogram, 0);
  assert.equal(unchanged.totalEvents, 0);
});

it("compares MACD across exchanges and keeps results after an exchange failure", async () => {
  const loader: typeof fetchKlines = async (exchange: ExchangeId, symbol: string, interval: KlineInterval, limit: number, market?: MarketKind) => {
    if (exchange === "okx") throw new Error("unavailable");
    const candles = data(interval, limit);
    return { exchange, symbol, interval, count: candles.length, latencyMs: 0, market: market ?? "spot", candles };
  };
  const r = await getCrossExchangeMacd({ exchanges: ["hyperliquid", "binance", "okx"] }, loader, NOW);
  assert.equal(r.succeeded, 2);
  assert.equal(r.errors[0]?.exchange, "okx");
  assert.equal(r.interval, "1d");
  assert.deepEqual(Object.values(r.comparison).flat().sort(), ["binance", "hyperliquid"]);
  for (const x of r.results) {
    assert.equal(x.candleCount, 90);
    assert.equal(x.warmupCandles, 87);
  }
  const longer = await getCrossExchangeMacd({ exchanges: ["binance"], count: 250 }, loader, NOW);
  assert.equal(longer.results[0]!.candleCount, 250);
  assert.equal(longer.results[0]!.warmupCandles, 48);
  await assert.rejects(getCrossExchangeMacd({ count: 280 }), /Reduce count/);
  await assert.rejects(getCrossExchangeMacd({ fast: 30, slow: 20 }), /smaller than slow/);
  await assert.rejects(getCrossExchangeMacd({ exchanges: [] }), /supported exchanges/);
});
