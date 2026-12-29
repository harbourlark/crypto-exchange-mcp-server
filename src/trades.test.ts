import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchRecentTrades, normaliseTrades, selectTrades, summariseTrades, type PublicTrade } from "./trades.js";

function trade(id: string, side: PublicTrade["side"], price: number, size: number, timestampMs: number): PublicTrade {
  return { id, side, price, size, notional: price * size, timestampMs, time: new Date(timestampMs).toISOString() };
}

test("trades: exchange sides are normalised to the taker side", () => {
  const t = 1_798_555_095_000;
  const hl = normaliseTrades.hyperliquid([
    { coin: "BTC", hash: "0x1", side: "B", px: "100", sz: "2", tid: 1, time: t, users: ["0xa", "0xb"] },
    { coin: "BTC", hash: "0x2", side: "A", px: "99", sz: "1", tid: 2, time: t, users: ["0xa", "0xb"] },
  ]);
  assert.deepEqual(hl.map((x) => x?.side), ["buy", "sell"]);
  assert.equal(hl[0]?.notional, 200);

  const binance = normaliseTrades.binance([
    { id: 1, price: "100", qty: "1", quoteQty: "100", time: t, isBuyerMaker: true, isBestMatch: true },
    { id: 2, price: "100", qty: "1", quoteQty: "100", time: t, isBuyerMaker: false, isBestMatch: true },
  ]);
  assert.deepEqual(binance.map((x) => x?.side), ["sell", "buy"]);

  const coinbase = normaliseTrades.coinbase({
    trades: [
      { trade_id: "1", product_id: "BTC-USD", price: "100", size: "1", time: new Date(t).toISOString(), side: "BUY" },
      { trade_id: "2", product_id: "BTC-USD", price: "100", size: "1", time: new Date(t).toISOString(), side: "SELL" },
    ],
    best_bid: "99",
    best_ask: "101",
  });
  assert.deepEqual(coinbase.map((x) => x?.side), ["sell", "buy"]);
  assert.equal(coinbase[0]?.timestampMs, t);
});

test("trades: different timestamp units become milliseconds", () => {
  const t = 1_798_555_095_000;
  const kucoin = normaliseTrades.kucoin({
    code: "200000",
    data: [{ sequence: "10", time: t * 1_000_000, price: "100", size: "1", side: "buy" }],
  });
  assert.equal(kucoin[0]?.timestampMs, t);

  const kraken = normaliseTrades.kraken({
    error: [],
    result: { last: "123", XXBTZUSD: [["100", "0.5", t / 1000 + 0.25, "s", "m", "", 42]] },
  });
  assert.equal(kraken.market, "XXBTZUSD");
  assert.equal(kraken.trades[0]?.timestampMs, t + 250);
  assert.equal(kraken.trades[0]?.side, "sell");
  assert.equal(kraken.trades[0]?.id, "42");

  const okx = normaliseTrades.okx([
    { instId: "BTC-USDT", side: "buy", sz: "1", px: "bad", tradeId: "1", ts: String(t) },
    { instId: "BTC-USDT", side: "unknown", sz: "1", px: "100", tradeId: "2", ts: String(t) },
    { instId: "BTC-USDT", side: "sell", sz: "1", px: "100", tradeId: "3", ts: String(t) },
  ]);
  const selected = selectTrades(okx);
  assert.equal(selected.skipped, 2);
  assert.deepEqual(selected.trades.map((x) => x.id), ["3"]);
});

test("trades: newest samples are deduplicated, limited and filtered", () => {
  const old = trade("1", "buy", 100, 1, 1000);
  const a = trade("9", "buy", 100, 2, 2000);
  const b = trade("10", "sell", 110, 3, 2000);
  const all = [old, a, b, a];

  assert.deepEqual(selectTrades(all, { limit: 2 }).trades.map((t) => t.id), ["10", "9"]);
  assert.deepEqual(selectTrades(all, { side: "buy" }).trades.map((t) => t.id), ["9", "1"]);
  const large = selectTrades(all, { minNotional: 200 });
  assert.equal(large.sample.length, 3);
  assert.deepEqual(large.trades.map((t) => t.id), ["10", "9"]);
  assert.equal(selectTrades(all, { limit: 1, side: "buy" }).trades.length, 0);
  assert.throws(() => selectTrades([null]), /none had a valid/);
});

test("trades: summary calculates volume delta, VWAP and time window", () => {
  const s = summariseTrades([
    trade("1", "buy", 100, 1, 1000),
    trade("2", "sell", 120, 3, 3000),
    trade("3", "buy", 110, 1, 2000),
  ]);
  assert.equal(s.count, 3);
  assert.equal(s.buyVolume, 2);
  assert.equal(s.sellVolume, 3);
  assert.equal(s.volumeDelta, -1);
  assert.equal(s.totalNotional, 570);
  assert.equal(s.vwap, 114);
  assert.equal(s.lastPrice, 120);
  assert.equal(s.high, 120);
  assert.equal(s.low, 100);
  assert.equal(s.from, new Date(1000).toISOString());
  assert.equal(s.to, new Date(3000).toISOString());

  const empty = summariseTrades([]);
  assert.equal(empty.count, 0);
  assert.equal(empty.vwap, null);
  assert.equal(empty.lastPrice, null);
});

test("trades: per-exchange failures are reported and invalid limits rejected", async () => {
  const result = await fetchRecentTrades("xyz:TSLA", ["binance", "okx", "binance"]);
  assert.equal(result.requestedExchanges, 2);
  assert.equal(result.succeeded, 0);
  assert.equal(result.errors.length, 2);
  assert.match(result.errors[0]!.error, /Hyperliquid market name/);
  await assert.rejects(fetchRecentTrades("BTC", ["binance"], { limit: 101 }), /limit/);
});
