import { test } from "node:test";
import assert from "node:assert/strict";
import { calculateVolumeProfile, getVolumeProfile } from "./volume-profile.js";
import { INTERVAL_MS, type Candle, type fetchKlines } from "./market-data.js";

function candle(i: number, low: number, high: number, close: number, volume: number): Candle {
  return {
    openTimeMs: i * INTERVAL_MS["1h"],
    openTime: new Date(i * INTERVAL_MS["1h"]).toISOString(),
    open: close,
    high,
    low,
    close,
    volume,
  };
}

test("volume profile distributes volume and calculates point of control, value area and VWAP", () => {
  const p = calculateVolumeProfile(
    [candle(0, 100, 150, 125, 50), candle(1, 120, 130, 125, 100), candle(2, 150, 150, 150, 10)],
    5,
    50,
  );
  assert.equal(p.totalVolume, 160);
  assert.deepEqual(p.profile.map((r) => r.volume), [10, 10, 110, 10, 20]);
  assert.equal(p.pointOfControl?.low, 120);
  assert.equal(p.valueArea?.low, 120);
  assert.equal(p.valueArea?.high, 130);
  assert.equal(p.valueArea?.lastClosePosition, "above");
  assert.equal(p.vwap, round((125 * 50 + 125 * 100 + 150 * 10) / 160));

  const flat = calculateVolumeProfile([candle(0, 42, 42, 42, 3)], 20, 70);
  assert.equal(flat.profile.length, 1);
  assert.equal(flat.valueArea?.lastClosePosition, "inside");
  const empty = calculateVolumeProfile([candle(0, 40, 44, 42, 0)], 5, 70);
  assert.equal(empty.pointOfControl, null);
  assert.equal(empty.vwap, null);
});

function round(value: number): number {
  return Number(value.toPrecision(12));
}

test("volume profile aligns exchanges, excludes open candles and reports partial failures", async () => {
  const loader: typeof fetchKlines = async (exchange, symbol, interval) => {
    if (exchange === "okx") throw new Error("OKX unavailable");
    let candles = Array.from({ length: 12 }, (_, i) => candle(i, 100 + i, 102 + i, 101 + i, i === 11 ? 1000 : 10));
    if (exchange === "binance") candles = candles.slice(1);
    return { exchange, market: "spot", symbol, interval, count: candles.length, candles, latencyMs: 1 };
  };
  const r = await getVolumeProfile(
    { exchanges: ["hyperliquid", "binance", "okx"], limit: 10, bins: 5 },
    loader,
    11 * INTERVAL_MS["1h"],
  );
  assert.equal(r.succeeded, 2);
  assert.deepEqual(r.errors, [{ exchange: "okx", error: "OKX unavailable" }]);
  for (const p of r.profiles) {
    assert.equal(p.from, new Date(INTERVAL_MS["1h"]).toISOString());
    assert.equal(p.to, new Date(10 * INTERVAL_MS["1h"]).toISOString());
    assert.equal(p.totalVolume, 100);
  }
  await assert.rejects(getVolumeProfile({ bins: 1 }, loader), /bins/);
  await assert.rejects(getVolumeProfile({ symbol: " " }, loader), /symbol/);
});
