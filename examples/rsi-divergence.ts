// Run: npm run build && node examples/rsi-divergence.ts BTC
// Public mainnet data only.
import { getCrossExchangeRsiDivergence } from "../dist/rsi-divergence.js";

const result = await getCrossExchangeRsiDivergence({ symbol: process.argv[2] ?? "BTC" });
console.table(result.results.map((r) => ({
  exchange: r.exchange,
  close: r.latest.close,
  rsi: r.latest.rsi,
  divergences: r.totalDivergences,
  latest: r.divergences[0]?.type ?? "",
  confirmedAt: r.divergences[0]?.confirmedAt ?? ""
})));
if (result.errors.length) console.error(result.errors);
if (!result.results.length) process.exitCode = 1;
