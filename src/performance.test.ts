import { test } from "node:test";
import assert from "node:assert/strict";
import { compareAssetPerformance, type CandleLoader } from "./performance.js";
import { INTERVAL_MS } from "./market-data.js";

const hour = INTERVAL_MS["1h"];
const loader: CandleLoader = async (exchange, symbol, interval) => {
  if (exchange === "okx") throw new Error("OKX unavailable");
  let prices = [100, 110, 99, 108.9, 119.79, 200];
  if (symbol === "ETH") prices = [50, 45, 50, 45, 50, 1];
  if (exchange === "binance") prices = [100, 110, 99, 108.9, 110, 300];
  return {
    exchange,
    market: exchange === "hyperliquid" ? "perp" : "spot",
    symbol,
    interval,
    count: prices.length,
    latencyMs: 1,
    candles: prices.map((close, i) => ({
      openTimeMs: i * INTERVAL_MS[interval],
      openTime: new Date(i * INTERVAL_MS[interval]).toISOString(),
      open: close,
      high: close,
      low: close,
      close,
      volume: 1,
    })),
  };
};

test("performance: closed candles, returns, drawdown and benchmark statistics", async () => {
  const r = await compareAssetPerformance(
    { symbols: ["ETH"], benchmark: "BTC" },
    loader,
    5 * hour + 1000,
  );
  assert.equal(r.succeeded, 2);
  const btc = r.series[0] as any;
  const eth = r.series[1] as any;
  assert.equal(btc.id, "hyperliquid:BTC");
  assert.equal(btc.benchmarkOnly, true);
  assert.equal(btc.returnPercent, 19.79);
  assert.equal(btc.maxDrawdownPercent, -10);
  assert.equal(btc.correlationWithBenchmark, 1);
  assert.equal(btc.betaToBenchmark, 1);
  assert.equal(eth.benchmark, "hyperliquid:BTC");
  assert.equal(eth.differenceFromBenchmarkPercentagePoints, -19.79);
  assert.ok(eth.correlationWithBenchmark < 0);
});

test("performance: compares exchanges, preserves partial failures and ignores gaps", async () => {
  const r = await compareAssetPerformance(
    { symbols: ["BTC"], exchanges: ["hyperliquid", "binance", "okx"] },
    loader,
    5 * hour,
  );
  assert.equal(r.succeeded, 2);
  assert.deepEqual(r.errors, [{ exchange: "okx", symbol: "BTC", error: "OKX unavailable" }]);
  assert.equal(r.crossExchange[0].returnSpreadPercentagePoints, 9.79);

  const gapLoader: CandleLoader = async (...args) => {
    const data = await loader(...args);
    const candles = data.candles.filter((_, i) => i !== 2);
    return { ...data, candles, count: candles.length };
  };
  const gap = (await compareAssetPerformance({ symbols: ["BTC"] }, gapLoader, 5 * hour)).series[0] as any;
  assert.equal(gap.missingIntervals, 1);
  assert.equal(gap.returnIntervals, 2);

  const failed = await compareAssetPerformance({ symbols: ["BTC"], exchanges: ["okx"] }, loader);
  assert.equal(failed.succeeded, 0);
  assert.equal(failed.commonWindow, null);
});

test("performance: aligns different ranges and handles constant prices", async () => {
  const mixed: CandleLoader = async (exchange, symbol, interval, limit, market) => {
    const data = await loader(exchange, symbol, interval, limit, market);
    if (symbol === "SOL") {
      const candles = data.candles.slice(1).map((c) => ({ ...c, open: 10, high: 10, low: 10, close: 10 }));
      return { ...data, candles, count: candles.length };
    }
    return data;
  };
  const r = await compareAssetPerformance({ symbols: ["BTC", "SOL"] }, mixed, 5 * hour);
  const sol = r.series.find((s) => s.requestedSymbol === "SOL") as any;
  const btc = r.series.find((s) => s.requestedSymbol === "BTC") as any;
  assert.equal(btc.from, new Date(hour).toISOString());
  assert.equal(sol.returnPercent, 0);
  assert.equal(sol.correlationWithBenchmark, null);
  await assert.rejects(compareAssetPerformance({ symbols: [] }, loader), /symbols/);
  await assert.rejects(compareAssetPerformance({ limit: 2 }, loader), /limit/);
  await assert.rejects(
    compareAssetPerformance(
      {
        symbols: ["A", "B", "C", "D", "E"],
        exchanges: ["hyperliquid", "binance", "bybit", "okx", "bitget", "kucoin", "gate", "coinbase", "kraken"],
      },
      loader,
    ),
    /40 series/,
  );
});
