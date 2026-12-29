/**
 * Technical indicators across all 10 exchanges through the Siebly SDKs.
 *
 * Run: npm run build && node examples/technical-indicators.ts BTC
 * On Node.js 20, use node --experimental-strip-types examples/technical-indicators.ts
 * Public mainnet data only; no API keys.
 */
import { fetchTechnicalIndicators } from "../dist/indicators.js";

const symbol = process.argv[2] ?? "BTC";
const result = await fetchTechnicalIndicators(symbol, undefined, {
  indicators: ["sma", "ema", "rsi", "atr", "volatility"],
});

console.table(
  result.results.map((r) => ({
    exchange: r.exchange,
    market: r.market,
    close: r.summary.close,
    ...r.indicators,
  })),
);
if (result.errors.length > 0) console.error("Errors:", result.errors);
if (result.succeeded === 0) process.exitCode = 1;
