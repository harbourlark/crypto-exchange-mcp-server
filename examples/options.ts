/**
 * Compare options across Bybit, OKX and Gate.io through the Siebly SDKs.
 * Run: npm run build && node examples/options.ts BTC
 * On Node.js 20, use node --experimental-strip-types examples/options.ts
 */
import { compareOptions } from "../dist/options.js";

const result = await compareOptions({ symbol: process.argv[2] ?? "BTC", strikes: 3 });
console.table(result.comparisons.map((c) => ({
  expiry: c.expiry,
  type: c.type,
  strike: c.strike,
  impliedVolatilityRangePoints: c.impliedVolatilityRangePoints,
  lowestAskExchange: c.lowestAsk?.exchange ?? null,
  lowestAskUsd: c.lowestAsk?.priceUsd ?? null,
  highestBidExchange: c.highestBid?.exchange ?? null,
  highestBidUsd: c.highestBid?.priceUsd ?? null,
})));
if (result.errors.length > 0) console.error("Errors:", result.errors);
if (result.comparisons.length === 0) process.exitCode = 1;
