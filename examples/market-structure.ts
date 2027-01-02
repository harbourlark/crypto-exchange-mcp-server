// Run: npm run build && node examples/market-structure.ts BTC ETH
// Public mainnet data only.
import { getMarketStructure } from "../dist/market-structure.js";

const args = process.argv.slice(2);
const result = await getMarketStructure({
  symbols: args.length ? args : ["BTC"],
  exchanges: ["hyperliquid", "binance"],
  intervals: ["1h", "4h", "1d"],
});
console.table(result.results.map((r) => ({
  exchange: r.exchange,
  symbol: r.symbol,
  interval: r.interval,
  close: r.close,
  trend: r.trend,
  lastEvent: r.events[r.events.length - 1]?.type ?? "",
  range: r.range?.position ?? "",
})));
if (result.errors.length) console.error(result.errors);
if (!result.results.length) process.exitCode = 1;
