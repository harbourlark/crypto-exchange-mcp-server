// Run: npm run build && node examples/ichimoku.ts BTC
// Public mainnet data only.
import { getIchimoku } from "../dist/ichimoku.js";

const result = await getIchimoku({ symbol: process.argv[2] ?? "BTC", interval: "1h" });
console.table(result.results.map((r) => ({
  exchange: r.exchange,
  close: r.latest.close,
  conversion: r.latest.conversion,
  base: r.latest.base,
  cloudBottom: r.latest.cloud.bottom,
  cloudTop: r.latest.cloud.top,
  position: r.latest.pricePosition,
  alignment: r.latest.alignment,
})));
if (result.errors.length) console.error(result.errors);
if (!result.results.length) process.exitCode = 1;
