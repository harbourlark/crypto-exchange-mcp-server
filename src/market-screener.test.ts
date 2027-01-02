import { test } from "node:test";
import assert from "node:assert/strict";
import { createMarketScreener, type ScreenerLoader, type ScreenerTicker } from "./market-screener.js";
import { ALL_EXCHANGES, type ExchangeId } from "./types.js";

function ticker(exchange: ExchangeId, asset: string, price: number, change: number | null, volume = 500_000): ScreenerTicker {
  return {
    asset, exchange, symbol: asset + "-USD", quote: "USD", market: "spot", price,
    change24hPercent: change, high24h: price * 1.1, low24h: price * 0.9,
    range24hPercent: 20, rangePositionPercent: 50, quoteVolume24h: volume,
    bid: price, ask: price, spreadBps: 2, fundingRate: null,
  };
}

test("market screener scans all exchanges, ranks movers and separates failures", async () => {
  const calls: ExchangeId[] = [];
  const screener = createMarketScreener(async exchange => {
    calls.push(exchange);
    if (exchange === "okx") throw new Error("unavailable");
    return [
      ticker(exchange, "BTC", 100, exchange === "kraken" ? null : 3),
      ticker(exchange, "ETH", 50, -4),
      ticker(exchange, "SMALL", 1, 90, 10),
    ];
  });
  const r = await screener();
  assert.deepEqual(calls, [...ALL_EXCHANGES]);
  assert.equal(r.succeeded, 9);
  assert.equal(r.failed, 1);
  assert.equal(r.errors[0]?.exchange, "okx");
  assert.equal(r.breadth.markets, 18);
  assert.equal(r.breadth.advancing, 8);
  assert.equal(r.breadth.declining, 9);
  assert.equal(r.breadth.changeUnavailable, 1);
  assert.ok(r.topGainers.every(t => t.asset === "BTC"));
  assert.ok(r.topLosers.every(t => t.asset === "ETH"));
  assert.equal(r.assets[0]?.exchangeCount, 9);
  const page = await screener({ sort: "losers", limit: 4, offset: 4 });
  assert.equal(page.total, 9);
  assert.equal(page.markets.length, 4);
  assert.equal(page.nextOffset, 8);
});

test("market screener compares snapshots without treating failed exchanges as removed markets", async () => {
  let phase = 1;
  const loader: ScreenerLoader = async exchange => {
    if (phase === 2 && exchange === "binance") throw new Error("unavailable");
    if (phase === 1) return [ticker(exchange, "BTC", 100, 1), ticker(exchange, "OLD", 10, 1), ticker(exchange, "LOW", 10, 1, 10)];
    return [ticker(exchange, "BTC", 110, 1), ticker(exchange, "NEW", 10, 1), ticker(exchange, "LOW", 10, 1)];
  };
  const screener = createMarketScreener(loader);
  const first = await screener({ exchanges: ["hyperliquid", "binance"] });
  assert.ok(first.snapshotId);
  phase = 2;
  const second = await screener({ exchanges: ["hyperliquid", "binance"], previousSnapshotId: first.snapshotId });
  assert.deepEqual(second.comparison?.comparableExchanges, ["hyperliquid"]);
  assert.deepEqual(second.comparison?.skippedExchanges, ["binance"]);
  assert.deepEqual(
    Object.fromEntries((second.comparison?.changes ?? []).map(c => [c.asset, c.status])),
    { BTC: "price-move", OLD: "disappeared", NEW: "appeared", LOW: "entered-filter" },
  );
  await assert.rejects(screener({ previousSnapshotId: first.snapshotId, hyperliquidMarket: "spot" }), /same hyperliquidMarket/);
});

test("market screener applies filters and expires saved snapshots", async () => {
  let time = 0;
  const screener = createMarketScreener(async exchange => exchange === "hyperliquid"
    ? [ticker(exchange, "BTC", 100, 2)]
    : [ticker(exchange, "BTC", 102, 2), ticker(exchange, "ETH", 20, 2)], () => time);
  const r = await screener({ exchanges: ["hyperliquid", "binance"], minExchanges: 2, assets: ["XBT", "ETH"] });
  assert.deepEqual(r.markets.map(t => t.asset), ["BTC", "BTC"]);
  assert.ok(r.snapshotId);
  time = 60 * 60 * 1000;
  await assert.rejects(screener({ previousSnapshotId: r.snapshotId }), /expired/);
  await assert.rejects(screener({ minPrice: 10, maxPrice: 5 }), /minPrice/);
  const failed = await createMarketScreener(async () => { throw new Error("down"); })({ exchanges: ["binance"] });
  assert.equal(failed.succeeded, 0);
  assert.equal(failed.snapshotId, null);
});
