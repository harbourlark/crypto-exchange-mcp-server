// Run: npm run build && node examples/golden-cross.ts BTC
// Public mainnet data only.
import { getCrossExchangeGoldenCross } from "../dist/golden-cross.js";

const result = await getCrossExchangeGoldenCross({ symbol: process.argv[2] ?? "BTC" });
console.table(result.results.map((r) => ({
  exchange: r.exchange,
  close: r.latest.close,
  fast: r.latest.fast,
  slow: r.latest.slow,
  fastIs: r.latest.fastIs,
  crossovers: r.totalCrossovers,
  latest: r.crossovers[0]?.type ?? "",
  confirmedAt: r.crossovers[0]?.confirmedAt ?? ""
})));
if (result.errors.length) console.error(result.errors);
if (!result.results.length) process.exitCode = 1;
