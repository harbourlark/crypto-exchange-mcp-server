import { fetchExchangeOrderBook, formatExchangeError } from "./exchanges.js";
import { findHyperliquidSpot } from "./cross-exchange-history.js";
import { hyperliquidClient, isHyperliquidOnlySymbol } from "./hyperliquid-symbols.js";
import { ALL_EXCHANGES, type BookLevel, type ExchangeId, type NormalizedOrderBook } from "./types.js";

export interface SplitOrderInput {
  symbol: string;
  side: "buy" | "sell";
  quantity?: number;
  notional?: number;
  exchanges?: ExchangeId[];
  hyperliquidMarket?: "perp" | "spot";
  limitPrice?: number;
  maxExchangeSharePercent?: number;
  maxExchanges?: number;
  maxDeviationBps?: number;
}

interface Level extends BookLevel {
  book: number;
}

interface Allocation {
  exchange: ExchangeId;
  market: string;
  quantity: number;
  notional: number;
  levelsUsed: number;
  limitPrice: number | null;
  averagePrice: number | null;
  sharePercent: number;
}

interface Fill {
  quantity: number;
  notional: number;
  averagePrice: number | null;
  filled: number;
  unfilled: number;
  status: "filled" | "partial" | "unfilled";
  allocations: Allocation[];
}

function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

const validLevel = (l: BookLevel): boolean =>
  Number.isFinite(l.price) && Number.isFinite(l.size) && l.price > 0 && l.size > 0;

function validate(input: SplitOrderInput): number {
  if (!input.symbol || !input.symbol.trim()) throw new Error("symbol is required");
  if (input.side !== "buy" && input.side !== "sell") throw new Error("side must be buy or sell");
  if ((input.quantity === undefined) === (input.notional === undefined)) {
    throw new Error("Specify exactly one of quantity (base asset) or notional (quote currency)");
  }
  for (const key of ["quantity", "notional", "limitPrice"] as const) {
    const v = input[key];
    if (v !== undefined && (!Number.isFinite(v) || v <= 0)) throw new Error(key + " must be a positive finite number");
  }
  const share = input.maxExchangeSharePercent ?? 100;
  if (!Number.isFinite(share) || share <= 0 || share > 100) throw new Error("maxExchangeSharePercent must be greater than 0 and at most 100");
  const max = input.maxExchanges ?? 10;
  if (!Number.isInteger(max) || max < 1 || max > 10) throw new Error("maxExchanges must be an integer from 1 to 10");
  const dev = input.maxDeviationBps ?? 200;
  if (!Number.isFinite(dev) || dev < 0) throw new Error("maxDeviationBps must be zero or a positive number");
  return (input.quantity ?? input.notional)!;
}

