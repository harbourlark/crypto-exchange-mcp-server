#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  EXCHANGE_DESCRIPTORS,
  fetchExchangeOrderBook,
  fetchHyperliquidPerps,
  normalizeBase,
} from "./exchanges.js";
import { bookToQuote, summarizeDepth } from "./metrics.js";
import { ALL_EXCHANGES, type ExchangeId } from "./types.js";

const exchangeEnum = z.enum(ALL_EXCHANGES);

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

const server = new McpServer({
  name: "crypto-exchange-mcp-server",
  version: "0.1.0",
});

server.tool(
  "list_exchanges",
  "List all 10 supported crypto exchanges (Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken, HTX) and their available read-only tools.",
  {},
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
  async ({ symbol, exchanges }) => {
    const base = normalizeBase(symbol);
    const targets: readonly ExchangeId[] =
      exchanges && exchanges.length > 0 ? exchanges : ALL_EXCHANGES;

    const settled = await Promise.allSettled(
      targets.map((ex) => fetchExchangeOrderBook(ex, base, 20)),
    );

    const quotes = [];
    const errors: { exchange: ExchangeId; error: string }[] = [];

    for (let i = 0; i < settled.length; i++) {
      const outcome = settled[i];
      const ex = targets[i];
      if (outcome.status === "fulfilled") {
        quotes.push(bookToQuote(outcome.value));
      } else {
        errors.push({
          exchange: ex,
          error:
            outcome.reason instanceof Error
              ? outcome.reason.message
              : String(outcome.reason),
        });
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
  async ({ symbol, notionalUsd = 25_000, bandBps = 10, exchanges }) => {
    const base = normalizeBase(symbol);
    const targets: readonly ExchangeId[] =
      exchanges && exchanges.length > 0 ? exchanges : ALL_EXCHANGES;

    const settled = await Promise.allSettled(
      targets.map((ex) => fetchExchangeOrderBook(ex, base, 100)),
    );

    const summaries = [];
    const errors: { exchange: ExchangeId; error: string }[] = [];

    for (let i = 0; i < settled.length; i++) {
      const outcome = settled[i];
      const ex = targets[i];
      if (outcome.status === "fulfilled") {
        summaries.push(summarizeDepth(outcome.value, bandBps, notionalUsd));
      } else {
        errors.push({
          exchange: ex,
          error:
            outcome.reason instanceof Error
              ? outcome.reason.message
              : String(outcome.reason),
        });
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
  async ({ coins, limit = 15 }) => {
    try {
      const markets = await fetchHyperliquidPerps(coins, limit);
      return jsonResult({
        exchange: "hyperliquid",
        count: markets.length,
        markets,
      });
    } catch (err) {
      return errorResult(
        `Hyperliquid request failed: ${err instanceof Error ? err.message : String(err)}`,
      );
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
