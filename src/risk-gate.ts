/**
 * Deterministic risk gate and opt-in testnet order preview.
 *
 * The gate itself never talks to an exchange. The preview tool is disabled
 * unless the operator sets MCP_ENABLE_TESTNET_PREVIEW=true, and even then it
 * only reads public order book data. It never submits an order, on testnet or
 * mainnet.
 */
import { fetchExchangeOrderBook } from "./exchanges.js";
import type { ExchangeId } from "./types.js";

export const TESTNET_PREVIEW_ENV = "MCP_ENABLE_TESTNET_PREVIEW";

export interface RiskLimits {
  maxOrderNotionalUsd: number;
  maxSlippageBps: number;
  allowedSymbols: string[];
  maxLimitDeviationBps: number;
}

export const DEFAULT_RISK_LIMITS: RiskLimits = {
  maxOrderNotionalUsd: 1_000,
  maxSlippageBps: 25,
  allowedSymbols: ["BTC", "ETH", "SOL"],
  maxLimitDeviationBps: 500,
};

export interface OrderIntent {
  symbol: string;
  side: "buy" | "sell";
  orderType: "market" | "limit";
  quantity: number;
  limitPrice?: number;
}

export interface MarketContext {
  bestBid: number;
  bestAsk: number;
  bids: { price: number; size: number }[];
  asks: { price: number; size: number }[];
}

export interface RiskCheck {
  rule: string;
  passed: boolean;
  detail: string;
}

export interface RiskDecision {
  decision: "PASS" | "REJECT";
  referencePrice: number;
  estimatedNotionalUsd: number;
  estimatedSlippageBps: number | null;
  checks: RiskCheck[];
}

function round(v: number, dp: number): number {
  const f = 10 ** dp;
  return Math.round(v * f) / f;
}

function walkSlippageBps(
  levels: { price: number; size: number }[],
  mid: number,
  quantity: number,
  side: "buy" | "sell",
): number | null {
  let remaining = quantity;
  let cost = 0;
  for (const l of levels) {
    const take = Math.min(remaining, l.size);
    cost += take * l.price;
    remaining -= take;
    if (remaining <= 1e-12) break;
  }
  if (remaining > 1e-12 || quantity <= 0 || mid <= 0) return null;
  const avg = cost / quantity;
  const diff = side === "buy" ? avg - mid : mid - avg;
  return round((diff / mid) * 10_000, 2);
}

