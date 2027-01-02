import { it } from "node:test";
import assert from "node:assert/strict";
import { analyseCrossExchangeGoldenCross, getCrossExchangeGoldenCross } from "./golden-cross.js";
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

it("detects cross-exchange moving average crossovers from closed candles", () => {
  const candles = data("1d", 290);
  const end = Math.floor(NOW / INTERVAL_MS["1d"]) * INTERVAL_MS["1d"];
  const options = { fast: 10, slow: 40, limit: 50, includeSeries: true };
  const r = analyseCrossExchangeGoldenCross(candles, "1d", options, end);
  assert.equal(r.candleCount, 90);
  assert.equal(r.warmupCandles, 40);
  assert.ok(r.crossovers.length > 0);
  for (const c of r.crossovers) assert.equal(Date.parse(c.confirmedAt) - Date.parse(c.time), INTERVAL_MS["1d"]);
  const open = { ...candles.at(-1)!, openTimeMs: end };
  assert.deepEqual(analyseCrossExchangeGoldenCross([...candles, open], "1d", options, end), r);
  const stale = analyseCrossExchangeGoldenCross(candles.slice(0, -1), "1d", {}, end);
  assert.equal(stale.latest.fastIs, "unavailable");
});

it("compares exchanges and keeps results after an exchange failure", async () => {
  const loader: typeof fetchKlines = async (exchange: ExchangeId, symbol: string, interval: KlineInterval, limit: number, market?: MarketKind) => {
    if (exchange === "okx") throw new Error("unavailable");
    const candles = data(interval, limit);
    return { exchange, symbol, interval, count: candles.length, latencyMs: 0, market: market ?? "spot", candles };
  };
  const r = await getCrossExchangeGoldenCross({ exchanges: ["hyperliquid", "binance", "okx"], average: "ema" }, loader, NOW);
  assert.equal(r.succeeded, 2);
  assert.equal(r.errors[0]?.exchange, "okx");
  assert.equal(r.interval, "1d");
  assert.deepEqual(Object.values(r.comparison).flat().sort(), ["binance", "hyperliquid"]);
  for (const x of r.results) {
    assert.equal(x.candleCount, 90);
    assert.equal(x.warmupCandles, 200);
  }
  await assert.rejects(getCrossExchangeGoldenCross({ count: 100 }), /Reduce count/);
  await assert.rejects(getCrossExchangeGoldenCross({ fast: 200, slow: 100 }), /smaller than slow/);
  await assert.rejects(getCrossExchangeGoldenCross({ exchanges: [] }), /supported exchanges/);
});
