import { deflateRawSync } from "node:zlib";
import {
  INTERVAL_MS,
  fetchFundingRates,
  fetchKlines,
  fetchOpenInterest,
  type Candle,
  type KlineInterval,
  type MarketKind,
} from "./market-data.js";
import { formatExchangeError } from "./exchanges.js";
import { ALL_EXCHANGES, type ExchangeId } from "./types.js";

type Cell = string | number | boolean | null;
export interface Spreadsheet {
  name: string;
  rows: Cell[][];
}
export interface SpreadsheetInput {
  symbols: string[];
  exchanges?: ExchangeId[];
  interval?: KlineInterval;
  limit?: number;
  market?: MarketKind;
  includeDerivatives?: boolean;
}
export interface SpreadsheetSources {
  candles: typeof fetchKlines;
  funding: typeof fetchFundingRates;
  openInterest: typeof fetchOpenInterest;
}
interface ExportIssue {
  exchange: ExchangeId;
  symbol: string;
  data: string;
  message: string;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (const byte of data) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function xml(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function columnName(index: number): string {
  let n = index + 1;
  let result = "";
  while (n > 0) {
    n--;
    result = String.fromCharCode(65 + (n % 26)) + result;
    n = Math.floor(n / 26);
  }
  return result;
}

function zip(files: { name: string; content: string }[]): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, "utf8");
    const raw = Buffer.from(file.content, "utf8");
    const data = deflateRawSync(raw);
    const checksum = crc32(raw);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6);
    header.writeUInt16LE(8, 8);
    header.writeUInt16LE(33, 12);
    header.writeUInt32LE(checksum, 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(raw.length, 22);
    header.writeUInt16LE(name.length, 26);
    local.push(header, name, data);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt16LE(33, 14);
    entry.writeUInt32LE(checksum, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, name);
    offset += header.length + name.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

export function createWorkbook(sheets: Spreadsheet[]): Buffer {
  const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const rel =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const decl = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const files = [
    {
      name: "[Content_Types].xml",
      content:
        decl +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        sheets
          .map(
            (_, i) =>
              '<Override PartName="/xl/worksheets/sheet' +
              (i + 1) +
              '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
          )
          .join("") +
        "</Types>",
    },
    {
      name: "_rels/.rels",
      content:
        decl +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="' +
        rel +
        '/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    },
    {
      name: "xl/workbook.xml",
      content:
        decl +
        '<workbook xmlns="' +
        ns +
        '" xmlns:r="' +
        rel +
        '"><bookViews><workbookView/></bookViews><sheets>' +
        sheets
          .map(
            (s, i) =>
              '<sheet name="' +
              xml(s.name) +
              '" sheetId="' +
              (i + 1) +
              '" r:id="rId' +
              (i + 1) +
              '"/>',
          )
          .join("") +
        '</sheets><calcPr calcMode="auto" fullCalcOnLoad="1"/></workbook>',
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      content:
        decl +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        sheets
          .map(
            (_, i) =>
              '<Relationship Id="rId' +
              (i + 1) +
              '" Type="' +
              rel +
              '/worksheet" Target="worksheets/sheet' +
              (i + 1) +
              '.xml"/>',
          )
          .join("") +
        '<Relationship Id="rId' +
        (sheets.length + 1) +
        '" Type="' +
        rel +
        '/styles" Target="styles.xml"/></Relationships>',
    },
    {
      name: "xl/styles.xml",
      content:
        decl +
        '<styleSheet xmlns="' +
        ns +
        '">' +
        '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>' +
        '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF174A70"/><bgColor indexed="64"/></patternFill></fill></fills>' +
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
        '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs>' +
        '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
    },
  ];
  for (const [i, sheet] of sheets.entries()) {
    const width = sheet.rows[0]?.length ?? 1;
    const lastColumn = columnName(width - 1);
    const range = "A1:" + lastColumn + Math.max(1, sheet.rows.length);
    const columns = Array.from({ length: width }, (_, c) => {
      const longest = sheet.rows
        .slice(0, 100)
        .reduce((max, row) => Math.max(max, String(row[c] ?? "").length), 0);
      return (
        '<col min="' +
        (c + 1) +
        '" max="' +
        (c + 1) +
        '" width="' +
        Math.min(60, Math.max(12, longest + 2)) +
        '" customWidth="1"/>'
      );
    }).join("");
    const rows = sheet.rows
      .map((row, r) => {
        const cells = row
          .map((value, c) => {
            const address = columnName(c) + (r + 1);
            if (value === null) return "";
            const style = r === 0 ? ' s="1"' : "";
            if (typeof value === "number") {
              return Number.isFinite(value)
                ? '<c r="' + address + '"' + style + "><v>" + value + "</v></c>"
                : "";
            }
            return (
              '<c r="' +
              address +
              '"' +
              style +
              ' t="inlineStr"><is><t xml:space="preserve">' +
              xml(String(value)) +
              "</t></is></c>"
            );
          })
          .join("");
        return '<row r="' + (r + 1) + '">' + cells + "</row>";
      })
      .join("");
    files.push({
      name: "xl/worksheets/sheet" + (i + 1) + ".xml",
      content:
        decl +
        '<worksheet xmlns="' +
        ns +
        '"><sheetViews><sheetView workbookViewId="0">' +
        '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
        "</sheetView></sheetViews><cols>" +
        columns +
        "</cols><sheetData>" +
        rows +
        '</sheetData><autoFilter ref="' +
        range +
        '"/></worksheet>',
    });
  }
  return zip(files);
}

async function timeout<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Request timed out after 20 seconds")),
          20000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function exportMarketSpreadsheet(
  input: SpreadsheetInput,
  sources: SpreadsheetSources = {
    candles: fetchKlines,
    funding: fetchFundingRates,
    openInterest: fetchOpenInterest,
  },
) {
  const symbols = [
    ...new Set(input.symbols.map((s) => s.trim()).filter(Boolean)),
  ];
  const exchanges = [...new Set(input.exchanges ?? ALL_EXCHANGES)];
  const interval = input.interval ?? "1d";
  const limit = input.limit ?? 30;
  if (!symbols.length || symbols.length > 10)
    throw new Error("Provide between 1 and 10 symbols");
  if (!exchanges.length || exchanges.length > 10)
    throw new Error("Provide between 1 and 10 exchanges");
  if (!Number.isInteger(limit) || limit < 1 || limit > 200)
    throw new Error("limit must be an integer from 1 to 200");
  const started = Date.now();
  const issues: ExportIssue[] = [];
  const summary: Cell[][] = [
    [
      "Exchange",
      "Requested symbol",
      "Market symbol",
      "Market",
      "Interval",
      "First closed candle (UTC)",
      "Last closed candle (UTC)",
      "First open",
      "Last close",
      "Change (%)",
      "Highest price",
      "Lowest price",
      "Base volume",
      "Candles",
    ],
  ];
  const candles: Cell[][] = [
    [
      "Time (UTC)",
      "Exchange",
      "Requested symbol",
      "Market symbol",
      "Market",
      "Interval",
      "Open",
      "High",
      "Low",
      "Close",
      "Base volume",
    ],
  ];
  const funding: Cell[][] = [
    [
      "Exchange",
      "Symbol",
      "Contract",
      "Funding rate",
      "Interval (hours)",
      "8-hour funding rate",
      "Annualised rate (%)",
      "Mark price",
      "Index price",
      "Next funding (UTC)",
    ],
  ];
  const openInterest: Cell[][] = [
    [
      "Exchange",
      "Symbol",
      "Contract",
      "Open interest (base)",
      "Open interest (USD)",
      "Mark price",
      "Note",
    ],
  ];

  // Bound network concurrency across all selected exchanges.
  const tasks: (() => Promise<void>)[] = [];
  for (const exchange of exchanges) {
    for (const symbol of symbols) {
      tasks.push(async () => {
        try {
          const result = await timeout(
            sources.candles(
              exchange,
              symbol,
              interval,
              Math.min(limit + 1, 500),
              input.market,
            ),
          );
          const closed = result.candles
            .filter((c) => c.openTimeMs + INTERVAL_MS[interval] <= started)
            .sort((a, b) => a.openTimeMs - b.openTimeMs)
            .slice(-limit);
          if (!closed.length) throw new Error("No closed candles returned");
          for (const c of closed) {
            candles.push([
              c.openTime,
              exchange,
              symbol,
              result.symbol,
              result.market,
              interval,
              c.open,
              c.high,
              c.low,
              c.close,
              c.volume,
            ]);
          }
          const first = closed[0] as Candle;
          const last = closed[closed.length - 1] as Candle;
          summary.push([
            exchange,
            symbol,
            result.symbol,
            result.market,
            interval,
            first.openTime,
            last.openTime,
            first.open,
            last.close,
            first.open > 0
              ? ((last.close - first.open) / first.open) * 100
              : null,
            Math.max(...closed.map((c) => c.high)),
            Math.min(...closed.map((c) => c.low)),
            closed.reduce((sum, c) => sum + c.volume, 0),
            closed.length,
          ]);
        } catch (error) {
          issues.push({
            exchange,
            symbol,
            data: "candles",
            message: formatExchangeError(error),
          });
        }
      });
    }
    if (input.includeDerivatives !== false) {
      tasks.push(async () => {
        try {
          const rows = await timeout(sources.funding(exchange, symbols));
          if (!rows.length)
            issues.push({
              exchange,
              symbol: symbols.join(", "),
              data: "funding",
              message: "No funding rates returned",
            });
          for (const r of rows)
            funding.push([
              exchange,
              r.symbol,
              r.contract,
              r.fundingRate,
              r.intervalHours,
              r.fundingRate8h,
              r.annualisedAprPct,
              r.markPrice ?? null,
              r.indexPrice ?? null,
              r.nextFundingTimeMs
                ? new Date(r.nextFundingTimeMs).toISOString()
                : null,
            ]);
        } catch (error) {
          issues.push({
            exchange,
            symbol: symbols.join(", "),
            data: "funding",
            message: formatExchangeError(error),
          });
        }
      });
      tasks.push(async () => {
        try {
          const rows = await timeout(sources.openInterest(exchange, symbols));
          if (!rows.length)
            issues.push({
              exchange,
              symbol: symbols.join(", "),
              data: "open interest",
              message: "No open interest returned",
            });
          for (const r of rows)
            openInterest.push([
              exchange,
              r.symbol,
              r.contract,
              r.openInterestBase,
              r.openInterestUsd,
              r.markPrice ?? null,
              r.note ?? null,
            ]);
        } catch (error) {
          issues.push({
            exchange,
            symbol: symbols.join(", "),
            data: "open interest",
            message: formatExchangeError(error),
          });
        }
      });
    }
  }
  let next = 0;
  async function worker(): Promise<void> {
    while (next < tasks.length) {
      const task = tasks[next++];
      if (task) await task();
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(6, tasks.length) }, () => worker()),
  );

  const exchangeIndex = (v: Cell) => exchanges.indexOf(v as ExchangeId);
  const byExchange = (column: number) => (a: Cell[], b: Cell[]) =>
    exchangeIndex(a[column] ?? null) - exchangeIndex(b[column] ?? null);
  summary.splice(
    1,
    summary.length - 1,
    ...summary
      .slice(1)
      .sort(
        (a, b) =>
          byExchange(0)(a, b) ||
          symbols.indexOf(String(a[1])) - symbols.indexOf(String(b[1])),
      ),
  );
  candles.splice(
    1,
    candles.length - 1,
    ...candles
      .slice(1)
      .sort(
        (a, b) =>
          String(a[0]).localeCompare(String(b[0])) ||
          byExchange(1)(a, b) ||
          symbols.indexOf(String(a[2])) - symbols.indexOf(String(b[2])),
      ),
  );
  funding.splice(
    1,
    funding.length - 1,
    ...funding.slice(1).sort(byExchange(0)),
  );
  openInterest.splice(
    1,
    openInterest.length - 1,
    ...openInterest.slice(1).sort(byExchange(0)),
  );
  issues.sort(
    (a, b) => exchanges.indexOf(a.exchange) - exchanges.indexOf(b.exchange),
  );

  const generatedAt = new Date().toISOString();
  const sheets: Spreadsheet[] = [
    { name: "Summary", rows: summary },
    { name: "Candles", rows: candles },
  ];
  if (input.includeDerivatives !== false) {
    sheets.push(
      { name: "Funding", rows: funding },
      { name: "Open interest", rows: openInterest },
    );
  }
  sheets.push({
    name: "Issues",
    rows: [
      ["Exchange", "Symbol", "Data", "Message"],
      ...issues.map((i) => [i.exchange, i.symbol, i.data, i.message]),
    ],
  });
  const success =
    summary.length > 1 || funding.length > 1 || openInterest.length > 1;
  const data = success ? createWorkbook(sheets) : null;
  return {
    generatedAt,
    filename: "crypto-market-data-" + generatedAt.slice(0, 10) + ".xlsx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    sheets: sheets.map((s) => ({ name: s.name, rows: s.rows.length - 1 })),
    exchangesWithCandles: [
      ...new Set(summary.slice(1).map((r) => String(r[0]))),
    ],
    issues,
    data,
  };
}