export function planSplitOrder(input: SplitOrderInput, source: readonly NormalizedOrderBook[]) {
  const requested = validate(input);
  const byQuantity = input.quantity !== undefined;
  const buy = input.side === "buy";
  const eps = requested * 1e-10;
  const excluded: { exchange: ExchangeId; reason: string }[] = [];
  const seen = new Set<ExchangeId>();
  const candidates: { book: NormalizedOrderBook; bid: number; ask: number; mid: number }[] = [];

  for (const book of source) {
    if (seen.has(book.exchange)) continue;
    seen.add(book.exchange);
    const bids = book.bids.filter(validLevel).sort((a, b) => b.price - a.price);
    const asks = book.asks.filter(validLevel).sort((a, b) => a.price - b.price);
    if (!bids.length || !asks.length) {
      excluded.push({ exchange: book.exchange, reason: "Order book is missing bids or asks" });
      continue;
    }
    const bid = bids[0]!.price;
    const ask = asks[0]!.price;
    if (bid > ask) {
      excluded.push({ exchange: book.exchange, reason: "Order book is crossed" });
      continue;
    }
    candidates.push({ book: { ...book, bids, asks }, bid, ask, mid: (bid + ask) / 2 });
  }

  const initialMedian = median(candidates.map((c) => c.mid));
  const maxDev = input.maxDeviationBps ?? 200;
  const included = candidates.filter((c) => {
    if (initialMedian === null) return false;
    const deviation = Math.abs(c.mid - initialMedian) / initialMedian * 10_000;
    if (deviation <= maxDev + 1e-9) return true;
    excluded.push({
      exchange: c.book.exchange,
      reason: "Mid price is " + deviation.toFixed(2) + " bps from the median, above maxDeviationBps " + maxDev,
    });
    return false;
  });
  if (included.length > 10) throw new Error("At most 10 order books are supported");
  const referencePrice = median(included.map((c) => c.mid));

  const levels: Level[] = [];
  included.forEach((c, book) => {
    for (const l of buy ? c.book.asks : c.book.bids) {
      if (input.limitPrice !== undefined && (buy ? l.price > input.limitPrice : l.price < input.limitPrice)) break;
      levels.push({ price: l.price, size: l.size, book });
    }
  });
  levels.sort((a, b) => (buy ? a.price - b.price : b.price - a.price) || a.book - b.book);

  function fill(mask: number, cap: number): Fill {
    const alloc = new Map<number, Allocation & { filled: number }>();
    let remaining = requested;
    let quantity = 0;
    let notional = 0;
    for (const l of levels) {
      if (remaining <= eps) break;
      if ((mask & (1 << l.book)) === 0) continue;
      let a = alloc.get(l.book);
      const available = cap - (a?.filled ?? 0);
      if (available <= eps) continue;
      const unit = Math.min(remaining, available);
      const take = Math.min(l.size, byQuantity ? unit : unit / l.price);
      const value = take * l.price;
      const used = byQuantity ? take : value;
      if (!a) {
        const b = included[l.book]!.book;
        a = { exchange: b.exchange, market: b.market, quantity: 0, notional: 0, levelsUsed: 0, limitPrice: null, averagePrice: null, sharePercent: 0, filled: 0 };
        alloc.set(l.book, a);
      }
      a.quantity += take;
      a.notional += value;
      a.filled += used;
      a.levelsUsed += 1;
      a.limitPrice = l.price;
      quantity += take;
      notional += value;
      remaining -= used;
    }
    const unfilled = remaining <= eps ? 0 : remaining;
    const filled = requested - unfilled;
    const allocations = [...alloc.values()].map(({ filled: f, ...a }) => ({
      ...a,
      averagePrice: a.quantity > 0 ? a.notional / a.quantity : null,
      sharePercent: Number((f / requested * 100).toFixed(4)),
    })).sort((a, b) => b.sharePercent - a.sharePercent);
    return {
      quantity,
      notional,
      averagePrice: quantity > 0 ? notional / quantity : null,
      filled,
      unfilled,
      status: unfilled === 0 ? "filled" : filled > 0 ? "partial" : "unfilled",
      allocations,
    };
  }

  function better(a: Fill, b: Fill | null): boolean {
    if (!b) return true;
    if (Math.abs(a.filled - b.filled) > eps) return a.filled > b.filled;
    // Fixed base quantity: compare quote value. Fixed quote notional: compare base quantity.
    const av = byQuantity ? a.notional : a.quantity;
    const bv = byQuantity ? b.notional : b.quantity;
    const preferLower = byQuantity ? buy : !buy;
    const tolerance = Math.max(Math.abs(av), Math.abs(bv), 1e-15) * 1e-12;
    if (Math.abs(av - bv) <= tolerance) return false;
    return preferLower ? av < bv : av > bv;
  }

  const count = included.length;
  const fullMask = (1 << count) - 1;
  const cap = requested * (input.maxExchangeSharePercent ?? 100) / 100;
  const maxExchanges = input.maxExchanges ?? 10;
  let combined = fill(fullMask, cap);
  if (combined.allocations.length > maxExchanges) {
    let best: Fill = fill(0, cap);
    for (let size = 1; size <= maxExchanges; size++) {
      for (let mask = 1; mask <= fullMask; mask++) {
        let bits = 0;
        for (let m = mask; m; m &= m - 1) bits++;
        if (bits !== size) continue;
        const candidate = fill(mask, cap);
        if (better(candidate, best)) best = candidate;
      }
    }
    combined = best;
  }

  const singleExchanges = included.map((c, i) => {
    const f = fill(1 << i, requested);
    return {
      exchange: c.book.exchange,
      market: c.book.market,
      status: f.status,
      quantity: f.quantity,
      notional: f.notional,
      averagePrice: f.averagePrice,
      unfilled: f.unfilled,
    };
  });
  let bestSingle: Fill | null = null;
  for (let i = 0; i < count; i++) {
    const f = fill(1 << i, requested);
    if (better(f, bestSingle)) bestSingle = f;
  }
  const slippage = (price: number | null): number | null => {
    if (price === null || referencePrice === null) return null;
    return Number(((buy ? price - referencePrice : referencePrice - price) / referencePrice * 10_000).toFixed(3));
  };
  const comparable = combined.status === "filled" && bestSingle?.status === "filled" &&
    combined.averagePrice !== null && bestSingle.averagePrice !== null;
  const improvement = comparable
    ? (buy
      ? bestSingle!.averagePrice! - combined.averagePrice!
      : combined.averagePrice! - bestSingle!.averagePrice!) / bestSingle!.averagePrice! * 10_000
    : null;
  const timestamps = included.map((c) => c.book.timestampMs);

  return {
    symbol: input.symbol.trim(),
    side: input.side,
    dryRun: true,
    requested: {
      amount: requested,
      unit: byQuantity ? "base" : "quote",
      limitPrice: input.limitPrice ?? null,
      maxExchangeSharePercent: input.maxExchangeSharePercent ?? 100,
      maxExchanges,
    },
    referencePrice,
    combined: { ...combined, slippageBps: slippage(combined.averagePrice) },
    singleExchanges,
    bestSingleExchange: bestSingle?.allocations[0]?.exchange ?? null,
    improvementOverBestSingleBps: improvement === null ? null : Number(improvement.toFixed(3)),
    books: included.map((c) => ({
      exchange: c.book.exchange,
      market: c.book.market,
      bestBid: c.bid,
      bestAsk: c.ask,
      midPrice: c.mid,
      receivedAt: new Date(c.book.timestampMs).toISOString(),
    })),
    snapshotSpreadMs: timestamps.length ? Math.max(...timestamps) - Math.min(...timestamps) : null,
    excluded,
    notes: "Estimate from visible order book snapshots. No orders were submitted. USD, USDT and USDC prices are compared 1:1. Quantities are not rounded to exchange lot sizes.",
  };
}

