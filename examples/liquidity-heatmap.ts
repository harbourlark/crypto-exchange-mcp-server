// Run: npm run build && node examples/liquidity-heatmap.ts BTC
// Optional: append a new output prefix to save SVG charts, e.g. ./btc-charts
import { writeFile } from "node:fs/promises";
import { collectLiquidity, renderCollectedCharts } from "../dist/liquidity-heatmap.js";

const { history, ...result } = await collectLiquidity({
  symbol: process.argv[2] ?? "BTC",
});
const final = new Map(result.depth.map((chart) => [chart.exchange, chart]));
console.table(
  result.results.map((r) => ({
    exchange: r.exchange,
    snapshots: r.successfulSnapshots,
    mid: final.get(r.exchange)?.mid ?? r.finalMid,
    firstBidSize: r.timeline[0]?.bidSize,
    lastBidSize: r.timeline.at(-1)?.bidSize,
    firstAskSize: r.timeline[0]?.askSize,
    lastAskSize: r.timeline.at(-1)?.askSize,
    imbalance: final.get(r.exchange)?.imbalance,
  })),
);
const prefix = process.argv[3];
if (prefix) {
  const charts = renderCollectedCharts(history);
  if (charts) {
    await writeFile(prefix + "-depth.svg", charts.depth, { flag: "wx" });
    await writeFile(prefix + "-heatmap.svg", charts.heatmap, { flag: "wx" });
  }
}
if (result.failures.length) console.error(result.failures);
if (!result.results.length) process.exitCode = 1;
