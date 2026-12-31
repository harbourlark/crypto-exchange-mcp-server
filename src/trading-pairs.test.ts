import { test } from "node:test";
import assert from "node:assert/strict";
import { findTradingPairs, type TradingPair, type TradingPairLoader } from "./trading-pairs.js";

function pair(exchange: TradingPair["exchange"], base: string, quote: string, extra: Partial<TradingPair> = {}): TradingPair {
  return {
    exchange, base, quote, type: "spot", symbol: base + quote, pair: base + "/" + quote,
    active: true, status: "online", priceTick: 0.01, sizeStep: 0.001, minSize: 0.001, minValue: 5,
    ...extra,
  };
}

const loader: TradingPairLoader = async (exchange, hip3) => {
  if (exchange === "okx") throw new Error("OKX unavailable");
  if (exchange === "hyperliquid") {
    const rows = [pair(exchange, "BTC", "USDC"), pair(exchange, "BTC", "USDC", { type: "perpetual", symbol: "BTC" })];
    if (hip3) rows.push(pair(exchange, "XYZ:TSLA", "USDC", { type: "perpetual", symbol: "xyz:TSLA" }));
    return rows;
  }
  if (exchange === "binance") return [
    pair(exchange, "BTC", "USDT"),
    pair(exchange, "BTC", "USDC"),
    pair(exchange, "ETH", "USDC", { active: false, status: "halt" }),
  ];
  return [];
};

test("trading pairs: defaults to ten venues and reports partial failures", async () => {
  const r = await findTradingPairs({ base: "xbt" }, loader);
  assert.equal(r.requestedExchanges.length, 10);
  assert.equal(r.succeeded, 9);
  assert.equal(r.failed, 1);
  assert.equal(r.errors[0]?.exchange, "okx");
  assert.equal(r.total, 4);
});

test("trading pairs: common pairs, inactive markets, HIP-3 and pagination", async () => {
  const common = await findTradingPairs({ exchanges: ["hyperliquid", "binance"], commonOnly: true }, loader);
  assert.equal(common.total, 2);
  assert.ok(common.pairs.every(p => p.pair === "BTC/USDC" && p.type === "spot"));

  const hidden = await findTradingPairs({ exchanges: ["binance"], base: "ETH" }, loader);
  assert.equal(hidden.total, 0);
  const shown = await findTradingPairs({ exchanges: ["binance"], base: "ETH", includeInactive: true }, loader);
  assert.equal(shown.total, 1);

  const hip3 = await findTradingPairs({ exchanges: ["hyperliquid", "binance"], marketType: "perpetual", includeHip3: true }, loader);
  assert.deepEqual(hip3.unsupported, ["binance"]);
  assert.equal(hip3.total, 2);

  const page = await findTradingPairs({ exchanges: ["binance"], limit: 1 }, loader);
  assert.equal(page.pairs.length, 1);
  assert.equal(page.nextOffset, 1);
  const last = await findTradingPairs({ exchanges: ["binance"], limit: 1, offset: 1 }, loader);
  assert.equal(last.nextOffset, null);
});

test("trading pairs: rejects invalid queries and reports total failure", async () => {
  await assert.rejects(findTradingPairs({ limit: 201 }, loader), /limit/);
  await assert.rejects(findTradingPairs({ base: " " }, loader), /base/);
  await assert.rejects(findTradingPairs({ exchanges: [] }, loader), /exchanges/);
  const r = await findTradingPairs({ exchanges: ["okx"] }, loader);
  assert.equal(r.succeeded, 0);
  assert.equal(r.pairs.length, 0);
});