export async function estimateSplitOrder(
  input: SplitOrderInput,
  loader: typeof fetchExchangeOrderBook = fetchExchangeOrderBook,
  timeoutMs = 10_000,
) {
  validate(input);
  const symbol = input.symbol.trim();
  const selected = [...new Set(input.exchanges ?? (isHyperliquidOnlySymbol(symbol) ? ["hyperliquid" as const] : ALL_EXCHANGES))];
  if (!selected.length) throw new Error("Select at least one exchange");
  for (const ex of selected) {
    if (!ALL_EXCHANGES.includes(ex)) throw new Error("Unknown exchange: " + ex);
  }

  const load = async (exchange: ExchangeId): Promise<NormalizedOrderBook> => {
    let query = symbol;
    if (exchange === "hyperliquid") {
      if (input.hyperliquidMarket === "spot" && !symbol.startsWith("@")) {
        if (!symbol.includes("/")) {
          query = findHyperliquidSpot(await hyperliquidClient().getSpotMetadata(), symbol).coin;
        } else if (!symbol.toUpperCase().endsWith("/USDC")) {
          throw new Error("Hyperliquid spot comparisons require a USDC pair");
        }
      }
    } else if (symbol.startsWith("@")) {
      throw new Error("Indexed Hyperliquid spot symbols can only be queried on Hyperliquid");
    } else if (symbol.includes("/")) {
      const [baseAsset, quote] = symbol.split("/");
      if (!baseAsset || !quote || !["USD", "USDT", "USDC"].includes(quote.toUpperCase()) || symbol.split("/").length !== 2) {
        throw new Error("Only USD, USDT and USDC quote pairs can be compared");
      }
      query = baseAsset;
    }
    return loader(exchange, query, 100);
  };

  const settled = await Promise.allSettled(selected.map((exchange) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(exchange + " order book timed out after " + timeoutMs + " ms")), timeoutMs);
    });
    return Promise.race([load(exchange), timeout]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }));
  const books: NormalizedOrderBook[] = [];
  const errors: { exchange: ExchangeId; error: string }[] = [];
  settled.forEach((r, i) => {
    if (r.status === "fulfilled") books.push(r.value);
    else errors.push({ exchange: selected[i]!, error: formatExchangeError(r.reason) });
  });
  const plan = planSplitOrder(input, books);
  return { ...plan, exchangesRequested: selected, succeeded: books.length, errors };
}