export function evaluateRiskGate(
  intent: OrderIntent,
  market: MarketContext,
  limits: RiskLimits = DEFAULT_RISK_LIMITS,
): RiskDecision {
  const checks: RiskCheck[] = [];
  const symbol = intent.symbol.trim().toUpperCase();
  const mid =
    market.bestBid > 0 && market.bestAsk > 0 ? (market.bestBid + market.bestAsk) / 2 : 0;

  checks.push({
    rule: "symbol_allowlist",
    passed: limits.allowedSymbols.map((s) => s.toUpperCase()).includes(symbol),
    detail: symbol + " must be one of " + limits.allowedSymbols.join(", "),
  });

  checks.push({
    rule: "book_not_crossed",
    passed: !(market.bestBid > 0 && market.bestAsk > 0 && market.bestBid >= market.bestAsk),
    detail:
      market.bestBid > 0 && market.bestAsk > 0 && market.bestBid >= market.bestAsk
        ? "best bid " + market.bestBid + " is not below best ask " + market.bestAsk + "; the book looks crossed or stale"
        : "best bid must be below best ask",
  });

  checks.push({
    rule: "positive_quantity",
    passed: Number.isFinite(intent.quantity) && intent.quantity > 0,
    detail: "quantity must be a positive number",
  });

  checks.push({
    rule: "market_available",
    passed: mid > 0,
    detail: "best bid and best ask must both be positive",
  });

  let referencePrice = intent.side === "buy" ? market.bestAsk : market.bestBid;
  if (intent.orderType === "limit") {
    const lp = intent.limitPrice;
    const validLimit = typeof lp === "number" && Number.isFinite(lp) && lp > 0;
    checks.push({
      rule: "limit_price_present",
      passed: validLimit,
      detail: "limit orders need a positive limitPrice",
    });
    if (validLimit && mid > 0 && lp !== undefined) {
      const deviation = Math.abs((lp - mid) / mid) * 10_000;
      checks.push({
        rule: "limit_price_deviation",
        passed: deviation <= limits.maxLimitDeviationBps,
        detail:
          "limit price is " + round(deviation, 2) + " bps from mid; max " + limits.maxLimitDeviationBps + " bps",
      });
      referencePrice = lp;
    }
  }

  const notional = Number.isFinite(intent.quantity) ? intent.quantity * referencePrice : NaN;
  checks.push({
    rule: "max_order_notional",
    passed: Number.isFinite(notional) && notional > 0 && notional <= limits.maxOrderNotionalUsd,
    detail:
      "estimated notional " + (Number.isFinite(notional) ? round(notional, 2) : "n/a") +
      " USD; max " + limits.maxOrderNotionalUsd + " USD",
  });

  let slippage: number | null = null;
  if (intent.orderType === "market") {
    slippage = walkSlippageBps(
      intent.side === "buy" ? market.asks : market.bids,
      mid,
      intent.quantity,
      intent.side,
    );
    checks.push({
      rule: "max_market_slippage",
      passed: slippage !== null && slippage <= limits.maxSlippageBps,
      detail:
        slippage === null
          ? "visible book depth cannot fill the quantity"
          : "estimated slippage " + slippage + " bps; max " + limits.maxSlippageBps + " bps",
    });
  }

  return {
    decision: checks.every((c) => c.passed) ? "PASS" : "REJECT",
    referencePrice: round(referencePrice, 8),
    estimatedNotionalUsd: Number.isFinite(notional) ? round(notional, 2) : 0,
    estimatedSlippageBps: slippage,
    checks,
  };
}

export function isTestnetPreviewEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env[TESTNET_PREVIEW_ENV] ?? "").trim().toLowerCase() === "true";
}

export const TESTNET_NOTES: Partial<Record<ExchangeId, string>> = {
  binance: "Binance Spot testnet: https://testnet.binance.vision (futures testnet: https://testnet.binancefuture.com)",
  bybit: "Bybit testnet: https://testnet.bybit.com",
  okx: "OKX demo trading uses simulated funds with the x-simulated-trading header",
  bitget: "Bitget demo trading uses simulated funds",
  hyperliquid: "Hyperliquid testnet: https://app.hyperliquid-testnet.xyz",
  kraken: "Kraken Futures demo: https://demo-futures.kraken.com",
  kucoin: "Use a KuCoin sandbox or sub-account with small balances where available",
  gate: "Use a Gate.io testnet or sub-account with small balances where available",
  htx: "Use an HTX sub-account with small balances where available",
  coinbase: "Use small balances and API keys without transfer permissions",
};

export async function previewTestnetOrder(
  exchange: ExchangeId,
  intent: OrderIntent,
  limits: RiskLimits,
) {
  const book = await fetchExchangeOrderBook(exchange, intent.symbol, 100);
  // Use the market the book actually came from (e.g. kPEPE, PURR/USDC, xyz:TSLA on
  // Hyperliquid) so the allowlist check names the market being priced.
  const pricedIntent: OrderIntent = { ...intent, symbol: book.symbol };
  const decision = evaluateRiskGate(
    pricedIntent,
    {
      bestBid: book.bids[0]?.price ?? 0,
      bestAsk: book.asks[0]?.price ?? 0,
      bids: book.bids,
      asks: book.asks,
    },
    limits,
  );
  return {
    mode: "dry_run_preview",
    orderSubmitted: false,
    executionTarget: "none (preview only; a real testnet order must be placed by your own code with testnet keys)",
    priceSource: "public mainnet order book via the Siebly SDK (indicative)",
    exchange,
    market: book.market,
    intent: pricedIntent,
    limits,
    ...decision,
    testnetNote: TESTNET_NOTES[exchange] ?? null,
  };
}
