import { test } from "node:test";
import assert from "node:assert/strict";
import { annualiseAprPct, to8hRate } from "./market-data.js";
import {
  DEFAULT_RISK_LIMITS,
  evaluateRiskGate,
  isTestnetPreviewEnabled,
} from "./risk-gate.js";
import { bookToQuote, summarizeDepth } from "./metrics.js";
import { formatExchangeError, isHyperliquidOnlySymbol, normalizeBase } from "./exchanges.js";

test("funding normalisation: 1h rate scaled to 8h and APR", () => {
  assert.equal(to8hRate(0.0000125, 1), 0.0001);
  assert.equal(annualiseAprPct(0.0000125, 1), 10.95);
  assert.equal(annualiseAprPct(0.0001, 8), 10.95);
  assert.equal(to8hRate(0.0001, 8), 0.0001);
  assert.equal(annualiseAprPct(0.00005, 4), 10.95);
});

test("normalizeBase strips quote suffixes", () => {
  assert.equal(normalizeBase(" btcusdt "), "BTC");
  assert.equal(normalizeBase("ETH-USD"), "ETH");
  assert.equal(normalizeBase("SOL"), "SOL");
});

test("order book quote and depth metrics", () => {
  const book = {
    exchange: "binance" as const,
    market: "BTCUSDT",
    symbol: "BTC",
    bids: [{ price: 99, size: 2 }, { price: 98, size: 5 }],
    asks: [{ price: 101, size: 2 }, { price: 102, size: 5 }],
    latencyMs: 1,
    timestampMs: 0,
  };
  const q = bookToQuote(book);
  assert.equal(q.midPrice, 100);
  assert.equal(q.spreadBps, 200);
  const d = summarizeDepth(book, 150, 100);
  assert.equal(d.buySlippageBps, 100);
});

const market = {
  bestBid: 99.9,
  bestAsk: 100.1,
  bids: [{ price: 99.9, size: 10 }, { price: 99.5, size: 50 }],
  asks: [{ price: 100.1, size: 10 }, { price: 100.5, size: 50 }],
};

test("risk gate passes a small market buy inside limits", () => {
  const d = evaluateRiskGate({ symbol: "BTC", side: "buy", orderType: "market", quantity: 1 }, market);
  assert.equal(d.decision, "PASS");
  assert.ok(d.checks.every((c) => c.passed));
});

test("risk gate rejects symbols outside the allowlist", () => {
  const d = evaluateRiskGate({ symbol: "DOGE", side: "buy", orderType: "market", quantity: 1 }, market);
  assert.equal(d.decision, "REJECT");
  assert.equal(d.checks.find((c) => c.rule === "symbol_allowlist")?.passed, false);
});

test("risk gate rejects notional above the cap", () => {
  const d = evaluateRiskGate({ symbol: "BTC", side: "buy", orderType: "market", quantity: 20 }, market);
  assert.equal(d.decision, "REJECT");
  assert.equal(d.checks.find((c) => c.rule === "max_order_notional")?.passed, false);
});

test("risk gate rejects market orders the visible book cannot fill", () => {
  const d = evaluateRiskGate(
    { symbol: "ETH", side: "sell", orderType: "market", quantity: 100 },
    market,
    { ...DEFAULT_RISK_LIMITS, maxOrderNotionalUsd: 1_000_000 },
  );
  assert.equal(d.decision, "REJECT");
  assert.equal(d.estimatedSlippageBps, null);
});

test("risk gate requires a limit price and bounds its deviation", () => {
  const missing = evaluateRiskGate({ symbol: "BTC", side: "buy", orderType: "limit", quantity: 1 }, market);
  assert.equal(missing.checks.find((c) => c.rule === "limit_price_present")?.passed, false);
  const far = evaluateRiskGate({ symbol: "BTC", side: "buy", orderType: "limit", quantity: 1, limitPrice: 120 }, market);
  assert.equal(far.checks.find((c) => c.rule === "limit_price_deviation")?.passed, false);
  const near = evaluateRiskGate({ symbol: "BTC", side: "buy", orderType: "limit", quantity: 1, limitPrice: 100 }, market);
  assert.equal(near.decision, "PASS");
});

test("risk gate is deterministic", () => {
  const a = evaluateRiskGate({ symbol: "SOL", side: "sell", orderType: "market", quantity: 2 }, market);
  const b = evaluateRiskGate({ symbol: "SOL", side: "sell", orderType: "market", quantity: 2 }, market);
  assert.deepEqual(a, b);
});

test("testnet preview is opt-in via env", () => {
  assert.equal(isTestnetPreviewEnabled({}), false);
  assert.equal(isTestnetPreviewEnabled({ MCP_ENABLE_TESTNET_PREVIEW: "false" }), false);
  assert.equal(isTestnetPreviewEnabled({ MCP_ENABLE_TESTNET_PREVIEW: "TRUE" }), true);
});

test("Hyperliquid-only symbol detection", () => {
  assert.equal(isHyperliquidOnlySymbol("xyz:TSLA"), true);
  assert.equal(isHyperliquidOnlySymbol(" @107 "), true);
  assert.equal(isHyperliquidOnlySymbol("HYPE/USDC"), false);
  assert.equal(isHyperliquidOnlySymbol("BTC"), false);
});

test("exchange errors drop the SDK refreshAssetMetadata hint", () => {
  assert.equal(
    formatExchangeError(new Error('Unknown Hyperliquid asset "NOPE". Call refreshAssetMetadata() after a new listing.')),
    'Unknown Hyperliquid asset "NOPE".',
  );
  assert.equal(formatExchangeError({ code: -1121, msg: "Invalid symbol." }), "Invalid symbol. (code -1121)");
  assert.equal(formatExchangeError({ retCode: 10001, retMsg: "Not supported symbols" }), "Not supported symbols (code 10001)");
});

test("risk gate rejects a crossed order book", () => {
  const crossed = { bestBid: 100.2, bestAsk: 100.1, bids: [{ price: 100.2, size: 10 }], asks: [{ price: 100.1, size: 10 }] };
  const d = evaluateRiskGate({ symbol: "BTC", side: "buy", orderType: "market", quantity: 1 }, crossed);
  assert.equal(d.decision, "REJECT");
  assert.equal(d.checks.find((c) => c.rule === "book_not_crossed")?.passed, false);
  const ok = evaluateRiskGate({ symbol: "BTC", side: "buy", orderType: "market", quantity: 1 }, market);
  assert.equal(ok.checks.find((c) => c.rule === "book_not_crossed")?.passed, true);
});

test("risk gate allowlist matches mixed-case Hyperliquid coins", () => {
  const d = evaluateRiskGate(
    { symbol: "kPEPE", side: "buy", orderType: "limit", quantity: 1000, limitPrice: 100 },
    market,
    { ...DEFAULT_RISK_LIMITS, allowedSymbols: ["KPEPE"] },
  );
  assert.equal(d.checks.find((c) => c.rule === "symbol_allowlist")?.passed, true);
});
