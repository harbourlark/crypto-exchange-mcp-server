/**
 * Recent public trades across all 10 exchanges through the Siebly SDKs.
 *
 * Run: npm run build && node examples/recent-trades.ts BTC
 * On Node.js 20, use node --experimental-strip-types examples/recent-trades.ts
 * Public mainnet data only; no API keys.
 */
import { fetchRecentTrades } from "../dist/trades.js";

const symbol = process.argv[2] ?? "BTC";
const result = await fetchRecentTrades(symbol, undefined, { limit: 50, includeTrades: false });

console.table(
  result.results.map((r) => ({
    exchange: r.exchange,
    market: r.market,
    trades: r.summary.count,
    last: r.summary.lastPrice,
    vwap: r.summary.vwap,
    buyVolume: r.summary.buyVolume,
    sellVolume: r.summary.sellVolume,
    volumeDelta: r.summary.volumeDelta,
  })),
);
console.log("Combined:", result.combined);
if (result.errors.length > 0) console.error("Errors:", result.errors);
if (result.succeeded === 0) process.exitCode = 1;
