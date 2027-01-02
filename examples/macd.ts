// Run: npm run build && node examples/macd.ts BTC
// Public mainnet data only.
import { getCrossExchangeMacd } from "../dist/macd.js";

const result = await getCrossExchangeMacd({ symbol: process.argv[2] ?? "BTC" });
console.table(result.results.map((r) => ({
  exchange: r.exchange,
  close: r.latest.close,
  macd: r.latest.macd,
  signal: r.latest.signal,
  histogram: r.latest.histogram,
  macdVsSignal: r.latest.macdVsSignal,
  events: r.totalEvents,
  latest: r.events[0]?.type ?? "",
  confirmedAt: r.events[0]?.confirmedAt ?? ""
})));
if (result.errors.length) console.error(result.errors);
if (!result.results.length) process.exitCode = 1;
