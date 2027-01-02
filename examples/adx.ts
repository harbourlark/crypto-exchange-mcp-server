// Run: npm run build && node examples/adx.ts BTC ETH SOL
// Public mainnet data only.
import { getAdx } from "../dist/adx.js";

const args = process.argv.slice(2);
const result = await getAdx({ symbols: args.length ? args : ["BTC"], interval: "1h" });
console.table(result.results.map((r) => ({
  exchange: r.exchange,
  symbol: r.symbol,
  close: r.latest.close,
  adx: Number(r.latest.adx.toFixed(2)),
  plusDi: Number(r.latest.plusDi.toFixed(2)),
  minusDi: Number(r.latest.minusDi.toFixed(2)),
  direction: r.latest.direction,
  strength: r.latest.strength,
})));
if (result.errors.length) console.error(result.errors);
if (!result.results.length) process.exitCode = 1;
