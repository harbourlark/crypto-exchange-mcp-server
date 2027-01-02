// Run: npm run build && node examples/split-order.ts BTC buy 0.5
// Public mainnet data only; no orders are submitted.
import { estimateSplitOrder } from "../dist/split-order.js";

const symbol = process.argv[2] ?? "BTC";
const side = process.argv[3] ?? "buy";
if (side !== "buy" && side !== "sell") throw new Error("Side must be buy or sell");
const quantity = Number(process.argv[4] ?? "0.5");

const result = await estimateSplitOrder({ symbol, side, quantity, hyperliquidMarket: "spot" });
console.table(result.combined.allocations);
console.log({
  status: result.combined.status,
  averagePrice: result.combined.averagePrice,
  unfilled: result.combined.unfilled,
  bestSingleExchange: result.bestSingleExchange,
  improvementOverBestSingleBps: result.improvementOverBestSingleBps,
});
if (result.errors.length) console.error(result.errors);
if (!result.books.length) process.exitCode = 1;
