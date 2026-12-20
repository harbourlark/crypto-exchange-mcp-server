#!/usr/bin/env node
/**
 * Live MCP stdio client demo and smoke check for crypto-exchange-mcp-server.
 * Spawns dist/index.js over stdio JSON-RPC and calls all 4 tools against live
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
    if (names.length !== 4) {
      throw new Error(`Expected 4 tools, got ${names.length}: ${names.join(", ")}`);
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

    console.log("All live MCP stdio smoke checks passed.");
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error("Smoke check failed:", err);
  process.exit(1);
});
