#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  EXCHANGE_DESCRIPTORS,
  fetchExchangeOrderBook,
  fetchHyperliquidPerps,
  formatExchangeError,
  normalizeBase,
} from "./exchanges.js";
import { bookToQuote, summarizeDepth } from "./metrics.js";
import {
  KLINE_INTERVALS,
  fetchFundingRates,
  fetchKlines,
  fetchOpenInterest,
  type FundingRateRow,
  type KlineResult,
  type OpenInterestRow,
} from "./market-data.js";
import {
  DEFAULT_RISK_LIMITS,
  isTestnetPreviewEnabled,
  previewTestnetOrder,
} from "./risk-gate.js";
import { ALL_EXCHANGES, type ExchangeId } from "./types.js";
import { fetchRecentTrades } from "./trades.js";
import { INDICATORS, fetchTechnicalIndicators } from "./indicators.js";
import { SCREENER_SORTS, screenMarkets } from "./market-screener.js";
import { findTradingPairs } from "./trading-pairs.js";
import { compareAssetPerformance } from "./performance.js";
import { getVolumeProfile } from "./volume-profile.js";
import { getExchangeStatus } from "./exchange-status.js";
import { exportMarketSpreadsheet } from "./spreadsheet.js";
import { CANDLESTICK_PATTERNS, getCandlestickPatterns } from "./candlestick-patterns.js";
import { getCorrelations } from "./correlation.js";
import { estimateSplitOrder } from "./split-order.js";
import { getIchimoku } from "./ichimoku.js";
import { getAdx } from "./adx.js";
import { EVENT_TYPES, getMarketStructure } from "./market-structure.js";
import { getCrossExchangeVwap, VWAP_MODES } from "./vwap.js";
import { getCrossExchangeRsiDivergence, RSI_DIVERGENCE_TYPES } from "./rsi-divergence.js";
import { getCrossExchangeGoldenCross } from "./golden-cross.js";
import { getCrossExchangeMacd } from "./macd.js";
import { getCrossExchangeSupportResistance } from "./support-resistance.js";
import { getCrossExchangeOrderBlocks } from "./order-blocks.js";
import { getCrossExchangeFairValueGaps } from "./fair-value-gaps.js";
import { getCrossExchangeHeadAndShoulders } from "./head-and-shoulders.js";
import { getCrossExchangeTrendLines } from "./trend-lines.js";
import { collectLiquidity, renderCollectedCharts } from "./liquidity-heatmap.js";
import { exchanges, getLiquidationHeatmap } from "./liquidation-heatmap.js";
import { compareCrossExchangeHistory } from "./cross-exchange-history.js";
import { OPTION_EXCHANGES, compareOptions, fetchOptionsChain, fetchOptionsExpiries } from "./options.js";

const exchangeEnum = z.enum(ALL_EXCHANGES);

/**
 * Symbol echoed in responses. Hyperliquid spot pairs (PURR/USDC, HYPE/USDC) and
 * HIP-3 names (xyz:TSLA) keep their own form; everything else is reduced to the
 * upper-case base asset as before.
 */
function displaySymbol(symbol: string): string {
  const s = symbol.trim();
  if (s.includes(":") || s.includes("/") || /^@\d+$/.test(s)) return s;
  return normalizeBase(s);
}

/** Case-insensitive match that also treats BTCUSDT and BTC as the same request. */
function sameSymbol(rowSymbol: string, requested: string): boolean {
  const a = rowSymbol.toUpperCase();
  const b = requested.toUpperCase();
  return a === b || a === normalizeBase(requested) || normalizeBase(rowSymbol) === b;
}

function symbolOrder(wanted: readonly string[], rowSymbol: string): number {
  const i = wanted.findIndex((w) => sameSymbol(rowSymbol, w));
  return i < 0 ? wanted.length : i;
}

function jsonResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  };
}

function errorResult(message: string) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: message }],
  };
}

const READ_ONLY_NETWORK_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

const READ_ONLY_LOCAL_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const server = new McpServer({
  name: "crypto-exchange-mcp-server",
  version: "0.2.1",
});

server.tool(
  "list_exchanges",
  "List all 10 supported crypto exchanges (Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken, HTX) and their available read-only tools.",
  {},
  READ_ONLY_LOCAL_ANNOTATIONS,
  async () => {
    return jsonResult({
      count: EXCHANGE_DESCRIPTORS.length,
      exchanges: EXCHANGE_DESCRIPTORS,
    });
  },
);

