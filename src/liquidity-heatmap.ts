import { setTimeout as delay } from "node:timers/promises";
import {
  RestClient as HyperliquidClient,
  type GetOrderBookRequest,
  type OrderBookResponse,
} from "@siebly/hyperliquid-api";
import { MainClient as BinanceClient, type SpotOrderBookParams } from "binance";
import {
  RestClientV5 as BybitClient,
  type GetOrderbookParamsV5,
} from "bybit-api";
import { RestClient as OkxClient } from "okx-api";
import { RestClientV2 as BitgetClient } from "bitget-api";
import { SpotClient as KucoinClient } from "kucoin-api";
import { RestClient as GateClient, type GetSpotOrderBookReq } from "gateio-api";
import { CBAdvancedTradeClient as CoinbaseClient } from "coinbase-api";
import {
  SpotClient as KrakenClient,
  type SpotGetOrderBookParams,
} from "@siebly/kraken-api";
import { SpotClient as HtxClient, type SpotGetDepthReq } from "@siebly/htx-api";

export const EXCHANGES = [
  "hyperliquid",
  "binance",
  "bybit",
  "okx",
  "bitget",
  "kucoin",
  "gate",
  "coinbase",
  "kraken",
  "htx",
] as const;
export type Exchange = (typeof EXCHANGES)[number];

interface Market {
  exchange: Exchange;
  symbol: string;
  quote: "USD" | "USDC" | "USDT";
  market: "spot" | "perpetual";
}
export interface Level {
  price: number;
  size: number;
}
export interface Book extends Market {
  bids: Level[];
  asks: Level[];
  spreadPercent: number;
}
type RawBook = Omit<Book, "exchange" | "spreadPercent"> & {
  time?: string | number;
};
const clientFactories = {
  hyperliquid: () => new HyperliquidClient(),
  binance: () => new BinanceClient({ parseExceptions: false }),
  bybit: () => new BybitClient({ throwExceptions: true }),
  okx: () => new OkxClient(),
  bitget: () => new BitgetClient(),
  kucoin: () => new KucoinClient(),
  gate: () => new GateClient(),
  coinbase: () => new CoinbaseClient(),
  kraken: () => new KrakenClient(),
  htx: () => new HtxClient(),
};


const clientCache = new Map<Exchange, unknown>();
function getClient<K extends Exchange>(
  exchange: K,
): ReturnType<(typeof clientFactories)[K]> {
  if (!clientCache.has(exchange)) {
    clientCache.set(exchange, clientFactories[exchange]());
  }
  return clientCache.get(exchange) as ReturnType<(typeof clientFactories)[K]>;
}

function level(
  price: string | number | undefined,
  size: string | number | undefined,
): Level {
  const p = Number(price);
  const s = Number(size);
  if (
    price === undefined ||
    size === undefined ||
    price === "" ||
    size === "" ||
    !Number.isFinite(p) ||
    !Number.isFinite(s) ||
    p <= 0 ||
    s < 0
  ) {
    throw new Error("The exchange returned an invalid order book level");
  }
  return { price: p, size: s };
}

function pairs(rows: ReadonlyArray<ReadonlyArray<string | number>>): Level[] {
  return rows.map((row) => level(row[0], row[1]));
}

function required<T>(value: T | null | undefined, exchange: string): T {
  if (value === null || value === undefined) {
    throw new Error("No order book returned by " + exchange);
  }
  return value;
}

