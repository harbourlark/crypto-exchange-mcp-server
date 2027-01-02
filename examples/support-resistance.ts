// Run: npm run build && node examples/support-resistance.ts BTC
// Public mainnet data only.
import { getCrossExchangeSupportResistance } from "../dist/support-resistance.js";

const result = await getCrossExchangeSupportResistance({ symbol: process.argv[2] ?? "BTC" });
console.table(result.results.map((r) => ({
  exchange: r.exchange,
  close: r.latest.close,
  support: r.nearestSupport?.price ?? "",
  resistance: r.nearestResistance?.price ?? "",
  pivot: r.classicPivots?.pivot ?? "",
  zones: r.totalZones,
  latestEvent: r.events[0]?.type ?? ""
})));
if (result.errors.length) console.error(result.errors);
if (!result.results.length) process.exitCode = 1;