server.tool(
  "get_cross_exchange_quotes",
  "Fetch live best bid, best ask, mid price, and spread (bps) for a base asset across all 10 exchanges (or a chosen subset) in parallel.",
  {
    symbol: z
      .string()
      .min(1)
      .describe("Base asset symbol, e.g. BTC, ETH, SOL"),
    exchanges: z
      .array(exchangeEnum)
      .optional()
      .describe("Optional subset of exchanges; defaults to all 10"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async ({ symbol, exchanges }) => {
    const base = displaySymbol(symbol);
    const targets: readonly ExchangeId[] =
      exchanges && exchanges.length > 0 ? exchanges : ALL_EXCHANGES;

    const settled = await Promise.allSettled(
      targets.map((ex) => fetchExchangeOrderBook(ex, symbol, 20)),
    );

    const quotes = [];
    const errors: { exchange: ExchangeId; error: string }[] = [];

    for (let i = 0; i < settled.length; i++) {
      const outcome = settled[i];
      const ex = targets[i];
      if (outcome.status === "fulfilled") {
        quotes.push(bookToQuote(outcome.value));
      } else {
        errors.push({ exchange: ex, error: formatExchangeError(outcome.reason) });
      }
    }

    quotes.sort((a, b) => a.midPrice - b.midPrice);
    const lowestMid = quotes[0]?.midPrice ?? null;
    const highestMid = quotes[quotes.length - 1]?.midPrice ?? null;
    const crossExchangeSpreadBps =
      lowestMid && highestMid && lowestMid > 0
        ? Math.round(((highestMid - lowestMid) / lowestMid) * 10_000 * 100) / 100
        : null;

    return jsonResult({
      symbol: base,
      requestedExchanges: targets.length,
      succeeded: quotes.length,
      crossExchangeSpreadBps,
      quotes,
      errors,
    });
  },
);

server.tool(
  "compare_orderbook_depth",
  "Measure live L2 order book liquidity within a bps band and estimated USD notional execution slippage across Hyperliquid and 9 major exchanges.",
  {
    symbol: z
      .string()
      .min(1)
      .describe("Base asset symbol, e.g. BTC, ETH, SOL"),
    notionalUsd: z
      .number()
      .positive()
      .max(10_000_000)
      .optional()
      .describe("Target order size in USD for slippage estimation (default 25000)"),
    bandBps: z
      .number()
      .positive()
      .max(500)
      .optional()
      .describe("Basis-point distance from mid price for depth aggregation (default 10)"),
    exchanges: z
      .array(exchangeEnum)
      .optional()
      .describe("Optional subset of exchanges; defaults to all 10"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async ({ symbol, notionalUsd = 25_000, bandBps = 10, exchanges }) => {
    const base = displaySymbol(symbol);
    const targets: readonly ExchangeId[] =
      exchanges && exchanges.length > 0 ? exchanges : ALL_EXCHANGES;

    const settled = await Promise.allSettled(
      targets.map((ex) => fetchExchangeOrderBook(ex, symbol, 100)),
    );

    const summaries = [];
    const errors: { exchange: ExchangeId; error: string }[] = [];

    for (let i = 0; i < settled.length; i++) {
      const outcome = settled[i];
      const ex = targets[i];
      if (outcome.status === "fulfilled") {
        summaries.push(summarizeDepth(outcome.value, bandBps, notionalUsd));
      } else {
        errors.push({ exchange: ex, error: formatExchangeError(outcome.reason) });
      }
    }

    summaries.sort(
      (a, b) =>
        b.bidDepthWithinBpsUsd +
        b.askDepthWithinBpsUsd -
        (a.bidDepthWithinBpsUsd + a.askDepthWithinBpsUsd),
    );

    return jsonResult({
      symbol: base,
      bandBps,
      notionalUsd,
      succeeded: summaries.length,
      summaries,
      errors,
    });
  },
);

server.tool(
  "get_hyperliquid_perps",
  "Fetch live Hyperliquid perpetual market snapshots including mid price, mark price, oracle price, 1h and annualised funding rates, open interest, and 24h notional volume.",
  {
    coins: z
      .array(z.string().min(1))
      .optional()
      .describe("Optional coin list, e.g. ['BTC', 'ETH', 'SOL', 'HYPE']"),
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .describe("Max markets to return when coins is omitted (default 15, sorted by 24h volume)"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async ({ coins, limit = 15 }) => {
    try {
      const result = await fetchHyperliquidPerps(coins, limit);
      return jsonResult({
        exchange: "hyperliquid",
        count: result.markets.length,
        markets: result.markets,
        ...(result.spotCoins.length > 0
          ? {
              spotCoins: result.spotCoins,
              spotNote: "Spot pairs have no perpetual snapshot. Use get_orderbook or get_klines with exchanges: [hyperliquid] for spot prices and candles.",
            }
          : {}),
        ...(result.unknownCoins.length > 0 ? { unknownCoins: result.unknownCoins } : {}),
      });
    } catch (err) {
      return errorResult(
        `Hyperliquid request failed: ${formatExchangeError(err)}`,
      );
    }
  },
);

const marketEnum = z.enum(["spot", "perp"]);
const intervalEnum = z.enum(KLINE_INTERVALS);

function collectSettled<T>(
  targets: readonly ExchangeId[],
  settled: PromiseSettledResult<T[] | T>[],
): { rows: T[]; errors: { exchange: ExchangeId; error: string }[] } {
  const rows: T[] = [];
  const errors: { exchange: ExchangeId; error: string }[] = [];
  settled.forEach((outcome, i) => {
    const ex = targets[i]!;
    if (outcome.status === "fulfilled") {
      const v = outcome.value;
      if (Array.isArray(v)) rows.push(...(v as T[]));
      else rows.push(v as T);
    } else {
      errors.push({
        exchange: ex,
        error: formatExchangeError(outcome.reason),
      });
    }
  });
  return { rows, errors };
}

const symbolList = z
  .array(z.string().min(1))
  .min(1)
  .max(20)
  .optional()
  .describe("Base asset symbols, e.g. ['BTC', 'ETH', 'SOL'] (default ['BTC', 'ETH', 'SOL'])");

server.tool(
  "get_orderbook",
  "Fetch the live L2 order book (bids and asks) for a base asset on one or more of the 10 exchanges, keyless.",
  {
    symbol: z.string().min(1).describe("Base asset symbol, e.g. BTC, ETH, SOL"),
    depth: z.number().int().min(1).max(100).optional().describe("Levels per side to return (default 10, max 100)"),
    exchanges: z.array(exchangeEnum).optional().describe("Optional subset of exchanges; defaults to all 10"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async ({ symbol, depth = 10, exchanges }) => {
    const base = displaySymbol(symbol);
    const targets: readonly ExchangeId[] = exchanges && exchanges.length > 0 ? exchanges : ALL_EXCHANGES;
    const settled = await Promise.allSettled(
      targets.map((ex) => fetchExchangeOrderBook(ex, symbol, Math.max(depth, 20))),
    );
    const books: Record<string, unknown>[] = [];
    const errors: { exchange: ExchangeId; error: string }[] = [];
    settled.forEach((outcome, i) => {
      if (outcome.status === "fulfilled") {
        const b = outcome.value;
        books.push({
          exchange: b.exchange,
          market: b.market,
          bestBid: b.bids[0]?.price ?? null,
          bestAsk: b.asks[0]?.price ?? null,
          bids: b.bids.slice(0, depth),
          asks: b.asks.slice(0, depth),
          latencyMs: b.latencyMs,
        });
      } else {
        errors.push({
          exchange: targets[i]!,
          error: formatExchangeError(outcome.reason),
        });
      }
    });
    return jsonResult({ symbol: base, depth, succeeded: books.length, books, errors });
  },
);

server.tool(
  "get_klines",
  "Fetch recent OHLCV candles (klines) for a base asset from one or more of the 10 exchanges, keyless. Spot by default; set market='perp' for perpetual candles where the exchange offers them.",
  {
    symbol: z.string().min(1).describe("Base asset symbol, e.g. BTC, ETH, SOL"),
    interval: intervalEnum.optional().describe("Candle interval: 1m, 5m, 15m, 1h, 4h or 1d (default 1h)"),
    limit: z.number().int().min(1).max(500).optional().describe("Number of most recent candles (default 50, max 500)"),
    market: marketEnum.optional().describe("spot or perp (default spot, except Hyperliquid which defaults to perp)"),
    exchanges: z.array(exchangeEnum).optional().describe("Optional subset of exchanges; defaults to all 10"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async ({ symbol, interval = "1h", limit = 50, market, exchanges }) => {
    const base = displaySymbol(symbol);
    const targets: readonly ExchangeId[] = exchanges && exchanges.length > 0 ? exchanges : ALL_EXCHANGES;
    const settled = await Promise.allSettled(
      targets.map((ex) => fetchKlines(ex, symbol, interval, limit, market)),
    );
    const { rows, errors } = collectSettled<KlineResult>(targets, settled);
    return jsonResult({ symbol: base, interval, requestedMarket: market ?? "default", succeeded: rows.length, results: rows, errors });
  },
);

server.tool(
  "get_funding_rates",
  "Fetch live perpetual funding rates across the 10 exchanges, normalised to an 8 hour rate and an annualised APR, with the cross-exchange APR spread per symbol. Keyless.",
  {
    symbols: symbolList,
    exchanges: z.array(exchangeEnum).optional().describe("Optional subset of exchanges; defaults to all 10"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async ({ symbols, exchanges }) => {
    const wanted = (symbols && symbols.length > 0 ? symbols : ["BTC", "ETH", "SOL"]).map((s) => displaySymbol(s));
    const targets: readonly ExchangeId[] = exchanges && exchanges.length > 0 ? exchanges : ALL_EXCHANGES;
    const settled = await Promise.allSettled(targets.map((ex) => fetchFundingRates(ex, wanted)));
    const { rows, errors } = collectSettled<FundingRateRow>(targets, settled);
    rows.sort((a, b) => symbolOrder(wanted, a.symbol) - symbolOrder(wanted, b.symbol) || b.annualisedAprPct - a.annualisedAprPct);
    const spreads = wanted.flatMap((sym) => {
      const list = rows.filter((r) => sameSymbol(r.symbol, sym));
      if (list.length < 2) return [];
      const sorted = [...list].sort((a, b) => b.annualisedAprPct - a.annualisedAprPct);
      const highest = sorted[0]!;
      const lowest = sorted[sorted.length - 1]!;
      return [{
        symbol: sym,
        highest: { exchange: highest.exchange, annualisedAprPct: highest.annualisedAprPct },
        lowest: { exchange: lowest.exchange, annualisedAprPct: lowest.annualisedAprPct },
        aprSpreadPct: Math.round((highest.annualisedAprPct - lowest.annualisedAprPct) * 10_000) / 10_000,
      }];
    });
    return jsonResult({
      symbols: wanted,
      normalisation: "fundingRate8h = fundingRate * (8 / intervalHours); annualisedAprPct = fundingRate * (24 / intervalHours) * 365 * 100",
      count: rows.length,
      rates: rows,
      spreads,
      errors,
    });
  },
);

server.tool(
  "get_open_interest",
  "Fetch live perpetual open interest across the 10 exchanges, in base asset units and USD where derivable. Keyless.",
  {
    symbols: symbolList,
    exchanges: z.array(exchangeEnum).optional().describe("Optional subset of exchanges; defaults to all 10"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async ({ symbols, exchanges }) => {
    const wanted = (symbols && symbols.length > 0 ? symbols : ["BTC", "ETH", "SOL"]).map((s) => displaySymbol(s));
    const targets: readonly ExchangeId[] = exchanges && exchanges.length > 0 ? exchanges : ALL_EXCHANGES;
    const settled = await Promise.allSettled(targets.map((ex) => fetchOpenInterest(ex, wanted)));
    const { rows, errors } = collectSettled<OpenInterestRow>(targets, settled);
    rows.sort((a, b) => symbolOrder(wanted, a.symbol) - symbolOrder(wanted, b.symbol) || (b.openInterestUsd ?? 0) - (a.openInterestUsd ?? 0));
    return jsonResult({ symbols: wanted, count: rows.length, openInterest: rows, errors });
  },
);

server.tool(
  "get_recent_trades",
  "Fetch recent public trades for a base asset across all 10 exchanges (or a chosen subset), keyless. Normalises every trade to its taker side and returns buy and sell volume, volume delta and VWAP per exchange and combined. Supports Hyperliquid perpetuals, spot pairs and HIP-3 markets.",
  {
    symbol: z.string().min(1).describe("Base asset symbol, e.g. BTC, ETH, SOL, or a Hyperliquid market such as HYPE/USDC or xyz:TSLA"),
    limit: z.number().int().min(1).max(100).optional().describe("Number of most recent trades to sample per exchange (default 20, max 100). Some exchanges return fewer."),
    side: z.enum(["buy", "sell"]).optional().describe("Only include trades where the taker bought or sold"),
    minNotional: z.number().nonnegative().optional().describe("Only include trades whose price * size is at least this value, in quote currency"),
    includeTrades: z.boolean().optional().describe("Include individual trades (default true). Set false for compact summaries only."),
    exchanges: z.array(exchangeEnum).optional().describe("Optional subset of exchanges; defaults to all 10"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async ({ symbol, exchanges, ...options }) => {
    try {
      const result = await fetchRecentTrades(symbol, exchanges, options);
      const output = { symbol: displaySymbol(symbol), ...result };
      if (result.succeeded === 0) {
        return { isError: true as const, ...jsonResult(output) };
      }
      return jsonResult(output);
    } catch (err) {
      return errorResult("Recent trades failed: " + formatExchangeError(err));
    }
  },
);

server.tool(
  "get_technical_indicators",
  "Calculate technical indicators from OHLCV candles across all 10 exchanges and up to 3 intervals, keyless. Returns SMA, EMA, RSI, MACD, Bollinger Bands, ATR, annualised volatility and price and volume summaries without sending the raw candles. Uses closed candles by default.",
  {
    symbol: z.string().min(1).describe("Base asset symbol, e.g. BTC, ETH, SOL, or a Hyperliquid market such as HYPE/USDC or xyz:TSLA"),
    intervals: z.array(intervalEnum).min(1).max(3).optional().describe("One to three candle intervals: 1m, 5m, 15m, 1h, 4h, 1d (default ['1h'])"),
    indicators: z.array(z.enum(INDICATORS)).min(1).optional().describe("Indicators to return: sma, ema, rsi (14), macd (12, 26, 9), bollinger (2 standard deviations), atr (14), volatility (annualised %). Defaults to all."),
    period: z.number().int().min(2).max(100).optional().describe("Candles used for SMA, EMA, Bollinger Bands, volatility and relative volume (default 20)"),
    lookback: z.number().int().min(35).max(499).optional().describe("Number of candles used for calculation (default 200). Some exchanges return fewer."),
    includeOpenCandle: z.boolean().optional().describe("Include the current, unfinished candle (default false)"),
    history: z.number().int().min(0).max(50).optional().describe("Also return indicator values for this many of the latest candles, oldest first (default 0). Keep small when querying many exchanges."),
    market: marketEnum.optional().describe("spot or perp (default spot, except Hyperliquid which defaults to perp)"),
    exchanges: z.array(exchangeEnum).optional().describe("Optional subset of exchanges; defaults to all 10"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async ({ symbol, exchanges, ...options }) => {
    try {
      const result = await fetchTechnicalIndicators(symbol, exchanges, options);
      const output = { symbol: displaySymbol(symbol), ...result };
      if (result.succeeded === 0) {
        return { isError: true as const, ...jsonResult(output) };
      }
      return jsonResult(output);
    } catch (err) {
      return errorResult("Technical indicators failed: " + formatExchangeError(err));
    }
  },
);

server.tool(
  "preview_testnet_order",
  "Opt-in dry-run order preview with a deterministic risk gate (symbol allowlist, max notional, max market slippage, limit price deviation). Disabled unless the server is started with MCP_ENABLE_TESTNET_PREVIEW=true. Never submits an order on testnet or mainnet.",
  {
    exchange: exchangeEnum.describe("Exchange whose public order book is used for the preview"),
    symbol: z.string().min(1).describe("Base asset symbol, e.g. BTC"),
    side: z.enum(["buy", "sell"]),
    orderType: z.enum(["market", "limit"]).optional().describe("Default market"),
    quantity: z.number().positive().describe("Order quantity in base asset units"),
    limitPrice: z.number().positive().optional().describe("Required for limit orders"),
    maxOrderNotionalUsd: z.number().positive().max(1_000_000).optional().describe("Risk gate: max order notional in USD (default 1000)"),
    maxSlippageBps: z.number().positive().max(1_000).optional().describe("Risk gate: max estimated market order slippage in bps (default 25)"),
    allowedSymbols: z.array(z.string().min(1)).optional().describe("Risk gate: symbol allowlist (default BTC, ETH, SOL)"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async ({ exchange, symbol, side, orderType = "market", quantity, limitPrice, maxOrderNotionalUsd, maxSlippageBps, allowedSymbols }) => {
    if (!isTestnetPreviewEnabled()) {
      return errorResult(
        "preview_testnet_order is disabled. Start the server with MCP_ENABLE_TESTNET_PREVIEW=true to opt in. The server never submits orders.",
      );
    }
    try {
      const result = await previewTestnetOrder(
        exchange,
        { symbol: symbol.trim(), side, orderType, quantity, limitPrice },
        {
          ...DEFAULT_RISK_LIMITS,
          ...(maxOrderNotionalUsd ? { maxOrderNotionalUsd } : {}),
          ...(maxSlippageBps ? { maxSlippageBps } : {}),
          ...(allowedSymbols && allowedSymbols.length > 0 ? { allowedSymbols: allowedSymbols.map(displaySymbol) } : {}),
        },
      );
      return jsonResult(result);
    } catch (err) {
      return errorResult("Preview failed: " + formatExchangeError(err));
    }
  },
);

const optionsInput = {
  symbol: z.string().min(1).max(20).describe("Underlying base asset, e.g. BTC, ETH"),
  exchanges: z.array(z.enum(OPTION_EXCHANGES)).min(1).optional().describe("Options exchanges: bybit, okx, gate (default all three)"),
  expiry: z.union([z.literal("nearest"), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]).optional()
    .describe("UTC expiry date YYYY-MM-DD, or nearest"),
};

function optionsResult(result: { succeeded: number }) {
  return result.succeeded === 0 ? { isError: true as const, ...jsonResult(result) } : jsonResult(result);
}

server.tool(
  "get_options_expiries",
  "List option expiries on Bybit, OKX and Gate.io with at-the-money implied volatility, 25-delta skew, and put/call open interest. Public data, no API key required.",
  optionsInput,
  READ_ONLY_NETWORK_ANNOTATIONS,
  async (input) => {
    try {
      return optionsResult(await fetchOptionsExpiries(input));
    } catch (err) {
      return errorResult("Options expiries failed: " + formatExchangeError(err));
    }
  },
);

server.tool(
  "get_options_chain",
  "Fetch call and put option contracts on Bybit, OKX and Gate.io for one expiry, including quotes in native and USD units, contract sizes, implied volatility, Greeks and open interest. Defaults to the nearest expiry and five strikes nearest to the underlying price.",
  {
    ...optionsInput,
    type: z.enum(["call", "put", "all"]).optional().describe("Filter by option type (default all)"),
    strikes: z.number().int().min(1).max(20).optional().describe("Number of strikes per exchange (default 5)"),
    sort: z.enum(["strike", "open_interest"]).optional().describe("Nearest strikes (default) or highest open interest"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async (input) => {
    try {
      return optionsResult(await fetchOptionsChain(input));
    } catch (err) {
      return errorResult("Options chain failed: " + formatExchangeError(err));
    }
  },
);

server.tool(
  "compare_options",
  "Compare options with the same expiry, strike and type across Bybit, OKX and Gate.io. Converts premiums to USD per underlying unit and compares implied volatility. Defaults to the nearest shared expiry.",
  {
    ...optionsInput,
    strikes: z.number().int().min(1).max(20).optional().describe("Number of shared strikes nearest to the underlying price (default 5)"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async (input) => {
    try {
      return optionsResult(await compareOptions(input));
    } catch (err) {
      return errorResult("Options comparison failed: " + formatExchangeError(err));
    }
  },
);

server.tool(
  "find_trading_pairs",
  "Find Spot trading pairs and their exact exchange symbols, price tick sizes, quantity increments and minimum orders across all 10 exchanges. Also lists Hyperliquid perpetuals and optional HIP-3 markets. Use commonOnly to find pairs available on every successful exchange. Public data, no API key required.",
  {
    base: z.string().min(1).max(50).optional().describe("Exact base asset, e.g. BTC or kPEPE"),
    quote: z.string().min(1).max(50).optional().describe("Exact quote asset, e.g. USDT, USDC or USD"),
    search: z.string().min(1).max(50).optional().describe("Case-insensitive text contained in a symbol, pair or asset"),
    marketType: z.enum(["spot", "perpetual", "all"]).optional().describe("spot, perpetual or all (default all). This tool provides perpetual specifications for Hyperliquid only."),
    exchanges: z.array(exchangeEnum).min(1).max(10).optional().describe("Optional subset of exchanges; defaults to all 10"),
    includeInactive: z.boolean().optional().describe("Include inactive or delisted markets (default false)"),
    includeHip3: z.boolean().optional().describe("Include Hyperliquid HIP-3 builder DEX perpetuals (default false)"),
    commonOnly: z.boolean().optional().describe("Return only pairs listed on every exchange that responded successfully (default false)"),
    limit: z.number().int().min(1).max(200).optional().describe("Maximum results (default 50)"),
    offset: z.number().int().min(0).max(100000).optional().describe("Number of matching results to skip (default 0)"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async (input) => {
    try {
      const result = await findTradingPairs(input);
      return result.succeeded === 0 ? { isError: true as const, ...jsonResult(result) } : jsonResult(result);
    } catch (err) {
      return errorResult("Trading pair lookup failed: " + formatExchangeError(err));
    }
  },
);

server.tool(
  "compare_asset_performance",
  "Compare historical price performance, annualised volatility, maximum drawdown, correlation and beta across multiple crypto assets and any of the 10 exchanges. Uses aligned closed candles and reports differences between exchanges. Defaults to BTC, ETH and SOL on Hyperliquid. Public data, no API key required.",
  {
    symbols: z.array(z.string().min(1).max(50)).min(1).max(10).optional().describe("Assets to compare, e.g. BTC, ETH, SOL; defaults to these three"),
    exchanges: z.array(exchangeEnum).min(1).max(10).optional().describe("Exchanges to query; defaults to hyperliquid. Up to 40 asset and exchange combinations including the benchmark"),
    interval: z.enum(KLINE_INTERVALS).optional().describe("Candle interval; default 1h"),
    limit: z.number().int().min(10).max(299).optional().describe("Number of closed candles per series; default 100"),
    market: z.enum(["spot", "perp"]).optional().describe("Optional market type; defaults to Hyperliquid perpetuals and Spot on other exchanges"),
    benchmark: z.string().min(1).max(50).optional().describe("Benchmark asset; defaults to the first requested symbol"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async (input) => {
    try {
      const result = await compareAssetPerformance(input);
      return result.succeeded === 0 ? { isError: true as const, ...jsonResult(result) } : jsonResult(result);
    } catch (err) {
      return errorResult("Performance comparison failed: " + formatExchangeError(err));
    }
  },
);

server.tool(
  "get_volume_profile",
  "Estimate the volume profile of a crypto asset on Hyperliquid or any of the 10 exchanges. Returns volume by price range, point of control, value area and VWAP from aligned closed candles. Defaults to BTC on Hyperliquid. Public data, no API key required.",
  {
    symbol: z.string().min(1).max(50).optional().describe("Asset or exchange symbol, e.g. BTC, HYPE or xyz:TSLA; default BTC"),
    exchanges: z.array(exchangeEnum).min(1).max(10).optional().describe("Exchanges to query; defaults to hyperliquid"),
    interval: z.enum(KLINE_INTERVALS).optional().describe("Candle interval; default 1h"),
    limit: z.number().int().min(10).max(299).optional().describe("Number of closed candles per exchange; default 100"),
    market: z.enum(["spot", "perp"]).optional().describe("Optional market type; defaults to Hyperliquid perpetuals and Spot on other exchanges"),
    bins: z.number().int().min(5).max(50).optional().describe("Number of price ranges; default 20"),
    valueAreaPercent: z.number().min(10).max(100).optional().describe("Percentage of volume in the value area; default 70"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async (input) => {
    try {
      const result = await getVolumeProfile(input);
      return result.succeeded === 0 ? { isError: true as const, ...jsonResult(result) } : jsonResult(result);
    } catch (err) {
      return errorResult("Volume profile failed: " + formatExchangeError(err));
    }
  },
);

server.tool(
  "get_exchange_status",
  "Check crypto exchange API availability, latency, server time, clock offset and reported maintenance across Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. Defaults to all 10 exchanges. Supports Hyperliquid Testnet. Public data, no API key required.",
  {
    exchanges: z.array(exchangeEnum).min(1).max(10).optional().describe("Exchanges to check; defaults to all 10, or Hyperliquid in testnet mode"),
    testnet: z.boolean().optional().describe("Check Hyperliquid Testnet only; default false"),
    timeoutMs: z.number().int().min(100).max(30000).optional().describe("Timeout for each check in milliseconds; default 8000"),
    maxLatencyMs: z.number().int().min(1).max(60000).optional().describe("Mark an exchange as degraded above this latency; default 2000"),
    maxClockOffsetMs: z.number().int().min(1).max(3600000).optional().describe("Mark an exchange as degraded above this absolute clock offset; default 2000"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async (input) => {
    try {
      const result = await getExchangeStatus(input);
      return result.succeeded === 0 ? { isError: true as const, ...jsonResult(result) } : jsonResult(result);
    } catch (err) {
      return errorResult("Exchange status failed: " + formatExchangeError(err));
    }
  },
);

server.tool(
  "export_market_spreadsheet",
  "Export an Excel .xlsx workbook containing closed OHLCV candles, a price summary, perpetual funding rates, open interest and data issues across Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. Returns the workbook as an embedded file that can be opened in Excel or imported into Google Sheets. Does not write to the local filesystem. Mainnet public data, no API key required.",
  {
    symbols: z.array(z.string().min(1).max(40)).min(1).max(5).describe("Symbols such as BTC, ETH or SOL"),
    exchanges: z.array(exchangeEnum).min(1).max(10).optional().describe("Exchanges to export; defaults to all 10"),
    interval: z.enum(["1m", "5m", "15m", "1h", "4h", "1d"]).optional().describe("Candle interval; default 1d"),
    limit: z.number().int().min(1).max(200).optional().describe("Number of closed candles per market; default 30"),
    market: z.enum(["spot", "perp"]).optional().describe("Candle market; defaults to Hyperliquid perpetuals and spot on other exchanges"),
    includeDerivatives: z.boolean().optional().describe("Include perpetual funding and open interest worksheets; default true"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async (input) => {
    try {
      const { data, ...summary } = await exportMarketSpreadsheet(input);
      if (!data) return { isError: true as const, ...jsonResult(summary) };
      return {
        content: [
          { type: "text" as const, text: JSON.stringify(summary, null, 2) },
          {
            type: "resource" as const,
            resource: {
              uri: "urn:crypto-exchange-mcp-server:" + summary.filename,
              mimeType: summary.mimeType,
              blob: data.toString("base64"),
            },
          },
        ],
      };
    } catch (err) {
      return errorResult("Spreadsheet export failed: " + formatExchangeError(err));
    }
  },
);

server.tool(
  "get_candlestick_patterns",
  "Detect candlestick patterns and estimate support and resistance levels from closed candles across Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. Returns relative volume, subsequent confirmation and patterns shared across exchanges. Defaults to BTC on all 10 exchanges. Public data, no API key required.",
  {
    symbol: z.string().min(1).max(50).optional().describe("Asset or exchange symbol, e.g. BTC, HYPE or xyz:TSLA; default BTC"),
    exchanges: z.array(exchangeEnum).min(1).max(10).optional().describe("Exchanges to query; defaults to all 10"),
    interval: z.enum(KLINE_INTERVALS).optional().describe("Candle interval; default 1h"),
    limit: z.number().int().min(10).max(299).optional().describe("Number of closed candles per exchange; default 100"),
    market: z.enum(["spot", "perp"]).optional().describe("Optional market type; defaults to Hyperliquid perpetuals and Spot on other exchanges"),
    patterns: z.array(z.enum(CANDLESTICK_PATTERNS)).min(1).max(12).optional().describe("Patterns to return; defaults to all supported patterns"),
    pivotWindow: z.number().int().min(1).max(10).optional().describe("Candles required on each side of a swing high or low; default 3"),
    levelTolerancePercent: z.number().min(0.05).max(5).optional().describe("Percentage range used to group nearby support and resistance levels; default 0.5"),
    maxResults: z.number().int().min(1).max(100).optional().describe("Maximum number of recent patterns returned per exchange; default 30"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async (input) => {
    try {
      const result = await getCandlestickPatterns(input);
      return result.succeeded === 0 ? { isError: true as const, ...jsonResult(result) } : jsonResult(result);
    } catch (err) {
      return errorResult("Candlestick pattern detection failed: " + formatExchangeError(err));
    }
  },
);

server.tool(
  "get_correlations",
  "Calculate correlation matrices, benchmark beta, volatility and rolling correlations from closed candles on up to 10 exchanges: Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. Defaults to ETH, SOL and HYPE against BTC on all 10 exchanges. Public data, no API key required.",
  {
    symbols: z.array(z.string().min(1).max(50)).min(1).max(6).optional().describe("Assets to compare; default ETH, SOL and HYPE"),
    benchmark: z.string().min(1).max(50).optional().describe("Benchmark asset; default BTC"),
    exchanges: z.array(exchangeEnum).min(1).max(10).optional().describe("Exchanges to query; defaults to all 10"),
    interval: z.enum(KLINE_INTERVALS).optional().describe("Candle interval; default 1h"),
    limit: z.number().int().min(10).max(299).optional().describe("Number of returns per market; default 100"),
    market: z.enum(["spot", "perp"]).optional().describe("Optional market type; defaults to Hyperliquid perpetuals and Spot on other exchanges"),
    rollingWindow: z.number().int().min(3).max(299).optional().describe("Number of returns in each rolling window; default 24 or half of limit, whichever is smaller"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async (input) => {
    try {
      const result = await getCorrelations(input);
      return result.succeeded === 0 ? { isError: true as const, ...jsonResult(result) } : jsonResult(result);
    } catch (err) {
      return errorResult("Correlation calculation failed: " + formatExchangeError(err));
    }
  },
);

server.tool(
  "compare_cross_exchange_history",
  "Compare historical closed candles for one asset across up to 10 exchanges: Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. Returns deviations from a reference exchange in basis points, price dispersion, outliers and missing or stale candles. Defaults to BTC hourly candles and Hyperliquid as the reference. Public data, no API key required.",
  {
    symbol: z.string().min(1).max(50).optional().describe("Base asset or trading pair; default BTC"),
    exchanges: z.array(exchangeEnum).min(2).max(10).optional().describe("Exchanges to query; defaults to all 10"),
    referenceExchange: exchangeEnum.optional().describe("Reference exchange, included in exchanges; defaults to Hyperliquid, or the first available exchange if Hyperliquid is unavailable"),
    interval: z.enum(KLINE_INTERVALS).optional().describe("Candle interval; default 1h"),
    limit: z.number().int().min(2).max(198).optional().describe("Number of the latest closed candle intervals; default 48"),
    market: z.enum(["spot", "perp"]).optional().describe("Market type; defaults to Hyperliquid perpetuals and Spot on other exchanges. Use spot for Hyperliquid USDC spot pairs; perpetual candles are unavailable for Coinbase, Kraken and HTX"),
    thresholdBps: z.number().min(0).max(10000).optional().describe("Flag absolute deviations greater than this many basis points; default 50"),
    includeHistory: z.boolean().optional().describe("Include median, lowest and highest close for each interval; default false"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async (input) => {
    try {
      const result = await compareCrossExchangeHistory(input);
      return result.comparableIntervals === 0 ? { isError: true as const, ...jsonResult(result) } : jsonResult(result);
    } catch (err) {
      return errorResult("Cross-exchange history comparison failed: " + formatExchangeError(err));
    }
  },
);

server.tool(
  "screen_crypto_markets",
  "Scan whole markets across Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX without specifying coins. Returns top gainers and losers, market breadth, volume, filtered markets and prices grouped by asset. Pass a returned snapshotId as previousSnapshotId to find price moves and markets that appeared, disappeared or entered or left the filters. Public data, no API key required.",
  {
    exchanges: z.array(exchangeEnum).min(1).max(10).optional().describe("Exchanges to scan; defaults to all 10"),
    hyperliquidMarket: z.enum(["perp", "spot"]).optional().describe("Hyperliquid perpetuals (default) or USDC Spot markets. Other exchanges use Spot markets."),
    includeHip3: z.boolean().optional().describe("Include Hyperliquid HIP-3 perpetuals collateralised by USDC (default false)"),
    assets: z.array(z.string().min(1).max(50)).max(100).optional().describe("Only include these base assets, e.g. BTC or ETH"),
    excludeAssets: z.array(z.string().min(1).max(50)).max(100).optional().describe("Base assets to exclude, e.g. stablecoins such as USDC"),
    minQuoteVolume: z.number().min(0).optional().describe("Minimum 24-hour volume in the market's own quote currency; default 100000. Set 0 to include all volumes."),
    minChangePercent: z.number().optional().describe("Minimum 24-hour price change in percent"),
    maxChangePercent: z.number().optional().describe("Maximum 24-hour price change in percent"),
    minPrice: z.number().min(0).optional().describe("Minimum price in the market's quote currency"),
    maxPrice: z.number().min(0).optional().describe("Maximum price in the market's quote currency"),
    maxSpreadBps: z.number().min(0).optional().describe("Maximum bid and ask spread in basis points; excludes markets without spread data"),
    minExchanges: z.number().int().min(1).max(10).optional().describe("Minimum number of responding exchanges that list the asset; default 1"),
    sort: z.enum(SCREENER_SORTS).optional().describe("volume (default), gainers, losers, range, spread, near-high or near-low"),
    limit: z.number().int().min(1).max(100).optional().describe("Maximum market results and comparison changes; default 20"),
    offset: z.number().int().min(0).max(100000).optional().describe("Number of ranked results to skip; default 0"),
    previousSnapshotId: z.string().min(1).max(100).optional().describe("snapshotId from an earlier scan in this server process. The last 10 snapshots are kept for up to one hour."),
    changeThresholdPercent: z.number().min(0).optional().describe("Absolute price change in percent to report between snapshots; default 5"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async (input) => {
    try {
      const result = await screenMarkets(input);
      return result.succeeded === 0 ? { isError: true as const, ...jsonResult(result) } : jsonResult(result);
    } catch (err) {
      return errorResult("Market screening failed: " + formatExchangeError(err));
    }
  },
);

server.tool(
  "estimate_split_order",
  "Estimate how to split a buy or sell order across live L2 order books on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. Specify a base quantity or quote notional, with optional limit price, per-exchange cap and maximum number of exchanges. Compares the combined allocation with each single exchange. Dry run only; no orders are submitted. Public data, no API key required.",
  {
    symbol: z.string().min(1).max(50).describe("Base asset, e.g. BTC, or a spot pair such as HYPE/USDC. Hyperliquid-only symbols such as xyz:TSLA use Hyperliquid by default."),
    side: z.enum(["buy", "sell"]).describe("Buy from asks or sell into bids"),
    quantity: z.number().positive().optional().describe("Amount of the base asset. Specify exactly one of quantity or notional."),
    notional: z.number().positive().optional().describe("Quote amount to spend when buying or receive when selling. Specify exactly one of quantity or notional."),
    exchanges: z.array(exchangeEnum).min(1).max(10).optional().describe("Exchanges to include; defaults to all 10"),
    hyperliquidMarket: z.enum(["perp", "spot"]).optional().describe("Hyperliquid perpetuals (default) or USDC Spot. Other exchanges use Spot markets."),
    limitPrice: z.number().positive().optional().describe("Maximum buy price or minimum sell price"),
    maxExchangeSharePercent: z.number().positive().max(100).optional().describe("Maximum percentage of the requested amount allocated to one exchange in the combined plan; default 100"),
    maxExchanges: z.number().int().min(1).max(10).optional().describe("Maximum number of exchanges in the combined plan; default 10"),
    maxDeviationBps: z.number().min(0).max(10000).optional().describe("Exclude books whose mid price differs from the median mid price by more than this many basis points; default 200"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async (input) => {
    try {
      const result = await estimateSplitOrder(input);
      return result.books.length === 0 ? { isError: true as const, ...jsonResult(result) } : jsonResult(result);
    } catch (err) {
      return errorResult("Split order estimate failed: " + formatExchangeError(err));
    }
  },
);

server.tool(
  "get_ichimoku_cloud",
  "Calculate Ichimoku Cloud indicators from closed candles on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io (gate), Coinbase, Kraken and HTX. Returns conversion and base lines, current and displaced future cloud values, lagging comparison, recent crosses and twists, and a summary across exchanges. Defaults to BTC 1h on all 10 exchanges. Public data, no API key required.",
  {
    symbol: z.string().min(1).max(50).optional().describe("Asset or exchange symbol, e.g. BTC, HYPE or xyz:TSLA; default BTC"),
    exchanges: z.array(exchangeEnum).min(1).max(10).optional().describe("Exchanges to query; defaults to all 10"),
    interval: z.enum(KLINE_INTERVALS).optional().describe("Candle interval; default 1h. Coinbase does not support 4h"),
    limit: z.number().int().min(10).max(299).optional().describe("Number of closed candles per exchange; default 250"),
    market: z.enum(["spot", "perp"]).optional().describe("Optional market type; defaults to Hyperliquid perpetuals and Spot on other exchanges"),
    conversionPeriod: z.number().int().min(1).max(100).optional().describe("Tenkan-sen period; default 9"),
    basePeriod: z.number().int().min(2).max(150).optional().describe("Kijun-sen period; default 26"),
    leadingPeriod: z.number().int().min(3).max(200).optional().describe("Senkou Span B period; default 52"),
    displacement: z.number().int().min(1).max(99).optional().describe("Number of periods to shift cloud and lagging line; default 26"),
    history: z.number().int().min(0).max(100).optional().describe("Number of recent historical rows to include; default 0"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async (input) => {
    try {
      const result = await getIchimoku(input);
      return result.succeeded === 0 ? { isError: true as const, ...jsonResult(result) } : jsonResult(result);
    } catch (err) {
      return errorResult("Ichimoku calculation failed: " + formatExchangeError(err));
    }
  },
);

server.tool(
  "get_vwap",
  "Calculate daily, weekly, monthly, anchored and rolling volume-weighted average price (VWAP) with standard deviation bands and crossovers on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io (gate), Coinbase, Kraken and HTX. Compares where each exchange's latest close is relative to VWAP. Defaults to daily BTC VWAP on all 10 exchanges. Public data, no API key required.",
  {
    symbol: z.string().min(1).max(50).optional().describe("Asset or exchange symbol, e.g. BTC; default BTC"),
    exchanges: z.array(exchangeEnum).min(1).max(10).optional().describe("Exchanges to query; defaults to all 10"),
    modes: z.array(z.enum(VWAP_MODES)).min(1).max(5).optional().describe("VWAP calculations; default daily"),
    interval: z.enum(KLINE_INTERVALS).optional().describe("Candle interval; selected automatically if omitted. Coinbase does not support 4h"),
    anchor: z.string().optional().describe("UTC start for anchored VWAP, e.g. 2026-12-01T00:00:00Z"),
    window: z.number().int().min(1).max(200).optional().describe("Rolling VWAP candle count; default 20"),
    bands: z.array(z.number().positive().max(10)).min(1).max(4).optional().describe("Standard deviation multipliers; default [1, 2]"),
    source: z.enum(["typical", "close", "ohlc4"]).optional().describe("Candle price to weight; default typical, the average of high, low and close"),
    market: z.enum(["spot", "perp"]).optional().describe("Optional market type; defaults to Hyperliquid perpetuals and Spot on other exchanges"),
    history: z.number().int().min(0).max(100).optional().describe("Number of recent historical rows to include; default 0"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async (input) => {
    try {
      const result = await getCrossExchangeVwap(input);
      return result.succeeded === 0 ? { isError: true as const, ...jsonResult(result) } : jsonResult(result);
    } catch (err) {
      return errorResult("VWAP calculation failed: " + formatExchangeError(err));
    }
  },
);

server.tool(
  "get_rsi_divergence",
  "Detect regular and hidden bullish and bearish RSI divergence from closed candles on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io (gate), Coinbase, Kraken and HTX. Returns confirmation times, invalidation and matching recent divergences across exchanges. Defaults to BTC hourly candles on all 10 exchanges. Public data, no API key required.",
  {
    symbol: z.string().min(1).max(50).optional().describe("Asset or exchange symbol, e.g. BTC; default BTC"),
    exchanges: z.array(exchangeEnum).min(1).max(10).optional().describe("Exchanges to query; defaults to all 10"),
    interval: z.enum(KLINE_INTERVALS).optional().describe("Candle interval; default 1h. Coinbase does not support 4h"),
    count: z.number().int().min(30).max(280).optional().describe("Closed candles to analyse; default 200. Count plus RSI initialisation candles cannot exceed 298."),
    period: z.number().int().min(2).max(30).optional().describe("RSI period; default 14"),
    pivot: z.number().int().min(1).max(10).optional().describe("Candles on each side used to confirm an RSI pivot; default 5"),
    source: z.enum(["close", "high-low"]).optional().describe("Compare closing prices or candle highs and lows; default close"),
    types: z.array(z.enum(RSI_DIVERGENCE_TYPES)).min(1).max(4).optional().describe("Divergence types to return; default all four"),
    minChange: z.number().min(0).max(100).optional().describe("Minimum RSI difference between two pivots; default 1"),
    market: z.enum(["spot", "perp"]).optional().describe("Optional market type; defaults to Hyperliquid perpetuals and Spot on other exchanges"),
    limit: z.number().int().min(1).max(50).optional().describe("Maximum divergences per exchange, newest first; default 10"),
    includeSeries: z.boolean().optional().describe("Include closing prices and RSI for each candle; default false"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async (input) => {
    try {
      const result = await getCrossExchangeRsiDivergence(input);
      return result.succeeded === 0 ? { isError: true as const, ...jsonResult(result) } : jsonResult(result);
    } catch (err) {
      return errorResult("RSI divergence calculation failed: " + formatExchangeError(err));
    }
  },
);

server.tool(
  "get_golden_cross",
  "Detect golden crosses and death crosses between fast and slow moving averages (default 50 and 200) from closed candles on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io (gate), Coinbase, Kraken and HTX. Supports SMA and EMA and compares all exchanges. Defaults to BTC daily candles on all 10 exchanges. Public data, no API key required.",
  {
    symbol: z.string().min(1).max(50).optional().describe("Asset or exchange symbol, e.g. BTC; default BTC"),
    exchanges: z.array(exchangeEnum).min(1).max(10).optional().describe("Exchanges to query; defaults to all 10"),
    interval: z.enum(KLINE_INTERVALS).optional().describe("Candle interval; default 1d. Coinbase does not support 4h"),
    count: z.number().int().min(10).max(280).optional().describe("Closed candles to analyse; default 90. Count plus slow cannot exceed 298."),
    fast: z.number().int().min(2).max(287).optional().describe("Fast moving average period; default 50"),
    slow: z.number().int().min(3).max(288).optional().describe("Slow moving average period, greater than fast; default 200"),
    average: z.enum(["sma", "ema"]).optional().describe("Simple or exponential moving averages; default sma"),
    market: z.enum(["spot", "perp"]).optional().describe("Optional market type; defaults to Hyperliquid perpetuals and Spot on other exchanges"),
    limit: z.number().int().min(1).max(50).optional().describe("Maximum crossovers per exchange, newest first; default 10"),
    includeSeries: z.boolean().optional().describe("Include closing prices and both moving averages for each candle; default false"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async (input) => {
    try {
      const result = await getCrossExchangeGoldenCross(input);
      return result.succeeded === 0 ? { isError: true as const, ...jsonResult(result) } : jsonResult(result);
    } catch (err) {
      return errorResult("Golden cross calculation failed: " + formatExchangeError(err));
    }
  },
);

server.tool(
  "get_macd",
  "Calculate MACD, its signal line and histogram, and find signal line crosses, zero-line crosses and regular divergence from closed candles on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io (gate), Coinbase, Kraken and HTX. Default periods are 12, 26 and 9. Defaults to BTC daily candles on all 10 exchanges. Public data, no API key required.",
  {
    symbol: z.string().min(1).max(50).optional().describe("Asset or exchange symbol, e.g. BTC; default BTC"),
    exchanges: z.array(exchangeEnum).min(1).max(10).optional().describe("Exchanges to query; defaults to all 10"),
    interval: z.enum(KLINE_INTERVALS).optional().describe("Candle interval; default 1d. Coinbase does not support 4h"),
    count: z.number().int().min(10).max(280).optional().describe("Closed candles to analyse; default 90. Count plus slow plus signal minus 1 cannot exceed 298."),
    fast: z.number().int().min(2).max(199).optional().describe("Fast EMA period (default 12)"),
    slow: z.number().int().min(3).max(200).optional().describe("Slow EMA period, greater than fast (default 26)"),
    signal: z.number().int().min(2).max(50).optional().describe("Signal line EMA period (default 9)"),
    pivot: z.number().int().min(1).max(20).optional().describe("Candles on each side of a divergence turning point (default 5)"),
    market: z.enum(["spot", "perp"]).optional().describe("Optional market type; defaults to Hyperliquid perpetuals and Spot on other exchanges"),
    limit: z.number().int().min(1).max(50).optional().describe("Maximum MACD events per exchange, newest first; default 10"),
    includeSeries: z.boolean().optional().describe("Include closing prices, MACD, signal line and histogram for each candle; default false"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async (input) => {
    try {
      const result = await getCrossExchangeMacd(input);
      return result.succeeded === 0 ? { isError: true as const, ...jsonResult(result) } : jsonResult(result);
    } catch (err) {
      return errorResult("MACD calculation failed: " + formatExchangeError(err));
    }
  },
);

server.tool(
  "get_support_resistance",
  "Find support and resistance zones, breakouts, retests and classic pivot points from closed candles on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io (gate), Coinbase, Kraken and HTX. Also returns zones shared by multiple exchanges. Defaults to BTC daily candles on all 10 exchanges. Public data, no API key required.",
  {
    symbol: z.string().min(1).max(50).optional().describe("Asset or exchange symbol, e.g. BTC; default BTC"),
    exchanges: z.array(exchangeEnum).min(1).max(10).optional().describe("Exchanges to query; defaults to all 10"),
    interval: z.enum(KLINE_INTERVALS).optional().describe("Candle interval; default 1d. Coinbase does not support 4h"),
    count: z.number().int().min(10).max(280).optional().describe("Number of closed candles to analyse (default 90)"),
    pivot: z.number().int().min(1).max(20).optional().describe("Candles on each side of a swing high or low (default 3)"),
    tolerance: z.number().min(0).max(10).optional().describe("Maximum zone width as a percentage (default 1)"),
    market: z.enum(["spot", "perp"]).optional().describe("Optional market type; defaults to Hyperliquid perpetuals and Spot on other exchanges"),
    limit: z.number().int().min(1).max(50).optional().describe("Maximum breakout, breakdown and retest events returned, newest first (default 10)"),
    maxZones: z.number().int().min(1).max(50).optional().describe("Maximum zones returned per series, nearest to the latest close (default 10)"),
    includeSeries: z.boolean().optional().describe("Include OHLC candles (default false)"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async (input) => {
    try {
      const result = await getCrossExchangeSupportResistance(input);
      return result.succeeded === 0 ? { isError: true as const, ...jsonResult(result) } : jsonResult(result);
    } catch (err) {
      return errorResult("Support and resistance calculation failed: " + formatExchangeError(err));
    }
  },
);
server.tool(
  "get_order_blocks",
  "Detect bullish and bearish order blocks, retests and breaker blocks from closed candles on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io (gate), Coinbase, Kraken and HTX. Also returns active order blocks that overlap across exchanges. Defaults to BTC daily candles on all 10 exchanges. Public data, no API key required.",
  {
    symbol: z.string().min(1).max(50).optional().describe("Asset or exchange symbol, e.g. BTC; default BTC"),
    exchanges: z.array(exchangeEnum).min(1).max(10).optional().describe("Exchanges to query; defaults to all 10"),
    interval: z.enum(KLINE_INTERVALS).optional().describe("Candle interval; default 1d. Coinbase does not support 4h"),
    count: z.number().int().min(10).max(280).optional().describe("Number of closed candles to analyse (default 90)"),
    structure: z.number().int().min(1).max(20).optional().describe("Number of preceding candles whose high or low must be broken (default 3)"),
    displacement: z.number().min(0.1).max(10).optional().describe("Minimum candle body as a multiple of average true range (default 1.5)"),
    market: z.enum(["spot", "perp"]).optional().describe("Optional market type; defaults to Hyperliquid perpetuals and Spot on other exchanges"),
    limit: z.number().int().min(1).max(50).optional().describe("Maximum order block detection, retest and invalidation events returned, newest first (default 10)"),
    maxZones: z.number().int().min(1).max(50).optional().describe("Maximum order blocks returned per series, active blocks first (default 10)"),
    includeSeries: z.boolean().optional().describe("Include OHLC candles (default false)"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async (input) => {
    try {
      const result = await getCrossExchangeOrderBlocks(input);
      return result.succeeded === 0 ? { isError: true as const, ...jsonResult(result) } : jsonResult(result);
    } catch (err) {
      return errorResult("Order blocks calculation failed: " + formatExchangeError(err));
    }
  },
);server.tool(
  "get_fair_value_gaps",
  "Detect bullish and bearish fair value gaps, partial and full fills, and inverse fair value gaps from closed candles on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io (gate), Coinbase, Kraken and HTX. Also returns unfilled fair value gaps that overlap across exchanges. Defaults to BTC daily candles on all 10 exchanges. Public data, no API key required.",
  {
    symbol: z.string().min(1).max(50).optional().describe("Asset or exchange symbol, e.g. BTC; default BTC"),
    exchanges: z.array(exchangeEnum).min(1).max(10).optional().describe("Exchanges to query; defaults to all 10"),
    interval: z.enum(KLINE_INTERVALS).optional().describe("Candle interval; default 1d. Coinbase does not support 4h"),
    count: z.number().int().min(10).max(280).optional().describe("Number of closed candles to analyse (default 90)"),
    minSize: z.number().min(0).max(10).optional().describe("Minimum gap size as a percentage of the middle candle closing price (default 0.1)"),
    market: z.enum(["spot", "perp"]).optional().describe("Optional market type; defaults to Hyperliquid perpetuals and Spot on other exchanges"),
    limit: z.number().int().min(1).max(50).optional().describe("Maximum fair value gap detection, fill and inversion events returned, newest first (default 10)"),
    maxZones: z.number().int().min(1).max(50).optional().describe("Maximum fair value gaps returned per series, unfilled gaps first (default 10)"),
    includeSeries: z.boolean().optional().describe("Include OHLC candles (default false)"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async (input) => {
    try {
      const result = await getCrossExchangeFairValueGaps(input);
      return result.succeeded === 0 ? { isError: true as const, ...jsonResult(result) } : jsonResult(result);
    } catch (err) {
      return errorResult("Fair value gaps calculation failed: " + formatExchangeError(err));
    }
  },
);
server.tool(
  "get_head_and_shoulders",
  "Detect head and shoulders and inverse head and shoulders patterns, necklines, breakouts, retests and measured-move levels from closed candles on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io (gate), Coinbase, Kraken and HTX. Also groups similar necklines across exchanges. Defaults to BTC daily candles on all 10 exchanges. Public data, no API key required.",
  {
    symbol: z.string().min(1).max(50).optional().describe("Asset or exchange symbol, e.g. BTC; default BTC"),
    exchanges: z.array(exchangeEnum).min(1).max(10).optional().describe("Exchanges to query; defaults to all 10"),
    interval: z.enum(KLINE_INTERVALS).optional().describe("Candle interval; default 1d. Coinbase does not support 4h"),
    count: z.number().int().min(10).max(280).optional().describe("Number of closed candles to analyse (default 90)"),
    shoulderTolerance: z.number().min(0).max(20).optional().describe("Maximum difference between shoulder prices as a percentage of their average (default 3)"),
    market: z.enum(["spot", "perp"]).optional().describe("Optional market type; defaults to Hyperliquid perpetuals and Spot on other exchanges"),
    limit: z.number().int().min(1).max(50).optional().describe("Maximum pattern detection, breakout, retest and invalidation events returned, newest first (default 10)"),
    maxPatterns: z.number().int().min(1).max(50).optional().describe("Maximum head and shoulders patterns returned per series, active patterns first (default 10)"),
    includeSeries: z.boolean().optional().describe("Include OHLC candles (default false)"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async (input) => {
    try {
      const result = await getCrossExchangeHeadAndShoulders(input);
      return result.succeeded === 0 ? { isError: true as const, ...jsonResult(result) } : jsonResult(result);
    } catch (err) {
      return errorResult("Head and shoulders calculation failed: " + formatExchangeError(err));
    }
  },
);
server.tool(
  "get_trend_lines",
  "Draw rising and falling trend lines and parallel channels, and detect touches, breakouts, retests and false breaks from closed candles on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io (gate), Coinbase, Kraken and HTX. Also groups similar trend lines across exchanges. Defaults to BTC daily candles on all 10 exchanges. Public data, no API key required.",
  {
    symbol: z.string().min(1).max(50).optional().describe("Asset or exchange symbol, e.g. BTC; default BTC"),
    exchanges: z.array(exchangeEnum).min(1).max(10).optional().describe("Exchanges to query; defaults to all 10"),
    interval: z.enum(KLINE_INTERVALS).optional().describe("Candle interval; default 1d. Coinbase does not support 4h"),
    count: z.number().int().min(10).max(280).optional().describe("Number of closed candles to analyse (default 90)"),
    tolerance: z.number().min(0).max(10).optional().describe("Touch and break threshold as a percentage of the trend line price (default 0.5)"),
    market: z.enum(["spot", "perp"]).optional().describe("Optional market type; defaults to Hyperliquid perpetuals and Spot on other exchanges"),
    limit: z.number().int().min(1).max(50).optional().describe("Maximum trend line events returned, newest first (default 10)"),
    maxPatterns: z.number().int().min(1).max(50).optional().describe("Maximum trend lines returned per series, active lines first (default 10)"),
    includeSeries: z.boolean().optional().describe("Include OHLC candles (default false)"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async (input) => {
    try {
      const result = await getCrossExchangeTrendLines(input);
      return result.succeeded === 0 ? { isError: true as const, ...jsonResult(result) } : jsonResult(result);
    } catch (err) {
      return errorResult("Trend lines calculation failed: " + formatExchangeError(err));
    }
  },
);

server.tool(
  "get_liquidity_heatmap",
  "Sample public order books over time on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io (gate), Coinbase, Kraken and HTX. Returns cumulative depth, bid and ask imbalance, the largest resting price levels, and changes in liquidity between snapshots. Optionally returns depth chart and liquidity heatmap SVG files. Defaults to BTC and three snapshots on all 10 exchanges. No API key required.",
  {
    symbol: z.string().min(1).max(20).optional().describe("Base asset, e.g. BTC or ETH; default BTC. Also supports kPEPE"),
    exchanges: z.array(exchangeEnum).min(1).max(10).optional().describe("Exchanges to query; defaults to all 10"),
    range: z.number().gt(0).max(50).optional().describe("Percentage distance on each side of the midpoint; default 0.1"),
    samples: z.number().int().min(1).max(6).optional().describe("Number of order book snapshots; default 3"),
    intervalSeconds: z.number().int().min(1).max(5).optional().describe("Seconds to wait after each snapshot before the next; default 2"),
    bands: z.number().int().min(2).max(40).multipleOf(2).optional().describe("Even number of price bands, divided equally between bids and asks; default 10"),
    maxLevels: z.number().int().min(0).max(100).optional().describe("Maximum cumulative depth levels returned per side and exchange; default 5. Use 0 to omit individual levels. Totals and charts include all levels within range"),
    includeSeries: z.boolean().optional().describe("Include every liquidity band and its size in each snapshot; default false"),
    includeCharts: z.boolean().optional().describe("Attach SVG depth chart and liquidity heatmap as MCP resources; default false"),
    chartUnit: z.enum(["base", "quote"]).optional().describe("Depth chart unit: base asset (default) or quote currency"),
  },
  { ...READ_ONLY_NETWORK_ANNOTATIONS, idempotentHint: false },
  async (input, extra) => {
    try {
      const { includeCharts, chartUnit, ...options } = input;
      const { history, ...data } = await collectLiquidity(options, extra.signal);
      const result = { content: [{ type: "text" as const, text: JSON.stringify(data, (_key: string, value: unknown) => typeof value === "number" && Number.isFinite(value) ? Number(value.toPrecision(10)) : value) }] };
      if (data.succeeded === 0) return { isError: true as const, ...result };
      if (!includeCharts) return result;
      const charts = renderCollectedCharts(history, chartUnit ?? "base");
      if (!charts) return result;
      const asset = encodeURIComponent(data.symbol);
      return {
        content: [
          ...result.content,
          {
            type: "resource" as const,
            resource: { uri: "crypto-depth://liquidity/" + asset + "/depth.svg", mimeType: "image/svg+xml", text: charts.depth },
          },
          {
            type: "resource" as const,
            resource: { uri: "crypto-depth://liquidity/" + asset + "/heatmap.svg", mimeType: "image/svg+xml", text: charts.heatmap },
          },
        ],
      };
    } catch (err) {
      return errorResult("Liquidity heatmap failed: " + formatExchangeError(err));
    }
  },
);

server.tool(
  "get_liquidation_heatmap",
  "Group recorded long and short liquidations by time and price. Reads recent public history from Bitget, Gate.io and HTX by default. Optional Binance, Bybit and OKX WebSocket streams record live liquidations during the call. Hyperliquid reads liquidation fills for the supplied public wallets. Returns separate USDT and USDC heatmaps and optional SVG charts. No API key required.",
  {
    symbol: z.string().regex(/^[A-Za-z0-9]{1,20}$/).optional().describe("Base asset, e.g. BTC or ETH; default BTC"),
    exchanges: z.array(z.enum(exchanges)).min(1).max(7).optional().describe("Exchanges to query; defaults to bitget, gateio and htx, plus hyperliquid when hyperliquidWallets is set"),
    pages: z.number().int().min(1).max(5).optional().describe("History pages for Bitget, HTX and Hyperliquid; default 1"),
    hyperliquidWallets: z.array(z.string().regex(/^0x[0-9a-fA-F]{40}$/)).min(1).max(10).optional().describe("Public Hyperliquid wallet addresses. Includes liquidations of these wallets and liquidations where they were the counterparty"),
    seconds: z.number().int().min(1).max(30).optional().describe("Recording duration for Binance, Bybit and OKX; default 10 seconds"),
    minutes: z.number().int().min(1).max(43200).optional().describe("Time interval in minutes; chosen automatically by default"),
    priceStep: z.number().positive().optional().describe("Price interval; chosen automatically by default"),
    side: z.enum(["long", "short"]).optional().describe("Only include liquidated long positions or short positions"),
    minValue: z.number().min(0).optional().describe("Minimum value of each liquidation in its quote currency"),
    maxCells: z.number().int().min(0).max(500).optional().describe("Maximum cells returned per currency, largest values first; default 100. Charts and totals include all cells"),
    includeChart: z.boolean().optional().describe("Attach an SVG heatmap for each currency as an MCP resource; default false"),
  },
  { ...READ_ONLY_NETWORK_ANNOTATIONS, idempotentHint: false },
  async (input, extra) => {
    try {
      const { data, charts } = await getLiquidationHeatmap(input, extra.signal);
      const result = {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(data, (_key: string, value: unknown) =>
              typeof value === "number" && Number.isFinite(value) ? Number(value.toPrecision(10)) : value),
          },
        ],
      };
      if (data.succeeded === 0) return { isError: true as const, ...result };
      if (!charts.length) return result;
      return {
        content: [
          ...result.content,
          ...charts.map((chart) => ({
            type: "resource" as const,
            resource: {
              uri: "crypto-liquidations://" + encodeURIComponent(data.symbol) + "/" + chart.currency + ".svg",
              mimeType: "image/svg+xml",
              text: chart.svg,
            },
          })),
        ],
      };
    } catch (err) {
      return errorResult("Liquidation heatmap failed: " + formatExchangeError(err));
    }
  },
);

server.tool(
  "get_adx",
  "Calculate ADX, +DI and -DI from closed candles for one or more symbols across Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io (gate), Coinbase, Kraken and HTX. Sort by ADX, filter by strength or direction, and return recent crossovers. Defaults to BTC 1h on all 10 exchanges. Public data, no API key required.",
  {
    symbols: z.array(z.string().min(1).max(50)).min(1).max(10).optional().describe("Assets or exchange symbols; default [BTC]. At most 50 symbol and exchange combinations"),
    exchanges: z.array(exchangeEnum).min(1).max(10).optional().describe("Exchanges to query; defaults to all 10"),
    interval: z.enum(KLINE_INTERVALS).optional().describe("Candle interval; default 1h. Coinbase does not support 4h"),
    limit: z.number().int().min(10).max(299).optional().describe("Number of closed candles per exchange; default 250"),
    market: z.enum(["spot", "perp"]).optional().describe("Optional market type; defaults to Hyperliquid perpetuals and Spot on other exchanges"),
    period: z.number().int().min(2).max(100).optional().describe("ADX period; default 14"),
    threshold: z.number().min(1).max(100).optional().describe("ADX threshold for a strong trend; default 25"),
    minAdx: z.number().min(0).max(100).optional().describe("Return only markets whose latest ADX is at least this value"),
    direction: z.enum(["up", "down", "neutral"]).optional().describe("Filter by the relative values of +DI and -DI"),
    history: z.number().int().min(0).max(100).optional().describe("Number of recent historical rows to include; default 0"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async (input) => {
    try {
      const result = await getAdx(input);
      return result.succeeded === 0 ? { isError: true as const, ...jsonResult(result) } : jsonResult(result);
    } catch (err) {
      return errorResult("ADX calculation failed: " + formatExchangeError(err));
    }
  },
);


server.tool(
  "get_market_structure",
  "Detect crypto market structure from closed candles across Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io (gate), Coinbase, Kraken and HTX. Returns swing highs and lows, break of structure (BOS), change of character (CHoCH), liquidity sweeps, equal highs and lows, and premium or discount ranges. Compare up to four timeframes. Defaults to BTC 1h on all 10 exchanges. Public data, no API key required.",
  {
    symbols: z.array(z.string().min(1).max(50)).min(1).max(10).optional().describe("Assets or exchange symbols; default [BTC]. At most 50 symbol, exchange and interval combinations"),
    exchanges: z.array(exchangeEnum).min(1).max(10).optional().describe("Exchanges to query; defaults to all 10"),
    intervals: z.array(z.enum(KLINE_INTERVALS)).min(1).max(4).optional().describe("Candle intervals; default [1h]. Coinbase does not support 4h"),
    limit: z.number().int().min(10).max(299).optional().describe("Number of closed candles per market and interval; default 250"),
    market: z.enum(["spot", "perp"]).optional().describe("Optional market type; defaults to Hyperliquid perpetuals and Spot on other exchanges"),
    swing: z.number().int().min(1).max(20).optional().describe("Candles on each side used to confirm a swing point; default 3"),
    breakBuffer: z.number().min(0).max(5).optional().describe("Percentage beyond a swing level required for a closing break; default 0"),
    tolerance: z.number().min(0).max(5).optional().describe("Percentage tolerance for equal highs and equal lows; default 0.2"),
    trend: z.enum(["bullish", "bearish", "undetermined"]).optional().describe("Return only markets with this structure"),
    eventType: z.enum(EVENT_TYPES).optional().describe("Return only markets containing this event, and only events of this type"),
    recentEvents: z.number().int().min(0).max(50).optional().describe("Number of recent events to return per market; default 10. Set above zero when filtering by eventType"),
  },
  READ_ONLY_NETWORK_ANNOTATIONS,
  async (input) => {
    try {
      const result = await getMarketStructure(input);
      return result.succeeded === 0 ? { isError: true as const, ...jsonResult(result) } : jsonResult(result);
    } catch (err) {
      return errorResult("Market structure calculation failed: " + formatExchangeError(err));
    }
  },
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("Fatal MCP server error:", err);
  process.exit(1);
});