async function requestBook(
  exchange: Exchange,
  asset: string,
  depth: number,
): Promise<RawBook> {
  const usdt = { quote: "USDT", market: "spot" } as const;
  switch (exchange) {
    case "hyperliquid": {
      const params: GetOrderBookRequest = { coin: asset };
      const book: OrderBookResponse = required(
        await getClient("hyperliquid").getOrderBook(params),
        exchange,
      );
      const [bids, asks] = book.levels;
      return {
        symbol: book.coin,
        quote: "USDC",
        market:
          book.coin.startsWith("@") || book.coin.includes("/")
            ? "spot"
            : "perpetual",
        time: book.time,
        bids: bids.map((l) => level(l.px, l.sz)),
        asks: asks.map((l) => level(l.px, l.sz)),
      };
    }
    case "binance": {
      const symbol = asset + "USDT";
      const params: SpotOrderBookParams = { symbol, limit: depth };
      const book = await getClient("binance").getOrderBook(params);
      return {
        ...usdt,
        symbol,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case "bybit": {
      const symbol = asset + "USDT";
      const params: GetOrderbookParamsV5 = {
        category: "spot",
        symbol,
        limit: depth,
      };
      const res = await getClient("bybit").getOrderbook(params);
      if (res.retCode !== 0) throw new Error(res.retMsg);
      return {
        ...usdt,
        symbol,
        time: res.result.ts,
        bids: pairs(res.result.b),
        asks: pairs(res.result.a),
      };
    }
    case "okx": {
      const symbol = asset + "-USDT";
      const [book] = await getClient("okx").getOrderBook({
        instId: symbol,
        sz: String(depth),
      });
      const data = required(book, exchange);
      return {
        ...usdt,
        symbol,
        time: data.ts,
        bids: pairs(data.bids),
        asks: pairs(data.asks),
      };
    }
    case "bitget": {
      const symbol = asset + "USDT";
      const res = await getClient("bitget").getSpotOrderBookDepth({
        symbol,
        type: "step0",
        limit: String(depth),
      });
      const book = required(res.data, exchange);
      return {
        ...usdt,
        symbol,
        time: book.ts,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case "kucoin": {
      const symbol = asset + "-USDT";
      const res = await getClient("kucoin").getOrderBookLevel100({ symbol });
      const book = required(res.data, exchange);
      return {
        ...usdt,
        symbol,
        time: book.time,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case "gate": {
      const symbol = asset + "_USDT";
      const params: GetSpotOrderBookReq = {
        currency_pair: symbol,
        limit: depth,
      };
      const book = await getClient("gate").getSpotOrderBook(params);
      return {
        ...usdt,
        symbol,
        time: book.update,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case "coinbase": {
      const symbol = asset + "-USD";
      const { pricebook } = await getClient("coinbase").getPublicProductBook({
        product_id: symbol,
        limit: depth,
      });
      return {
        symbol,
        quote: "USD",
        market: "spot",
        time: pricebook.time,
        bids: pricebook.bids.map((l) => level(l.price, l.size)),
        asks: pricebook.asks.map((l) => level(l.price, l.size)),
      };
    }
    case "kraken": {
      const pair = (asset === "BTC" ? "XBT" : asset) + "USD";
      const params: SpotGetOrderBookParams = { pair, count: depth };
      const res = await getClient("kraken").getOrderBook(params);
      const [entry] = Object.entries(res.result);
      const [symbol, book] = required(entry, exchange);
      return {
        symbol,
        quote: "USD",
        market: "spot",
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
    case "htx": {
      const symbol = asset.toLowerCase() + "usdt";
      const params: SpotGetDepthReq = {
        symbol,
        type: "step0",
        depth: 30,
      };
      const res = await getClient("htx").getMarketDepth(params);
      const book = required(res.tick, exchange);
      return {
        ...usdt,
        symbol,
        time: book.ts,
        bids: pairs(book.bids),
        asks: pairs(book.asks),
      };
    }
  }
}

export const NAMES: Record<Exchange, string> = {
  hyperliquid: "Hyperliquid",
  binance: "Binance",
  bybit: "Bybit",
  okx: "OKX",
  bitget: "Bitget",
  kucoin: "KuCoin",
  gate: "Gate.io",
  coinbase: "Coinbase",
  kraken: "Kraken",
  htx: "HTX",
};

const COLOURS = [
  "#2563eb",
  "#d97706",
  "#7c3aed",
  "#0891b2",
  "#db2777",
  "#4d7c0f",
  "#dc2626",
  "#0f766e",
  "#9333ea",
  "#475569",
];

type Unit = "base" | "quote";

export interface DepthPoint {
  price: number;
  size: number;
  distancePercent: number;
  cumulativeSize: number;
  cumulativeValue: number;
}

export interface DepthChart {
  exchange: Exchange;
  symbol: string;
  quote: Market["quote"];
  market: Market["market"];
  receivedAt: string;
  mid: number;
  spreadPercent: number;
  bids: DepthPoint[];
  asks: DepthPoint[];
  bidSize: number;
  askSize: number;
  bidValue: number;
  askValue: number;
  imbalance: number | null;
  bidsCoverRange: boolean;
  asksCoverRange: boolean;
}

export interface Snapshot {
  asset: string;
  range: number;
  createdAt: string;
  charts: DepthChart[];
  failures: { exchange: Exchange; error: string }[];
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function withTimeout<T>(task: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Request timed out")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// #region cumulative
function sortedSide(levels: readonly Level[], side: "bid" | "ask"): Level[] {
  const merged = new Map<number, number>();
  for (const entry of levels) {
    if (entry.size > 0) {
      merged.set(entry.price, (merged.get(entry.price) ?? 0) + entry.size);
    }
  }
  return [...merged]
    .map(([price, size]) => ({ price, size }))
    .sort((a, b) => (side === "bid" ? b.price - a.price : a.price - b.price));
}

export function calculateDepth(
  exchange: Exchange,
  book: RawBook,
  range: number,
): DepthChart {
  const bids = sortedSide(book.bids, "bid");
  const asks = sortedSide(book.asks, "ask");
  const bestBid = bids[0];
  const bestAsk = asks[0];
  if (!bestBid || !bestAsk) {
    throw new Error("The order book has an empty side.");
  }
  if (bestBid.price > bestAsk.price) {
    throw new Error("The order book is crossed.");
  }
  const mid = (bestBid.price + bestAsk.price) / 2;
  const accumulate = (levels: Level[]): DepthPoint[] => {
    let cumulativeSize = 0;
    let cumulativeValue = 0;
    const result: DepthPoint[] = [];
    for (const entry of levels) {
      const distancePercent = ((entry.price - mid) / mid) * 100;
      if (Math.abs(distancePercent) > range) continue;
      cumulativeSize += entry.size;
      cumulativeValue += entry.size * entry.price;
      result.push({
        ...entry,
        distancePercent,
        cumulativeSize,
        cumulativeValue,
      });
    }
    return result;
  };
  const bidPoints = accumulate(bids);
  const askPoints = accumulate(asks);
  const bidSize = bidPoints.at(-1)?.cumulativeSize ?? 0;
  const askSize = askPoints.at(-1)?.cumulativeSize ?? 0;
  const lastBid = bids.at(-1)!;
  const lastAsk = asks.at(-1)!;
  return {
    exchange,
    symbol: book.symbol,
    quote: book.quote,
    market: book.market,
    receivedAt: new Date().toISOString(),
    mid,
    spreadPercent: ((bestAsk.price - bestBid.price) / mid) * 100,
    bids: bidPoints,
    asks: askPoints,
    bidSize,
    askSize,
    bidValue: bidPoints.at(-1)?.cumulativeValue ?? 0,
    askValue: askPoints.at(-1)?.cumulativeValue ?? 0,
    imbalance:
      bidSize + askSize > 0 ? (bidSize - askSize) / (bidSize + askSize) : null,
    bidsCoverRange: ((mid - lastBid.price) / mid) * 100 >= range,
    asksCoverRange: ((lastAsk.price - mid) / mid) * 100 >= range,
  };
}
// #endregion cumulative

export interface DepthOptions {
  asset: string;
  exchanges: readonly Exchange[];
  range: number;
}

function validateOptions(options: DepthOptions): void {
  if (!/^(?:[A-Z0-9]{1,20}|k[A-Z0-9]{1,19})$/.test(options.asset)) {
    throw new Error("Enter an asset such as BTC or ETH.");
  }
  if (
    !Number.isFinite(options.range) ||
    options.range <= 0 ||
    options.range > 50
  ) {
    throw new Error("range must be greater than 0 and no more than 50.");
  }
  if (options.exchanges.length === 0) {
    throw new Error("Choose at least one exchange.");
  }
}

export async function fetchDepth(options: DepthOptions): Promise<Snapshot> {
  validateOptions(options);
  const snapshot: Snapshot = {
    asset: options.asset,
    range: options.range,
    createdAt: new Date().toISOString(),
    charts: [],
    failures: [],
  };
  await Promise.all(
    options.exchanges.map(async (exchange) => {
      try {
        const book = await withTimeout(
          requestBook(exchange, options.asset, 100),
          15_000,
        );
        snapshot.charts.push(calculateDepth(exchange, book, options.range));
      } catch (error) {
        snapshot.failures.push({ exchange, error: errorText(error) });
      }
    }),
  );
  const order = (exchange: Exchange) => options.exchanges.indexOf(exchange);
  snapshot.charts.sort((a, b) => order(a.exchange) - order(b.exchange));
  snapshot.failures.sort((a, b) => order(a.exchange) - order(b.exchange));
  return snapshot;
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function compact(value: number): string {
  return new Intl.NumberFormat("en-GB", {
    notation: "compact",
    maximumFractionDigits: 2,
  }).format(value);
}

function coordinate(value: number): string {
  return value.toFixed(2);
}

function amount(point: DepthPoint, unit: Unit): number {
  return unit === "base" ? point.cumulativeSize : point.cumulativeValue;
}

interface Frame {
  x: number;
  y: number;
  width: number;
  height: number;
}

function text(
  x: number,
  y: number,
  content: string,
  size = 12,
  anchor = "start",
  fill = "#334155",
): string {
  return (
    '<text x="' +
    coordinate(x) +
    '" y="' +
    coordinate(y) +
    '" font-size="' +
    size +
    '" text-anchor="' +
    anchor +
    '" fill="' +
    fill +
    '">' +
    escapeXml(content) +
    "</text>"
  );
}

// #region chart
function maximum(chart: DepthChart, unit: Unit): number {
  return Math.max(
    0,
    ...[chart.bids.at(-1), chart.asks.at(-1)].map((point) =>
      point ? amount(point, unit) : 0,
    ),
  );
}

function axes(frame: Frame, range: number, max: number, mid?: number): string {
  const parts: string[] = [];
  for (let i = 0; i <= 4; i++) {
    const fraction = i / 4;
    const y = frame.y + frame.height * (1 - fraction);
    const x = frame.x + frame.width * fraction;
    const distance = -range + 2 * range * fraction;
    parts.push(
      '<path d="M' +
        coordinate(frame.x) +
        " " +
        coordinate(y) +
        "H" +
        coordinate(frame.x + frame.width) +
        '" stroke="#e2e8f0" fill="none"/>',
    );
    parts.push(text(frame.x - 6, y + 4, compact(max * fraction), 11, "end"));
    const label =
      mid === undefined
        ? Number(distance.toFixed(3)) + "%"
        : String(Number((mid * (1 + distance / 100)).toPrecision(7)));
    parts.push(text(x, frame.y + frame.height + 18, label, 11, "middle"));
  }
  return parts.join("");
}

interface SeriesStyle {
  frame: Frame;
  range: number;
  max: number;
  unit: Unit;
  colour: string;
  overlay: boolean;
}

function series(
  chart: DepthChart,
  side: "bid" | "ask",
  style: SeriesStyle,
): string {
  const { frame, range, max, unit, colour, overlay } = style;
  const points = side === "bid" ? chart.bids : chart.asks;
  const covered = side === "bid" ? chart.bidsCoverRange : chart.asksCoverRange;
  const bottom = frame.y + frame.height;
  const x = (distance: number) =>
    frame.x + ((distance + range) / (2 * range)) * frame.width;
  const y = (value: number) => bottom - (value / max) * frame.height;
  let path = "M" + coordinate(x(0)) + " " + coordinate(bottom);
  let end = 0;
  let cumulative = 0;
  for (const point of points) {
    end = point.distancePercent;
    cumulative = amount(point, unit);
    path += "H" + coordinate(x(end)) + "V" + coordinate(y(cumulative));
  }
  if (covered) {
    end = side === "bid" ? -range : range;
    path += "H" + coordinate(x(end));
  }
  const area = path + "V" + coordinate(bottom) + "H" + coordinate(x(0)) + "Z";
  return (
    (overlay
      ? ""
      : '<path d="' + area + '" fill="' + colour + '" fill-opacity="0.2"/>') +
    '<path d="' +
    path +
    '" fill="none" stroke="' +
    colour +
    '" stroke-width="1.8"' +
    (overlay && side === "ask" ? ' stroke-dasharray="5 3"' : "") +
    "><title>" +
    escapeXml(NAMES[chart.exchange] + " " + side) +
    "</title></path>"
  );
}

function curve(
  chart: DepthChart,
  frame: Frame,
  range: number,
  max: number,
  unit: Unit,
): string {
  return (
    series(chart, "bid", {
      frame,
      range,
      max,
      unit,
      colour: "#15803d",
      overlay: false,
    }) +
    series(chart, "ask", {
      frame,
      range,
      max,
      unit,
      colour: "#dc2626",
      overlay: false,
    })
  );
}

function overlay(chart: DepthChart, frame: Frame, range: number, max: number) {
  const colour = COLOURS[EXCHANGES.indexOf(chart.exchange)] ?? "#2563eb";
  return (["bid", "ask"] as const)
    .map((side) =>
      series(chart, side, {
        frame,
        range,
        max,
        unit: "base",
        colour,
        overlay: true,
      }),
    )
    .join("");
}

function panel(
  chart: DepthChart,
  left: number,
  top: number,
  range: number,
  unit: Unit,
): string {
  const frame = { x: left + 72, y: top + 62, width: 458, height: 220 };
  const max = maximum(chart, unit) * 1.05 || 1;
  const unitName = unit === "quote" ? chart.quote : "base asset";
  const coverage = [
    chart.bidsCoverRange ? "" : "bids",
    chart.asksCoverRange ? "" : "asks",
  ].filter(Boolean);
  return (
    '<rect x="' +
    left +
    '" y="' +
    top +
    '" width="560" height="340" rx="8" fill="#ffffff" stroke="#cbd5e1"/>' +
    text(
      left + 16,
      top + 25,
      NAMES[chart.exchange] + " " + chart.symbol + " (" + chart.market + ")",
      17,
      "start",
      "#0f172a",
    ) +
    text(
      left + 16,
      top + 45,
      "Cumulative " +
        unitName +
        " | Spread " +
        chart.spreadPercent.toFixed(4) +
        "% | Mid " +
        Number(chart.mid.toPrecision(8)) +
        " " +
        chart.quote,
      12,
    ) +
    axes(frame, range, max, chart.mid) +
    curve(chart, frame, range, max, unit) +
    text(left + 16, top + 326, "Bids", 12, "start", "#15803d") +
    text(left + 60, top + 326, "Asks", 12, "start", "#dc2626") +
    text(
      left + 120,
      top + 326,
      coverage.length
        ? "Returned " +
            coverage.join(" and ") +
            " end before the selected range"
        : "Returned levels cover the selected range",
      12,
    )
  );
}
// #endregion chart

function svg(width: number, height: number, title: string, body: string) {
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" width="' +
    width +
    '" height="' +
    height +
    '" viewBox="0 0 ' +
    width +
    " " +
    height +
    '" role="img" aria-label="' +
    escapeXml(title) +
    '" font-family="Arial, sans-serif"><title>' +
    escapeXml(title) +
    '</title><rect width="100%" height="100%" fill="#f8fafc"/>' +
    body +
    "</svg>"
  );
}

export function renderDepthChart(
  snapshot: Snapshot,
  unit: Unit = "base",
): string {
  const columns = snapshot.charts.length === 1 ? 1 : 2;
  const width = columns === 1 ? 880 : 1150;
  const overlayHeight = 420;
  const rows = Math.ceil(snapshot.charts.length / columns);
  const height =
    overlayHeight + rows * 352 + 30 + snapshot.failures.length * 20;
  const title =
    snapshot.asset + " crypto market depth chart | " + snapshot.createdAt;
  let body = text(20, 30, title, 22, "start", "#0f172a");
  const frame = { x: 90, y: 76, width: width - 140, height: 245 };
  const max =
    Math.max(0, ...snapshot.charts.map((chart) => maximum(chart, "base"))) *
      1.05 || 1;
  body += text(
    20,
    56,
    "Comparison: cumulative " +
      snapshot.asset +
      " by percentage distance from each midpoint. Solid lines: bids. Dashed lines: asks.",
    13,
  );
  body += axes(frame, snapshot.range, max);
  for (const chart of snapshot.charts) {
    body += overlay(chart, frame, snapshot.range, max);
  }
  snapshot.charts.forEach((chart, index) => {
    const column = index % 5;
    const row = Math.floor(index / 5);
    body += text(
      24 + column * ((width - 40) / 5),
      370 + row * 24,
      NAMES[chart.exchange],
      14,
      "start",
      COLOURS[EXCHANGES.indexOf(chart.exchange)],
    );
    body += panel(
      chart,
      columns === 1 ? 160 : 10 + (index % 2) * 570,
      overlayHeight + Math.floor(index / columns) * 352,
      snapshot.range,
      unit,
    );
  });
  snapshot.failures.forEach((failure, index) => {
    body += text(
      20,
      overlayHeight + rows * 352 + 20 + index * 20,
      NAMES[failure.exchange] +
        ": no data (" +
        failure.error.slice(0, 100) +
        ")",
      12,
      "start",
      "#b91c1c",
    );
  });
  return svg(width, height, title, body);
}

// #region heatmap
export function renderLiquidityHeatmap(history: readonly Snapshot[]): string {
  const latest = history.at(-1);
  if (!latest || history.length === 0) {
    throw new Error("No snapshots available for the heatmap.");
  }
  const exchanges = EXCHANGES.filter((exchange) =>
    history.some((snapshot) =>
      snapshot.charts.some((chart) => chart.exchange === exchange),
    ),
  );
  const buckets = 40;
  const left = 100;
  const right = 30;
  const width = 1150;
  const plotWidth = width - left - right;
  const panelHeight = 190;
  const topSpace = 85;
  const height = topSpace + exchanges.length * (panelHeight + 65);
  const rowHeight = panelHeight / history.length;
  // Normalise each snapshot by its own midpoint so price changes between
  // exchanges do not shift the price bands.
  const panels = exchanges.map((exchange) => {
    const rows = history.map((snapshot) => {
      const cells = Array<number>(buckets).fill(0);
      const chart = snapshot.charts.find(
        (entry) => entry.exchange === exchange,
      );
      if (chart) {
        for (const point of [...chart.bids, ...chart.asks]) {
          const position =
            ((point.distancePercent + latest.range) / (2 * latest.range)) *
            buckets;
          const index = Math.min(
            buckets - 1,
            Math.max(0, Math.floor(position)),
          );
          cells[index] = (cells[index] ?? 0) + point.size;
        }
      }
      return {
        cells,
        available: chart !== undefined,
        midpoint: chart ? buckets / 2 : 0,
      };
    });
    return { exchange, rows };
  });
  const max = Math.max(
    0,
    ...panels.flatMap((p) => p.rows.flatMap((r) => r.cells)),
  );
  let body = text(
    20,
    30,
    latest.asset + " liquidity heatmap | " + history.length + " snapshots",
    22,
    "start",
    "#0f172a",
  );
  body += text(
    20,
    55,
    "Green: bids. Red: asks. Darker cells contain more " +
      latest.asset +
      ". Grey rows: no data. Newest snapshot at the bottom of each panel.",
    13,
  );
  panels.forEach((p, index) => {
    const top = topSpace + index * (panelHeight + 65);
    body += text(left, top - 7, NAMES[p.exchange], 15, "start", "#0f172a");
    p.rows.forEach((row, rowIndex) => {
      const y = top + rowIndex * rowHeight;
      if (!row.available) {
        body +=
          '<rect x="' +
          left +
          '" y="' +
          coordinate(y) +
          '" width="' +
          plotWidth +
          '" height="' +
          coordinate(rowHeight) +
          '" fill="#cbd5e1"/>';
        return;
      }
      row.cells.forEach((value, column) => {
        const intensity = max > 0 ? Math.sqrt(value / max) : 0;
        const colour = column < row.midpoint ? "21,128,61" : "220,38,38";
        const description =
          NAMES[p.exchange] +
          " " +
          (history[rowIndex]?.createdAt ?? "") +
          ": " +
          Number(value.toPrecision(6)) +
          " " +
          latest.asset;
        body +=
          '<rect x="' +
          coordinate(left + (column * plotWidth) / buckets) +
          '" y="' +
          coordinate(y) +
          '" width="' +
          coordinate(plotWidth / buckets) +
          '" height="' +
          coordinate(rowHeight) +
          '" fill="#ffffff"/>' +
          '<rect x="' +
          coordinate(left + (column * plotWidth) / buckets) +
          '" y="' +
          coordinate(y) +
          '" width="' +
          coordinate(plotWidth / buckets) +
          '" height="' +
          coordinate(rowHeight) +
          '" fill="rgb(' +
          colour +
          ')" fill-opacity="' +
          intensity.toFixed(3) +
          '"><title>' +
          escapeXml(description) +
          "</title></rect>";
      });
    });
    body += text(left - 8, top + 10, "Oldest", 11, "end");
    body += text(left - 8, top + panelHeight, "Newest", 11, "end");
    for (const distance of [-latest.range, 0, latest.range]) {
      body += text(
        left + ((distance + latest.range) / (2 * latest.range)) * plotWidth,
        top + panelHeight + 18,
        Number(distance.toFixed(3)) + "%",
        11,
        "middle",
      );
    }
  });
  return svg(width, height, latest.asset + " liquidity heatmap", body);
}
// #endregion heatmap

export interface LiquidityInput {
  symbol?: string;
  exchanges?: readonly Exchange[];
  range?: number;
  samples?: number;
  intervalSeconds?: number;
  bands?: number;
  maxLevels?: number;
  includeSeries?: boolean;
}

export interface LiquidityBand {
  side: "bid" | "ask";
  fromPercent: number;
  toPercent: number;
  initialSize: number;
  finalSize: number;
  changeSize: number;
  changePercent: number | null;
  averageSize: number;
  averageValue: number;
  minSize: number;
  maxSize: number;
  presentInSnapshots: number;
  sizes: number[];
}

export interface LiquidityChange {
  exchange: Exchange;
  symbol: string;
  quote: Market["quote"];
  market: Market["market"];
  firstReceivedAt: string;
  lastReceivedAt: string;
  successfulSnapshots: number;
  initialMid: number;
  finalMid: number;
  midChangePercent: number;
  averageSpreadPercent: number;
  finalBidsCoverRange: boolean;
  finalAsksCoverRange: boolean;
  allSnapshotsCoverRange: boolean;
  timeline: {
    receivedAt: string;
    mid: number;
    spreadPercent: number;
    bidSize: number;
    askSize: number;
    bidValue: number;
    askValue: number;
    imbalance: number | null;
    bidsCoverRange: boolean;
    asksCoverRange: boolean;
  }[];
  largestConcentrations: {
    side: "bid" | "ask";
    price: number;
    distancePercent: number;
    size: number;
    value: number;
    shareOfSidePercent: number;
    initialSizeAtPrice: number | null;
    presentInSnapshots: number;
  }[];
  bands?: LiquidityBand[];
  largestBandChanges: LiquidityBand[];
}

function bandIndex(distance: number, range: number, side: "bid" | "ask", bands: number): number {
  const perSide = bands / 2;
  const absolute = side === "bid" ? -distance : distance;
  return Math.min(perSide - 1, Math.max(0, Math.floor((absolute / range) * perSide)));
}

export function analyseLiquidity(
  history: readonly Snapshot[],
  bandCount: number,
  includeSeries: boolean,
): LiquidityChange[] {
  const latestConfig = history.at(-1);
  if (!latestConfig) return [];
  const range = latestConfig.range;
  const perSide = bandCount / 2;
  const results: LiquidityChange[] = [];
  for (const exchange of EXCHANGES) {
    const charts = history.flatMap((snapshot) =>
      snapshot.charts.filter((chart) => chart.exchange === exchange),
    );
    const first = charts[0];
    const last = charts.at(-1);
    if (!first || !last) continue;
    const bands: LiquidityBand[] = [];
    for (const side of ["bid", "ask"] as const) {
      for (let index = 0; index < perSide; index++) {
        const totals = charts.map((chart) => {
          let size = 0;
          let value = 0;
          for (const point of side === "bid" ? chart.bids : chart.asks) {
            if (bandIndex(point.distancePercent, range, side, bandCount) === index) {
              size += point.size;
              value += point.size * point.price;
            }
          }
          return { size, value };
        });
        const sizes = totals.map((entry) => entry.size);
        const initialSize = sizes[0] ?? 0;
        const finalSize = sizes.at(-1) ?? 0;
        const near = (index / perSide) * range;
        const far = ((index + 1) / perSide) * range;
        bands.push({
          side,
          fromPercent: side === "bid" ? -far : near,
          toPercent: side === "bid" ? (index === 0 ? 0 : -near) : far,
          initialSize,
          finalSize,
          changeSize: finalSize - initialSize,
          changePercent: initialSize > 0 ? ((finalSize - initialSize) / initialSize) * 100 : null,
          averageSize: sizes.reduce((a, b) => a + b, 0) / sizes.length,
          averageValue: totals.reduce((a, b) => a + b.value, 0) / totals.length,
          minSize: Math.min(...sizes),
          maxSize: Math.max(...sizes),
          presentInSnapshots: sizes.filter((size) => size > 0).length,
          sizes,
        });
      }
    }
    const largestConcentrations: LiquidityChange["largestConcentrations"] = [];
    for (const side of ["bid", "ask"] as const) {
      const points = side === "bid" ? last.bids : last.asks;
      const total = side === "bid" ? last.bidValue : last.askValue;
      const initial = new Map(
        (side === "bid" ? first.bids : first.asks).map((point) => [point.price, point.size]),
      );
      const presence = new Map<number, number>();
      for (const chart of charts) {
        for (const point of side === "bid" ? chart.bids : chart.asks) {
          presence.set(point.price, (presence.get(point.price) ?? 0) + 1);
        }
      }
      const largest = [...points]
        .sort((a, b) => b.price * b.size - a.price * a.size)
        .slice(0, 3);
      for (const point of largest) {
        largestConcentrations.push({
          side: side as "bid" | "ask",
          price: point.price,
          distancePercent: point.distancePercent,
          size: point.size,
          value: point.price * point.size,
          shareOfSidePercent: total > 0 ? ((point.price * point.size) / total) * 100 : 0,
          initialSizeAtPrice: first === last || (last.bidsCoverRange && first.bidsCoverRange && side === "bid") || (side === "ask" && last.asksCoverRange && first.asksCoverRange)
            ? (initial.get(point.price) ?? 0)
            : (initial.get(point.price) ?? null),
          presentInSnapshots: presence.get(point.price) ?? 0,
        });
      }
    }
    const compactBands = bands.map((band) => ({ ...band, sizes: includeSeries ? band.sizes : [] }));
    results.push({
      exchange,
      symbol: last.symbol,
      quote: last.quote,
      market: last.market,
      firstReceivedAt: first.receivedAt,
      lastReceivedAt: last.receivedAt,
      successfulSnapshots: charts.length,
      initialMid: first.mid,
      finalMid: last.mid,
      midChangePercent: ((last.mid - first.mid) / first.mid) * 100,
      averageSpreadPercent: charts.reduce((sum, chart) => sum + chart.spreadPercent, 0) / charts.length,
      finalBidsCoverRange: last.bidsCoverRange,
      finalAsksCoverRange: last.asksCoverRange,
      allSnapshotsCoverRange: charts.every((chart) => chart.bidsCoverRange && chart.asksCoverRange),
      timeline: charts.map((chart) => ({
        receivedAt: chart.receivedAt,
        mid: chart.mid,
        spreadPercent: chart.spreadPercent,
        bidSize: chart.bidSize,
        askSize: chart.askSize,
        bidValue: chart.bidValue,
        askValue: chart.askValue,
        imbalance: chart.imbalance,
        bidsCoverRange: chart.bidsCoverRange,
        asksCoverRange: chart.asksCoverRange,
      })),
      largestConcentrations,
      ...(includeSeries ? { bands: compactBands } : {}),
      largestBandChanges: [...compactBands]
        .filter((band) => band.changeSize !== 0)
        .sort((a, b) => Math.abs(b.changeSize) - Math.abs(a.changeSize))
        .slice(0, 4)
        .map((band) => ({ ...band, sizes: [] })),
    });
  }
  return results;
}

function integer(name: string, value: number, min: number, max: number): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(name + " must be an integer from " + min + " to " + max + ".");
  }
}

export async function collectLiquidity(
  input: LiquidityInput = {},
  signal?: AbortSignal,
  fetchSnapshot: (options: DepthOptions) => Promise<Snapshot> = fetchDepth,
) {
  const rawSymbol = (input.symbol ?? "BTC").trim();
  const symbol = /^k[a-zA-Z0-9]+$/.test(rawSymbol)
    ? "k" + rawSymbol.slice(1).toUpperCase()
    : rawSymbol.toUpperCase();
  const exchanges = [...new Set(input.exchanges ?? EXCHANGES)];
  if (exchanges.some((exchange) => !EXCHANGES.includes(exchange))) {
    throw new Error("Unknown exchange.");
  }
  const range = input.range ?? 0.1;
  const samples = input.samples ?? 3;
  const intervalSeconds = input.intervalSeconds ?? 2;
  const bands = input.bands ?? 10;
  const maxLevels = input.maxLevels ?? 5;
  integer("samples", samples, 1, 6);
  integer("intervalSeconds", intervalSeconds, 1, 5);
  integer("bands", bands, 2, 40);
  integer("maxLevels", maxLevels, 0, 100);
  if (bands % 2 !== 0) throw new Error("bands must be an even number.");
  const options: DepthOptions = { asset: symbol, exchanges, range };
  validateOptions(options);

  const history: Snapshot[] = [];
  const started = Date.now();
  let stoppedEarly = false;
  for (let index = 0; index < samples; index++) {
    signal?.throwIfAborted();
    if (index > 0) {
      // Leave time to return the collected data before the usual 60 second MCP timeout.
      if (Date.now() - started + intervalSeconds * 1000 + 15_000 > 55_000) {
        stoppedEarly = true;
        break;
      }
      await delay(intervalSeconds * 1000, undefined, signal ? { signal } : {});
    }
    history.push(await fetchSnapshot(options));
    signal?.throwIfAborted();
    if (index === 0 && history[0]?.charts.length === 0) break;
  }
  const latest = [...history].reverse().find((snapshot) => snapshot.charts.length > 0)
    ?? history.at(-1);
  if (!latest) throw new Error("No order book snapshots were collected.");
  const results = analyseLiquidity(history, bands, input.includeSeries ?? false)
    .sort((a, b) => exchanges.indexOf(a.exchange) - exchanges.indexOf(b.exchange));
  const failures = history.flatMap((snapshot, index) =>
    snapshot.failures.map((failure) => ({ snapshot: index + 1, ...failure })),
  );
  const depthSummary = latest.charts.map((chart) => ({
    exchange: chart.exchange,
    symbol: chart.symbol,
    quote: chart.quote,
    market: chart.market,
    receivedAt: chart.receivedAt,
    mid: chart.mid,
    spreadPercent: chart.spreadPercent,
    bidSize: chart.bidSize,
    askSize: chart.askSize,
    bidValue: chart.bidValue,
    askValue: chart.askValue,
    imbalance: chart.imbalance,
    bidsCoverRange: chart.bidsCoverRange,
    asksCoverRange: chart.asksCoverRange,
    bids: chart.bids.slice(0, maxLevels),
    asks: chart.asks.slice(0, maxLevels),
    totalBidLevels: chart.bids.length,
    totalAskLevels: chart.asks.length,
  }));
  return {
    symbol,
    rangePercent: range,
    requestedSnapshots: samples,
    collectedSnapshots: history.length,
    stoppedEarly,
    succeeded: results.length,
    depthChartReceivedAt: latest.createdAt,
    results,
    depth: depthSummary,
    failures,
    notes: [
      "Each exchange returns a separate order book snapshot. Quote currencies are not converted between USD, USDC and USDT.",
      "Liquidity bands are measured as a percentage distance from the midpoint of each snapshot. A move in the midpoint can change the quantity in a band.",
      "Resting orders can be cancelled. Differences between snapshots do not establish that trades occurred.",
      "If bidsCoverRange or asksCoverRange is false, the exchange returned fewer levels than needed to cover the selected range.",
    ],
    history,
  };
}

export async function getLiquidityHeatmap(input: LiquidityInput = {}, signal?: AbortSignal) {
  const { history, ...data } = await collectLiquidity(input, signal);
  return data;
}

export function renderCollectedCharts(
  history: readonly Snapshot[],
  unit: "base" | "quote" = "base",
): { depth: string; heatmap: string } | null {
  const latest = [...history].reverse().find((snapshot) => snapshot.charts.length > 0);
  if (!latest) return null;
  return {
    depth: renderDepthChart(latest, unit),
    heatmap: renderLiquidityHeatmap(history),
  };
}
