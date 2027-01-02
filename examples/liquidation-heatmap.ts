// Run: npm run build && node examples/liquidation-heatmap.ts BTC
// Optional: append a new output prefix to save SVG charts, e.g. ./btc-liquidations
import { writeFile } from "node:fs/promises";
import { getLiquidationHeatmap } from "../dist/liquidation-heatmap.js";

const { data, charts } = await getLiquidationHeatmap({
  symbol: process.argv[2] ?? "BTC",
  includeChart: Boolean(process.argv[3]),
});
console.table(data.sources);
for (const heatmap of data.heatmaps) {
  console.log(data.symbol, heatmap.currency, heatmap.records, heatmap.total);
  console.table(heatmap.cells.slice(0, 10));
}
const prefix = process.argv[3];
if (prefix) {
  for (const chart of charts)
    await writeFile(prefix + "-" + chart.currency + ".svg", chart.svg, { flag: "wx" });
}
if (!data.succeeded) process.exitCode = 1;
