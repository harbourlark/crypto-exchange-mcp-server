#!/usr/bin/env node
/**
 * Live MCP stdio client demo and smoke check for crypto-exchange-mcp-server.
 * Spawns dist/index.js over stdio JSON-RPC and calls all 21 tools against live
 * public mainnet endpoints (zero API keys required).
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverEntry = path.resolve(__dirname, "..", "dist", "index.js");

function parseJsonToolResult(result, toolName) {
  if (result.isError) {
    throw new Error(`${toolName} returned isError: ${JSON.stringify(result.content)}`);
  }
  const textBlock = result.content?.find((c) => c.type === "text");
  if (!textBlock || typeof textBlock.text !== "string") {
    throw new Error(`${toolName} returned no text content`);
  }
  return JSON.parse(textBlock.text);
}

async function main() {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverEntry],
  });

  const client = new Client({
    name: "crypto-exchange-mcp-smoke",
    version: "0.1.0",
  });

  await client.connect(transport);

  try {
    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name);
    if (names.length !== 21) {
      throw new Error(`Expected 21 tools, got ${names.length}: ${names.join(", ")}`);
    }
    console.log(`[PASS] listTools: ${names.length} tools (${names.join(", ")})`);

    const exchanges = parseJsonToolResult(
      await client.callTool({ name: "list_exchanges", arguments: {} }),
      "list_exchanges",
    );
    if (exchanges.count !== 10) {
      throw new Error(`Expected 10 exchanges, got ${exchanges.count}`);
    }
    console.log(`[PASS] list_exchanges: ${exchanges.count} exchanges registered`);

    const quotes = parseJsonToolResult(
      await client.callTool({
        name: "get_cross_exchange_quotes",
        arguments: { symbol: "BTC" },
      }),
      "get_cross_exchange_quotes",
    );
    if (quotes.succeeded < 8) {
      throw new Error(
        `Expected at least 8 exchanges to succeed for BTC, got ${quotes.succeeded} (errors: ${JSON.stringify(quotes.errors)})`,
      );
    }
    const lowest = quotes.quotes[0];
    const highest = quotes.quotes[quotes.quotes.length - 1];
    console.log(
      `[PASS] get_cross_exchange_quotes (BTC): ${quotes.succeeded}/${quotes.requestedExchanges} ok, spread=${quotes.crossExchangeSpreadBps} bps (low ${lowest.exchange} ${lowest.midPrice}, high ${highest.exchange} ${highest.midPrice})`,
    );

    const depth = parseJsonToolResult(
      await client.callTool({
        name: "compare_orderbook_depth",
        arguments: {
          symbol: "ETH",
          notionalUsd: 25000,
          bandBps: 10,
          exchanges: ["hyperliquid", "binance", "okx", "coinbase", "kraken"],
        },
      }),
      "compare_orderbook_depth",
    );
    if (depth.succeeded < 4) {
      throw new Error(`Expected at least 4 venues for ETH depth, got ${depth.succeeded}`);
    }
    const deepest = depth.summaries[0];
    console.log(
      `[PASS] compare_orderbook_depth (ETH, 10 bps, $25k): ${depth.succeeded}/5 ok, deepest=${deepest.exchange} (bid $${Math.round(deepest.bidDepthWithinBpsUsd).toLocaleString()} / ask $${Math.round(deepest.askDepthWithinBpsUsd).toLocaleString()})`,
    );

    const perps = parseJsonToolResult(
      await client.callTool({
        name: "get_hyperliquid_perps",
        arguments: { coins: ["BTC", "ETH", "SOL", "HYPE"] },
      }),
      "get_hyperliquid_perps",
    );
    if (perps.count !== 4) {
      throw new Error(`Expected 4 Hyperliquid perps, got ${perps.count}`);
    }
    const summary = perps.markets
      .map((m) => `${m.coin}=${m.midPrice}`)
      .join(", ");
    console.log(`[PASS] get_hyperliquid_perps: ${summary}`);

    const book = parseJsonToolResult(
      await client.callTool({ name: "get_orderbook", arguments: { symbol: "BTC", depth: 5, exchanges: ["binance", "hyperliquid", "kraken"] } }),
      "get_orderbook",
    );
    if (book.succeeded < 3 || book.books.some((b) => b.bids.length !== 5)) {
      throw new Error("get_orderbook unexpected result: " + JSON.stringify(book.errors));
    }
    console.log("[PASS] get_orderbook (BTC, 5 levels): " + book.succeeded + "/3 venues");

    const kl = parseJsonToolResult(
      await client.callTool({ name: "get_klines", arguments: { symbol: "BTC", interval: "1h", limit: 5 } }),
      "get_klines",
    );
    if (kl.succeeded < 9) {
      throw new Error("Expected candles from at least 9 venues, got " + kl.succeeded + ": " + JSON.stringify(kl.errors));
    }
    console.log("[PASS] get_klines (BTC, 1h, 5): " + kl.succeeded + "/10 venues");

    const fr = parseJsonToolResult(
      await client.callTool({ name: "get_funding_rates", arguments: { symbols: ["BTC", "ETH"] } }),
      "get_funding_rates",
    );
    const frVenues = new Set(fr.rates.map((r) => r.exchange)).size;
    if (frVenues < 9) {
      throw new Error("Expected funding from at least 9 venues, got " + frVenues + ": " + JSON.stringify(fr.errors));
    }
    console.log("[PASS] get_funding_rates (BTC, ETH): " + fr.count + " rows across " + frVenues + " venues, " + fr.spreads.length + " spreads");

    const oi = parseJsonToolResult(
      await client.callTool({ name: "get_open_interest", arguments: { symbols: ["BTC"] } }),
      "get_open_interest",
    );
    const oiVenues = new Set(oi.openInterest.map((r) => r.exchange)).size;
    if (oiVenues < 9) {
      throw new Error("Expected open interest from at least 9 venues, got " + oiVenues + ": " + JSON.stringify(oi.errors));
    }
    console.log("[PASS] get_open_interest (BTC): " + oi.count + " rows across " + oiVenues + " venues");

    const trades = parseJsonToolResult(
      await client.callTool({ name: "get_recent_trades", arguments: { symbol: "BTC", limit: 5 } }),
      "get_recent_trades",
    );
    if (trades.succeeded < 9 || trades.results.some((r) => r.trades.length === 0 || r.trades.length > 5 || !(r.summary.vwap > 0))) {
      throw new Error("get_recent_trades unexpected result: " + JSON.stringify({ succeeded: trades.succeeded, errors: trades.errors }));
    }
    console.log("[PASS] get_recent_trades (BTC, 5): " + trades.succeeded + "/10 venues, combined VWAP " + trades.combined.vwap);

    const indicators = parseJsonToolResult(
      await client.callTool({ name: "get_technical_indicators", arguments: { symbol: "BTC", indicators: ["sma", "rsi", "macd"] } }),
      "get_technical_indicators",
    );
    if (indicators.succeeded < 9 || indicators.results.some((r) => !(r.indicators.sma > 0) || r.indicators.rsi === null || r.indicators.macd === null)) {
      throw new Error("get_technical_indicators unexpected result: " + JSON.stringify({ succeeded: indicators.succeeded, errors: indicators.errors }));
    }
    console.log("[PASS] get_technical_indicators (BTC, 1h): " + indicators.succeeded + "/10 venues");

    const tradingPairs = parseJsonToolResult(await client.callTool({ name: "find_trading_pairs", arguments: { base: "BTC", marketType: "spot" } }), "find_trading_pairs");
    if (tradingPairs.succeeded < 2 || !tradingPairs.pairs.length) throw new Error("find_trading_pairs unexpected result: " + JSON.stringify(tradingPairs.errors));
    console.log("[PASS] find_trading_pairs (BTC): " + tradingPairs.succeeded + "/10 venues");

    for (const name of ["get_options_expiries", "get_options_chain", "compare_options"]) {
      const args = name === "get_options_expiries" ? { symbol: "BTC", expiry: "nearest" } : { symbol: "BTC", strikes: 1 };
      const options = parseJsonToolResult(await client.callTool({ name, arguments: args }), name);
      if (options.succeeded < 2) throw new Error(name + " unexpected result: " + JSON.stringify(options.errors));
      console.log("[PASS] " + name + " (BTC): " + options.succeeded + "/3 venues");
    }

    const exchangesForAnalysis = ["hyperliquid", "binance", "coinbase"];
    for (const [name, args] of [
      ["compare_asset_performance", { symbols: ["BTC", "ETH"], exchanges: exchangesForAnalysis, limit: 20 }],
      ["get_volume_profile", { symbol: "BTC", exchanges: exchangesForAnalysis, limit: 20, bins: 10 }],
      ["get_correlations", { symbols: ["ETH", "SOL"], benchmark: "BTC", exchanges: exchangesForAnalysis, limit: 20 }],
      ["get_candlestick_patterns", { symbol: "BTC", exchanges: exchangesForAnalysis, limit: 20 }],
    ]) {
      const analysis = parseJsonToolResult(await client.callTool({ name, arguments: args }), name);
      if (analysis.succeeded < 2) throw new Error(name + " unexpected result: " + JSON.stringify(analysis.errors));
      console.log("[PASS] " + name + ": " + analysis.succeeded + "/3 venues");
    }

    const status = parseJsonToolResult(await client.callTool({ name: "get_exchange_status", arguments: {} }), "get_exchange_status");
    if (status.succeeded < 2) throw new Error("get_exchange_status unexpected result: " + JSON.stringify(status.exchanges));
    console.log("[PASS] get_exchange_status: " + status.succeeded + "/" + status.exchanges.length + " venues");

    const spreadsheet = await client.callTool({
      name: "export_market_spreadsheet",
      arguments: { symbols: ["BTC"], exchanges: ["hyperliquid", "binance"], interval: "1d", limit: 3 },
    });
    if (spreadsheet.isError) throw new Error("export_market_spreadsheet failed: " + JSON.stringify(spreadsheet.content));
    const spreadsheetFile = spreadsheet.content.find((item) => item.type === "resource");
    if (!spreadsheetFile || Buffer.from(spreadsheetFile.resource.blob ?? "", "base64").subarray(0, 2).toString() !== "PK") {
      throw new Error("export_market_spreadsheet did not return an Excel workbook");
    }
    console.log("[PASS] export_market_spreadsheet");

    const preview = await client.callTool({
      name: "preview_testnet_order",
      arguments: { exchange: "binance", symbol: "BTC", side: "buy", quantity: 0.001 },
    });
    if (!preview.isError) {
      throw new Error("preview_testnet_order should be disabled without MCP_ENABLE_TESTNET_PREVIEW=true");
    }
    console.log("[PASS] preview_testnet_order: disabled by default (opt-in only)");

    console.log("All live MCP stdio smoke checks passed.");
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error("Smoke check failed:", err);
  process.exit(1);
});
