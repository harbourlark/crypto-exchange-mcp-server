import { test } from "node:test";
import assert from "node:assert/strict";
import { compareCrossExchangeHistory, findHyperliquidSpot } from "./cross-exchange-history.js";
import { INTERVAL_MS, type Candle, type fetchKlines } from "./market-data.js";

const hour = INTERVAL_MS["1h"];
const now = 10 * hour + 1000;

function candle(i: number, close: number): Candle {
  return {
    openTimeMs: i * hour,
    openTime: new Date(i * hour).toISOString(),
    open: close,
    high: close,
    low: close,
    close,
    volume: 1,
  };
}

const loader: typeof fetchKlines = async (exchange, symbol, interval, _limit, market) => {
  if (exchange === "okx") throw new Error("OKX unavailable");
  let candles = [6, 7, 8, 9, 10].map((i) => candle(i, exchange === "hyperliquid" ? 100 : 101));
  candles[4] = candle(10, 100_000);
  if (exchange === "binance") {
    candles = [candle(6, 101), candle(8, 100), candle(9, 99), candle(9, 99)];
  }
  if (exchange === "kraken") {
    candles = [candle(6, 100), candle(7, 100), { ...candle(8, 100), high: 90 }, candle(8, 100)];
    candles = candles.slice(0, 3);
    candles.push(candle(8.5, 100));
  }
  return { exchange, market: market ?? "spot", symbol, interval, count: candles.length, candles, latencyMs: 1 };
};

test("historical comparison aligns closed candles across all 10 exchanges", async () => {
  const r = await compareCrossExchangeHistory({ limit: 4, includeHistory: true }, loader, now);
  assert.equal(r.succeeded, 9);
  assert.equal(r.referenceExchange, "hyperliquid");
  assert.deepEqual(r.errors, [{ exchange: "okx", error: "OKX unavailable" }]);
  assert.equal(r.history?.length, 4);
  assert.equal(r.history?.[0].medianClose, 101);
  const bybit = r.results.find((x) => x.exchange === "bybit");
  assert.equal(bybit?.matchedCandles, 4);
  assert.equal(bybit?.latest?.deviationBps, 100);
  assert.equal(bybit?.thresholdBreaches, 4);
  const binance = r.results.find((x) => x.exchange === "binance");
  assert.equal(binance?.missingCandles, 1);
  assert.equal(binance?.duplicateCandles, 1);
  assert.equal(binance?.latest?.deviationBps, -100);
  const kraken = r.results.find((x) => x.exchange === "kraken");
  assert.equal(kraken?.invalidCandles, 1);
  assert.equal(kraken?.misalignedCandles, 1);
  assert.equal(kraken?.stale, true);
  assert.equal(kraken?.missingCandles, 2);
});

test("historical comparison handles reference failures and spot symbols", async () => {
  const fallback = await compareCrossExchangeHistory(
    { exchanges: ["okx", "binance", "bybit"], limit: 4 }, loader, now,
  );
  assert.equal(fallback.referenceExchange, "binance");
  assert.equal(fallback.referenceFallback, true);

  const explicit = await compareCrossExchangeHistory(
    { exchanges: ["okx", "hyperliquid", "binance"], referenceExchange: "okx", limit: 4 }, loader, now,
  );
  assert.equal(explicit.referenceExchange, null);
  assert.equal(explicit.results[0].meanDeviationBps, null);
  assert.equal(explicit.comparableIntervals, 3);

  const spot = await compareCrossExchangeHistory(
    { symbol: "BTC", exchanges: ["hyperliquid", "binance"], market: "spot", limit: 4 },
    loader,
    now,
    async () => ({ coin: "@142", pair: "UBTC/USDC", wrapped: true }),
  );
  assert.equal(spot.results[0].symbol, "@142");
  assert.equal(spot.results[0].market, "spot");
  assert.match(spot.results[0].note ?? "", /UBTC/);
});

test("historical comparison resolves Hyperliquid spot pairs and rejects invalid requests", async () => {
  type Meta = Parameters<typeof findHyperliquidSpot>[0];
  const meta = {
    tokens: [
      { index: 0, name: "USDC" },
      { index: 1, name: "UBTC" },
      { index: 2, name: "HYPE" },
      { index: 3, name: "USDT0" },
    ],
    universe: [
      { index: 1, name: "@1", tokens: [2, 3], isCanonical: false },
      { index: 2, name: "@2", tokens: [2, 0], isCanonical: false },
      { index: 3, name: "@3", tokens: [1, 0], isCanonical: false },
    ],
  } as unknown as Meta;
  assert.deepEqual(findHyperliquidSpot(meta, "HYPE"), { coin: "@2", pair: "HYPE/USDC", wrapped: false });
  assert.deepEqual(findHyperliquidSpot(meta, "BTCUSDT"), { coin: "@3", pair: "UBTC/USDC", wrapped: true });
  assert.throws(() => findHyperliquidSpot(meta, "DOGE"), /No Hyperliquid/);

  await assert.rejects(compareCrossExchangeHistory({ limit: 199 }, loader, now), /limit/);
  await assert.rejects(compareCrossExchangeHistory({ exchanges: ["binance", "binance"] }, loader, now), /different supported/);
  await assert.rejects(compareCrossExchangeHistory(
    { exchanges: ["binance", "bybit"], referenceExchange: "hyperliquid" }, loader, now,
  ), /referenceExchange/);
  await assert.rejects(compareCrossExchangeHistory({ symbol: "xyz:TSLA" }, loader, now), /shared/);
});

test("historical comparison builds UTC daily candles for HTX", async () => {
  const day = INTERVAL_MS["1d"];
  const quarter = INTERVAL_MS["4h"];
  const dailyLoader: typeof fetchKlines = async (exchange, symbol, interval, _limit, market) => {
    const candles: Candle[] = [];
    if (exchange === "htx") {
      assert.equal(interval, "4h");
      for (let t = 2 * day; t < 5 * day; t += quarter) {
        if (t === 3 * day + quarter) continue;
        candles.push({ ...candle(0, 102), openTimeMs: t, openTime: new Date(t).toISOString() });
      }
    } else {
      assert.equal(interval, "1d");
      for (let d = 2; d < 5; d++) {
        candles.push({ ...candle(0, 100), openTimeMs: d * day, openTime: new Date(d * day).toISOString() });
      }
    }
    return { exchange, market: market ?? "spot", symbol, interval, count: candles.length, candles, latencyMs: 1 };
  };
  const r = await compareCrossExchangeHistory(
    { exchanges: ["hyperliquid", "htx"], interval: "1d", limit: 2 },
    dailyLoader,
    4 * day + quarter,
  );
  assert.equal(r.results[1].validCandles, 1);
  assert.equal(r.results[1].missingCandles, 1);
  assert.equal(r.results[1].latest?.deviationBps, 200);
});
