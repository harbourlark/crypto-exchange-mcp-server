// Run: npm run build && node examples/head-and-shoulders.ts BTC
// Public mainnet data only.
import { getCrossExchangeHeadAndShoulders } from "../dist/head-and-shoulders.js";

const result = await getCrossExchangeHeadAndShoulders({
  symbol: process.argv[2] ?? "BTC",
});
console.table(
  result.results.map((r) => ({
    exchange: r.exchange,
    close: r.latest.close,
    inverse: r.latestInverse?.neckline ?? "",
    headAndShoulders: r.latestHeadAndShoulders?.neckline ?? "",
    patterns: r.totalPatterns,
    latestEvent: r.events[0]?.type ?? "",
  })),
);
if (result.errors.length) console.error(result.errors);
if (!result.results.length) process.exitCode = 1;
