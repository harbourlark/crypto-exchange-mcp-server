// Run: npm run build && node examples/fair-value-gaps.ts BTC
// Public mainnet data only.
import { getCrossExchangeFairValueGaps } from "../dist/fair-value-gaps.js";

const result = await getCrossExchangeFairValueGaps({ symbol: process.argv[2] ?? "BTC" });
console.table(result.results.map((r) => ({
  exchange: r.exchange,
  close: r.latest.close,
  bullish: r.nearestBullish?.price ?? "",
  bearish: r.nearestBearish?.price ?? "",
  zones: r.totalZones,
  latestEvent: r.events[0]?.type ?? ""
})));
if (result.errors.length) console.error(result.errors);
if (!result.results.length) process.exitCode = 1;
