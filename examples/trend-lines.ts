// Run: npm run build && node examples/trend-lines.ts BTC
// Public mainnet data only.
import { getCrossExchangeTrendLines } from "../dist/trend-lines.js";

const result = await getCrossExchangeTrendLines({
  symbol: process.argv[2] ?? "BTC",
});
console.table(
  result.results.map((r) => ({
    exchange: r.exchange,
    close: r.latest.close,
    risingTrendLine: r.latestRisingTrendLine?.trendPrice ?? "",
    fallingTrendLine: r.latestFallingTrendLine?.trendPrice ?? "",
    trendLines: r.totalPatterns,
    latestEvent: r.events[0]?.type ?? "",
  })),
);
if (result.errors.length) console.error(result.errors);
if (!result.results.length) process.exitCode = 1;
