
import { it } from "node:test";
import assert from "node:assert/strict";
import { RSI_DIVERGENCE_TYPES, analyseCrossExchangeDivergence, getCrossExchangeRsiDivergence } from "./rsi-divergence.js";
import { INTERVAL_MS, type Candle, type KlineInterval, type MarketKind, type fetchKlines } from "./market-data.js";
import type { ExchangeId } from "./types.js";

const NOW = Date.parse("2027-01-02T03:00:00Z");

function makeCandle(t: number, close: number): Candle {
  return { openTimeMs: t, openTime: new Date(t).toISOString(), open: close, high: close, low: close, close, volume: 1 };
}

function waves(interval: KlineInterval, limit: number): Candle[] {
  const step = INTERVAL_MS[interval];
  const end = Math.floor(NOW / step) * step;
  return Array.from({ length: limit }, (_, i) =>
    makeCandle(end - (limit - i) * step, 150 + 12 * Math.sin(i / 4) + 8 * Math.sin(i / 13) + 4 * Math.sin(i / 2.3)));
}

it("detects confirmed RSI divergences and resets across missing candles", () => {
  const data = waves("1h", 256);
  const r = analyseCrossExchangeDivergence(data, "1h", { count: 200, pivot: 2, includeSeries: true }, NOW);
  assert.equal(r.candleCount, 200);
  assert.equal(r.warmupCandles, 56);
  assert.ok(r.divergences.length > 0);
  for (const d of r.divergences) assert.equal(Date.parse(d.confirmedAt) - Date.parse(d.time), 3 * INTERVAL_MS["1h"]);
  const withOpen = analyseCrossExchangeDivergence([...data, makeCandle(NOW, 1000)], "1h",
    { count: 200, pivot: 2, includeSeries: true }, NOW);
  assert.deepEqual(withOpen, r);
  const missing = data.filter((_, i) => i !== 250);
  const gap = analyseCrossExchangeDivergence(missing, "1h", { count: 200, includeSeries: true }, NOW);
  assert.equal(gap.missingCandles, 1);
  assert.equal(gap.series?.at(-5)?.rsi, null);
  const stale = analyseCrossExchangeDivergence(data.slice(0, -1), "1h", {}, NOW);
  assert.equal(stale.stale, true);
});


it("compares recent divergences and keeps results when an exchange fails", async () => {
  const step = INTERVAL_MS["1h"];
  const long = waves("1h", 498);
  const analysis = analyseCrossExchangeDivergence(long, "1h", { count: 498, period: 14, pivot: 2, limit: 50 }, NOW);
  // Hidden divergences are not invalidated by a later close.
  const chosen = analysis.divergences.find(d => d.type.startsWith("hidden") &&
    Date.parse(d.confirmedAt) - long[0]!.openTimeMs >= 120 * step);
  assert.ok(chosen);
  const end = Date.parse(chosen.confirmedAt);
  const loader: typeof fetchKlines = async (exchange: ExchangeId, symbol: string, interval: KlineInterval,
    limit: number, market?: MarketKind) => {
    if (exchange === "okx") throw new Error("unavailable");
    const candles = long.filter(c => c.openTimeMs < end).slice(-limit);
    return { exchange, symbol, interval, count: candles.length, latencyMs: 0,
      market: market ?? (exchange === "hyperliquid" ? "perp" : "spot"), candles };
  };
  const r = await getCrossExchangeRsiDivergence({
    exchanges: ["hyperliquid", "binance", "okx"], pivot: 2
  }, loader, end);
  assert.equal(r.succeeded, 2);
  assert.equal(r.errors[0]?.exchange, "okx");
  assert.equal(r.results[0]!.divergences[0]!.id, chosen.id);
  assert.deepEqual(r.agreement, [{ type: chosen.type, exchanges: ["hyperliquid", "binance"] }]);

  const filtered = await getCrossExchangeRsiDivergence({
    exchanges: ["hyperliquid"], pivot: 2, types: ["regular-bullish"], limit: 50
  }, loader, end);
  assert.ok(filtered.results[0]!.divergences.every(d => d.type === "regular-bullish"));
  await assert.rejects(getCrossExchangeRsiDivergence({ count: 280 }), /Reduce count/);
  await assert.rejects(getCrossExchangeRsiDivergence({ exchanges: [] }), /supported exchanges/);
});
