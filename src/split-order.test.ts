import { test } from "node:test";
import assert from "node:assert/strict";
import { estimateSplitOrder, planSplitOrder } from "./split-order.js";
import type { ExchangeId, NormalizedOrderBook } from "./types.js";

function book(exchange: ExchangeId, bid: number, ask: number, size = 1): NormalizedOrderBook {
  return {
    exchange,
    market: exchange + " BTC",
    symbol: "BTC",
    bids: [{ price: bid, size }, { price: bid - 2, size }],
    asks: [{ price: ask, size }, { price: ask + 2, size }],
    latencyMs: 1,
    timestampMs: 1000,
  };
}
const books = [book("hyperliquid", 99, 100), book("binance", 98, 101), book("okx", 97, 104)];
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-8, a + " != " + b);

test("split buys consume the lowest asks across exchanges", () => {
  const p = planSplitOrder({ symbol: "BTC", side: "buy", quantity: 3 }, books);
  assert.equal(p.combined.status, "filled");
  close(p.combined.quantity, 3);
  close(p.combined.notional, 100 + 101 + 102);
  assert.equal(p.combined.allocations.length, 2);
  assert.equal(p.improvementOverBestSingleBps, null);
});

test("split sells consume the highest bids", () => {
  const p = planSplitOrder({ symbol: "BTC", side: "sell", quantity: 2 }, books);
  close(p.combined.notional, 99 + 98);
});

test("notional orders match the requested quote amount on both sides", () => {
  for (const side of ["buy", "sell"] as const) {
    const p = planSplitOrder({ symbol: "BTC", side, notional: 250 }, books);
    close(p.combined.notional, 250);
    close(p.combined.allocations.reduce((n, a) => n + a.notional, 0), 250);
  }
});

test("limit prices and allocation caps return partial fills", () => {
  const limited = planSplitOrder({ symbol: "BTC", side: "buy", quantity: 3, limitPrice: 101 }, books);
  assert.equal(limited.combined.status, "partial");
  close(limited.combined.quantity, 2);
  close(limited.combined.unfilled, 1);
  const capped = planSplitOrder({ symbol: "BTC", side: "sell", quantity: 2, maxExchangeSharePercent: 25 }, books);
  for (const a of capped.combined.allocations) assert.ok(a.quantity <= 0.5 + 1e-8);
  close(capped.combined.quantity, 1.5);
  const sellLimit = planSplitOrder({ symbol: "BTC", side: "sell", quantity: 1, limitPrice: 100 }, books);
  assert.equal(sellLimit.combined.status, "unfilled");
});

test("maximum exchange count selects the best subset", () => {
  const p = planSplitOrder({ symbol: "BTC", side: "buy", quantity: 2, maxExchanges: 1 }, books);
  assert.equal(p.combined.allocations.length, 1);
  assert.equal(p.combined.allocations[0]!.exchange, "hyperliquid");
  close(p.combined.notional, 202);
  assert.equal(p.bestSingleExchange, "hyperliquid");
});

test("outliers, duplicate books, crossed books and empty books are handled", () => {
  const crossed = book("kraken", 110, 90);
  const empty = { ...book("htx", 99, 100), bids: [] };
  const p = planSplitOrder({ symbol: "BTC", side: "buy", quantity: 1 }, [
    ...books, books[0]!, book("coinbase", 999, 1000), crossed, empty,
  ]);
  assert.equal(p.books.length, 3);
  assert.deepEqual(p.excluded.map((e) => e.exchange).sort(), ["coinbase", "htx", "kraken"]);
});

test("invalid order sizes are rejected before loading data", async () => {
  let calls = 0;
  const loader = async () => { calls++; return books[0]!; };
  await assert.rejects(estimateSplitOrder({ symbol: "BTC", side: "buy" }, loader), /exactly one/);
  await assert.rejects(estimateSplitOrder({ symbol: "BTC", side: "buy", quantity: 1, notional: 1 }, loader), /exactly one/);
  await assert.rejects(estimateSplitOrder({ symbol: "BTC", side: "buy", quantity: -1 }, loader), /positive/);
  assert.equal(calls, 0);
});

test("live loader preserves successful books when an exchange fails or times out", async () => {
  const p = await estimateSplitOrder(
    { symbol: "BTC", side: "buy", quantity: 1, exchanges: ["hyperliquid", "binance", "okx", "hyperliquid"] },
    async (exchange) => {
      if (exchange === "binance") throw new Error("unavailable");
      if (exchange === "okx") return new Promise<NormalizedOrderBook>(() => {});
      return books[0]!;
    },
    20,
  );
  assert.equal(p.succeeded, 1);
  assert.equal(p.errors.length, 2);
  assert.equal(p.combined.status, "filled");
});
