/**
 * Hyperliquid spot and HIP-3 symbols through the MCP tools.
 *
 * Starts the built server over stdio, then asks for order books, candles,
 * funding, open interest and perpetual snapshots using mixed-case perpetuals
 * (KPEPE), spot pairs (PURR/USDC, HYPE/USDC) and HIP-3 builder DEX markets
 * (xyz:TSLA, XYZ:NVDA). Also shows the dry-run order preview pricing those
 * markets and readable errors for unknown symbols on all 10 exchanges.
 *
 * Run: npm run build && npx tsx examples/hyperliquid-symbols.ts
 * Public mainnet data only; no API keys and no orders.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverEntry = path.resolve(here, "..", "dist", "index.js");

interface ToolText {
  content?: { type: string; text?: string }[];
  isError?: boolean;
}

function parse<T>(result: unknown, tool: string): T {
  const text = (result as ToolText).content?.find((c) => c.type === "text")?.text;
  if (typeof text !== "string") throw new Error(tool + " returned no text");
  if ((result as ToolText).isError) throw new Error(tool + " failed: " + text);
  return JSON.parse(text) as T;
}

interface BookResult {
  succeeded: number;
  symbol: string;
  books: { exchange: string; market: string; bestBid: number | null; bestAsk: number | null }[];
  errors: { exchange: string; error: string }[];
}

interface KlineToolResult {
  results: { exchange: string; market: string; symbol: string; candles: { close: number }[] }[];
  errors: { exchange: string; error: string }[];
}

interface PerpsResult {
  count: number;
  markets: { coin: string; dex?: string; midPrice: number | null; fundingRateAnnualisedPct: number }[];
  spotCoins?: string[];
  unknownCoins?: string[];
}

interface FundingResult {
  rates: { exchange: string; symbol: string; annualisedAprPct: number }[];
  spreads: { symbol: string; aprSpreadPct: number }[];
}

interface PreviewResult {
  market: string;
  intent: { symbol: string };
  decision: string;
  referencePrice: number;
  checks: { rule: string; passed: boolean }[];
}

async function connect(preview: boolean): Promise<Client> {
  const client = new Client({ name: "hyperliquid-symbols-example", version: "1.0.0" });
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  if (preview) env.MCP_ENABLE_TESTNET_PREVIEW = "true";
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [serverEntry], env }));
  return client;
}

async function main(): Promise<void> {
  const client = await connect(false);
  try {
    console.log("Order books on Hyperliquid (symbol as typed -> market)");
    for (const symbol of ["KPEPE", "PURR/USDC", "HYPE/USDC", "xyz:TSLA", "XYZ:NVDA"]) {
      const r = parse<BookResult>(
        await client.callTool({ name: "get_orderbook", arguments: { symbol, depth: 1, exchanges: ["hyperliquid"] } }),
        "get_orderbook",
      );
      const b = r.books[0];
      console.log("  " + symbol.padEnd(10) + " -> " + (b ? b.market + "  bid " + b.bestBid + "  ask " + b.bestAsk : "error " + r.errors[0]?.error));
    }

    console.log("\nSame symbols across all 10 exchanges");
    for (const symbol of ["HYPE/USDC", "xyz:TSLA"]) {
      const r = parse<BookResult>(
        await client.callTool({ name: "get_cross_exchange_quotes", arguments: { symbol } }),
        "get_cross_exchange_quotes",
      );
      console.log("  " + symbol + ": " + r.succeeded + " of 10 exchanges quoted");
      for (const e of r.errors.slice(0, 2)) console.log("    " + e.exchange + ": " + e.error);
      if (r.errors.length > 2) console.log("    ... " + (r.errors.length - 2) + " more with the same reason");
    }

    console.log("\nCandles (1h, last close)");
    for (const symbol of ["KPEPE", "HYPE/USDC", "xyz:TSLA"]) {
      const r = parse<KlineToolResult>(
        await client.callTool({ name: "get_klines", arguments: { symbol, interval: "1h", limit: 3, exchanges: ["hyperliquid"] } }),
        "get_klines",
      );
      const k = r.results[0];
      console.log("  " + symbol.padEnd(10) + " -> " + (k ? k.symbol + " (" + k.market + ") close " + k.candles.at(-1)?.close : "error " + r.errors[0]?.error));
    }

    const perps = parse<PerpsResult>(
      await client.callTool({ name: "get_hyperliquid_perps", arguments: { limit: 100 } }),
      "get_hyperliquid_perps",
    );
    const hip3 = perps.markets.filter((m) => m.dex).length;
    console.log("\nget_hyperliquid_perps top 100 by 24h volume: " + perps.count + " markets, " + hip3 + " of them HIP-3");
    console.log("  HIP-3 in the top 100: " + perps.markets.filter((m) => m.dex).slice(0, 6).map((m) => m.coin).join(", "));

    const picked = parse<PerpsResult>(
      await client.callTool({ name: "get_hyperliquid_perps", arguments: { coins: ["KPEPE", "XYZ:NVDA", "PURR/USDC", "NOPE"] } }),
      "get_hyperliquid_perps",
    );
    console.log("  coins [KPEPE, XYZ:NVDA, PURR/USDC, NOPE] -> " + picked.markets.map((m) => m.coin + " mid " + m.midPrice).join(", ")
      + "; spotCoins " + JSON.stringify(picked.spotCoins ?? []) + "; unknownCoins " + JSON.stringify(picked.unknownCoins ?? []));

    const funding = parse<FundingResult>(
      await client.callTool({ name: "get_funding_rates", arguments: { symbols: ["KPEPE", "xyz:TSLA"] } }),
      "get_funding_rates",
    );
    console.log("\nFunding for KPEPE and xyz:TSLA:");
    for (const r of funding.rates) console.log("  " + r.exchange.padEnd(11) + " " + r.symbol.padEnd(9) + " " + r.annualisedAprPct + "% APR");

    const unknown = parse<BookResult>(
      await client.callTool({ name: "get_orderbook", arguments: { symbol: "NOTACOIN", depth: 1 } }),
      "get_orderbook",
    );
    console.log("\nUnknown symbol NOTACOIN on each exchange:");
    for (const e of unknown.errors) console.log("  " + e.exchange.padEnd(11) + " " + e.error);
  } finally {
    await client.close();
  }

  const previewClient = await connect(true);
  try {
    console.log("\nDry-run order previews (MCP_ENABLE_TESTNET_PREVIEW=true, nothing is submitted)");
    for (const symbol of ["KPEPE", "PURR/USDC", "xyz:NVDA"]) {
      const r = parse<PreviewResult>(
        await previewClient.callTool({
          name: "preview_testnet_order",
          arguments: {
            exchange: "hyperliquid",
            symbol,
            side: "buy",
            quantity: symbol === "KPEPE" ? 100000 : 1,
            allowedSymbols: ["KPEPE", "PURR/USDC", "xyz:NVDA"],
            maxOrderNotionalUsd: 1000,
          },
        }),
        "preview_testnet_order",
      );
      const failed = r.checks.filter((c) => !c.passed).map((c) => c.rule);
      console.log("  " + symbol.padEnd(10) + " -> " + r.market + " priced at " + r.referencePrice + ": " + r.decision + (failed.length ? " (" + failed.join(", ") + ")" : ""));
    }
  } finally {
    await previewClient.close();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
