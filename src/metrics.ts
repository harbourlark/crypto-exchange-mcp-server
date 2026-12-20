import type {
  BookLevel,
  DepthSummary,
  ExchangeQuote,
  NormalizedOrderBook,
} from "./types.js";

function round(value: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function estimateSlippageBps(
  levels: readonly BookLevel[],
  midPrice: number,
  notionalUsd: number,
  side: "buy" | "sell",
): number | null {
  let remainingUsd = notionalUsd;
  let totalBase = 0;
  let spentUsd = 0;

  for (const level of levels) {
    const levelUsd = level.price * level.size;
    if (levelUsd >= remainingUsd) {
      totalBase += remainingUsd / level.price;
      spentUsd += remainingUsd;
      remainingUsd = 0;
      break;
    }
    totalBase += level.size;
    spentUsd += levelUsd;
    remainingUsd -= levelUsd;
  }

  if (remainingUsd > 0 || totalBase === 0 || midPrice <= 0) {
    return null;
  }

  const avgPrice = spentUsd / totalBase;
  const diff = side === "buy" ? avgPrice - midPrice : midPrice - avgPrice;
  return round((diff / midPrice) * 10_000, 2);
}

export function bookToQuote(book: NormalizedOrderBook): ExchangeQuote {
  const bestBid = book.bids[0]?.price ?? 0;
  const bestAsk = book.asks[0]?.price ?? 0;
  const midPrice = bestBid > 0 && bestAsk > 0 ? (bestBid + bestAsk) / 2 : 0;
  const spreadBps =
    midPrice > 0 ? round(((bestAsk - bestBid) / midPrice) * 10_000, 2) : 0;

  return {
    exchange: book.exchange,
    market: book.market,
    bestBid,
    bestAsk,
    midPrice: round(midPrice, 6),
    spreadBps,
    latencyMs: book.latencyMs,
  };
}

export function summarizeDepth(
  book: NormalizedOrderBook,
  bandBps = 10,
  notionalUsd = 25_000,
): DepthSummary {
  const quote = bookToQuote(book);
  const bandRatio = bandBps / 10_000;
  const minBid = quote.midPrice * (1 - bandRatio);
  const maxAsk = quote.midPrice * (1 + bandRatio);

  let bidDepthUsd = 0;
  for (const l of book.bids) {
    if (l.price >= minBid) bidDepthUsd += l.price * l.size;
  }

  let askDepthUsd = 0;
  for (const l of book.asks) {
    if (l.price <= maxAsk) askDepthUsd += l.price * l.size;
  }

  return {
    exchange: book.exchange,
    market: book.market,
    bestBid: quote.bestBid,
    bestAsk: quote.bestAsk,
    midPrice: quote.midPrice,
    spreadBps: quote.spreadBps,
    bidDepthWithinBpsUsd: Math.round(bidDepthUsd),
    askDepthWithinBpsUsd: Math.round(askDepthUsd),
    buySlippageBps: estimateSlippageBps(book.asks, quote.midPrice, notionalUsd, "buy"),
    sellSlippageBps: estimateSlippageBps(book.bids, quote.midPrice, notionalUsd, "sell"),
    levelsLoaded: { bids: book.bids.length, asks: book.asks.length },
    latencyMs: book.latencyMs,
  };
}
