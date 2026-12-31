import test from "node:test";
import assert from "node:assert/strict";
import { inflateRawSync } from "node:zlib";
import {
  exportMarketSpreadsheet,
  type SpreadsheetSources,
} from "./spreadsheet.js";

test("spreadsheet export returns an Excel workbook with numeric candles and partial failures", async () => {
  const day = 86_400_000;
  const today = Math.floor(Date.now() / day) * day;
  const candle = (offset: number, close: number) => ({
    openTimeMs: today + offset * day,
    openTime: new Date(today + offset * day).toISOString(),
    open: 100,
    high: 130,
    low: 90,
    close,
    volume: 5,
  });
  const sources: SpreadsheetSources = {
    candles: async (exchange, symbol, interval) => {
      if (exchange === "binance") throw new Error("Unavailable & offline");
      return {
        exchange,
        symbol,
        interval,
        market: "perp",
        count: 2,
        latencyMs: 1,
        candles: [candle(-1, 110), candle(0, 120)],
      };
    },
    funding: async () => [],
    openInterest: async () => [],
  };
  const result = await exportMarketSpreadsheet(
    { symbols: ["BTC"], exchanges: ["hyperliquid", "binance"] },
    sources,
  );
  assert.ok(result.data);
  assert.deepEqual(result.exchangesWithCandles, ["hyperliquid"]);
  assert.equal(result.sheets.find((s) => s.name === "Candles")?.rows, 1);
  assert.ok(
    result.issues.some(
      (i) => i.exchange === "binance" && i.message.includes("Unavailable"),
    ),
  );
  const files = new Map<string, string>();
  const data = result.data;
  let offset = 0;
  while (data.readUInt32LE(offset) === 0x04034b50) {
    const size = data.readUInt32LE(offset + 18);
    const nameLength = data.readUInt16LE(offset + 26);
    const extraLength = data.readUInt16LE(offset + 28);
    const name = data
      .subarray(offset + 30, offset + 30 + nameLength)
      .toString();
    const start = offset + 30 + nameLength + extraLength;
    files.set(
      name,
      inflateRawSync(data.subarray(start, start + size)).toString(),
    );
    offset = start + size;
  }
  assert.match(files.get("xl/workbook.xml") ?? "", /Open interest/);
  assert.match(files.get("xl/worksheets/sheet2.xml") ?? "", /<v>110<\/v>/);
  assert.doesNotMatch(
    files.get("xl/worksheets/sheet2.xml") ?? "",
    /<v>120<\/v>/,
  );
  assert.match(
    files.get("xl/worksheets/sheet5.xml") ?? "",
    /Unavailable &amp; offline/,
  );

  const empty = await exportMarketSpreadsheet(
    { symbols: ["BTC"], exchanges: ["binance"], includeDerivatives: false },
    sources,
  );
  assert.equal(empty.data, null);
});
