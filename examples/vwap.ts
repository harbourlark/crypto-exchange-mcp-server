// Run: npm run build && node examples/vwap.ts BTC
// Public mainnet data only.
import { getCrossExchangeVwap } from "../dist/vwap.js";

const result = await getCrossExchangeVwap({ symbol: process.argv[2] ?? "BTC", modes: ["daily", "weekly"] });
console.table(result.results.flatMap((r) => r.values.map((v) => ({
  exchange: r.exchange,
  mode: v.mode,
  close: v.latest.close,
  vwap: v.latest.vwap,
  distancePercent: v.latest.distancePercent,
  partial: v.partial,
}))));
if (result.errors.length) console.error(result.errors);
if (!result.results.length) process.exitCode = 1;
