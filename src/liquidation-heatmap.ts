import { randomUUID } from "node:crypto";
import {
  RestClient as HyperliquidClient,
  type UserFill,
} from "@siebly/hyperliquid-api";
import {
  FuturesClient as HtxClient,
  type FuturesLiquidationOrder,
} from "@siebly/htx-api";
import {
  WebsocketClient as BinanceWebsocket,
  isWsFormattedForceOrder,
} from "binance";
import { RestClientV3 as BitgetClient, type LiquidationV3 } from "bitget-api";
import {
  WebsocketClient as BybitWebsocket,
  isWsAllLiquidationEvent,
} from "bybit-api";
import {
  RestClient as GateClient,
  type FuturesContract,
  type LiquidationHistoryRecord,
} from "gateio-api";
import {
  RestClient as OkxClient,
  WebsocketClient as OkxWebsocket,
  type Instrument,
} from "okx-api";

export const exchanges = [
  "hyperliquid",
  "binance",
  "bybit",
  "okx",
  "bitget",
  "gateio",
  "htx",
] as const;
export type Exchange = (typeof exchanges)[number];
export type Side = "long" | "short" | "unknown";
export type Currency = "USDT" | "USDC";

export interface Liquidation {
  id: string;
  time: number;
  exchange: Exchange;
  asset: string;
  symbol: string;
  side: Side;
  price: number;
  quantity: number;
  value: number;
  currency: Currency;
}

export interface SourceResult {
  exchange: Exchange;
  records: number;
  rejected: number;
  error?: string;
}

export interface Collection {
  liquidations: Liquidation[];
  sources: SourceResult[];
}

export interface HeatmapOptions {
  asset: string;
  currency: Currency;
  minutes?: number;
  priceStep?: number;
  side?: "long" | "short";
  minValue?: number;
  exchanges?: Exchange[];
}

export interface HeatCell {
  time: number;
  priceFrom: number;
  priceTo: number;
  count: number;
  long: number;
  short: number;
  unknown: number;
  total: number;
}

export interface Heatmap {
  asset: string;
  currency: Currency;
  minutes: number;
  priceStep: number;
  times: number[];
  prices: number[];
  cells: HeatCell[];
  records: number;
  long: number;
  short: number;
  unknown: number;
  total: number;
  byExchange: {
    exchange: Exchange;
    records: number;
    long: number;
    short: number;
    unknown: number;
    total: number;
  }[];
  largest: Liquidation[];
}

const noop = (): void => {};
const quietLogger = { trace: noop, info: noop, error: noop };
const errorText = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}
function num(x: unknown): number {
  return typeof x === "number" || (typeof x === "string" && x.trim() !== "")
    ? Number(x)
    : NaN;
}
function str(x: unknown): string {
  return typeof x === "string" || typeof x === "number" ? String(x) : "";
}
function list(x: unknown): unknown[] {
  return Array.isArray(x) ? x : [];
}
function opposite(orderSide: string): Side {
  const side = orderSide.toLowerCase();
  return side === "buy" ? "short" : side === "sell" ? "long" : "unknown";
}
function direct(position: string): Side {
  const side = position.toLowerCase();
  return side === "buy" || side === "long"
    ? "long"
    : side === "sell" || side === "short"
      ? "short"
      : "unknown";
}

export function isExchange(x: string): x is Exchange {
  return (exchanges as readonly string[]).includes(x);
}

function valid(l: Liquidation): boolean {
  return (
    isExchange(l.exchange) &&
    typeof l.id === "string" &&
    l.id.length > 0 &&
    typeof l.asset === "string" &&
    typeof l.symbol === "string" &&
    ["long", "short", "unknown"].includes(l.side) &&
    (l.currency === "USDT" || l.currency === "USDC") &&
    Number.isFinite(l.time) &&
    l.time > 0 &&
    l.time < 8640000000000000 &&
    Number.isFinite(l.price) &&
    l.price > 0 &&
    Number.isFinite(l.quantity) &&
    l.quantity > 0 &&
    Number.isFinite(l.value) &&
    l.value >= 0
  );
}

function make(
  exchange: Exchange,
  asset: string,
  symbol: string,
  id: string,
  time: number,
  side: Side,
  price: number,
  quantity: number,
  value = price * quantity,
): Liquidation {
  return {
    id,
    time,
    exchange,
    asset,
    symbol,
    side,
    price,
    quantity,
    value,
    currency: exchange === "hyperliquid" ? "USDC" : "USDT",
  };
}

export function mergeLiquidations(...groups: Liquidation[][]): Liquidation[] {
  const result = new Map<string, Liquidation>();
  for (const group of groups)
    for (const l of group) result.set(l.exchange + ":" + l.id, l);
  return [...result.values()].sort(
    (a, b) => a.time - b.time || a.id.localeCompare(b.id),
  );
}

function samePageIds(
  exchange: Exchange,
  asset: string,
  items: {
    base: string;
    time: number;
    side: Side;
    price: number;
    quantity: number;
    symbol: string;
    value?: number;
  }[],
): Liquidation[] {
  const counts = new Map<string, number>();
  return items.map((item) => {
    const count = counts.get(item.base) ?? 0;
    counts.set(item.base, count + 1);
    return make(
      exchange,
      asset,
      item.symbol,
      item.base + ":" + count,
      item.time,
      item.side,
      item.price,
      item.quantity,
      item.value,
    );
  });
}

async function htxHistory(
  asset: string,
  pages: number,
): Promise<Liquidation[]> {
  const client = new HtxClient();
  const result: Liquidation[] = [];
  let fromId: number | undefined;
  for (let page = 0; page < pages; page++) {
    const response = await client.getLinearSwapLiquidationOrders({
      contract: asset + "-USDT",
      trade_type: 0,
      direct: "prev",
      ...(fromId !== undefined ? { from_id: fromId } : {}),
    });
    if (!Array.isArray(response.data)) throw new Error("HTX returned no data.");
    if (!response.data.length) break;
    let minimum = Infinity;
    for (const item of response.data as FuturesLiquidationOrder[]) {
      minimum = Math.min(minimum, item.query_id);
      const price = num(item.price);
      const value = num(item.trade_turnover);
      result.push(
        make(
          "htx",
          asset,
          item.contract_code,
          item.contract_code + ":" + item.query_id,
          num(item.created_at),
          opposite(item.direction),
          price,
          value / price,
          value,
        ),
      );
    }
    if (
      !Number.isFinite(minimum) ||
      (fromId !== undefined && minimum >= fromId)
    )
      break;
    fromId = minimum;
  }
  return result;
}

async function bitgetHistory(
  asset: string,
  pages: number,
): Promise<Liquidation[]> {
  const client = new BitgetClient();
  const result: Liquidation[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < pages; page++) {
    const response = await client.getLiquidations({
      category: "USDT-FUTURES",
      symbol: asset + "USDT",
      limit: "100",
      ...(cursor ? { cursor } : {}),
    });
    if (response.code !== "00000")
      throw new Error("Bitget error: " + response.msg);
    const items: LiquidationV3[] = response.data.list;
    result.push(
      ...samePageIds(
        "bitget",
        asset,
        items.map((item) => ({
          base: [item.symbol, item.ts, item.side, item.price, item.amount].join(
            ":",
          ),
          time: num(item.ts),
          side: direct(item.side),
          price: num(item.price),
          quantity: num(item.amount),
          symbol: item.symbol,
        })),
      ),
    );
    const next = response.data.cursor;
    if (!items.length || !next || seen.has(next)) break;
    seen.add(next);
    cursor = next;
  }
  return result;
}

async function gateHistory(asset: string): Promise<Liquidation[]> {
  const client = new GateClient();
  const contract = asset + "_USDT";
  const [spec, items]: [FuturesContract, LiquidationHistoryRecord[]] =
    await Promise.all([
      client.getFuturesContract({ settle: "usdt", contract }),
      client.getLiquidationHistory({ settle: "usdt", contract, limit: 100 }),
    ]);
  const multiplier = num(spec.quanto_multiplier);
  if (spec.type !== "direct" || !Number.isFinite(multiplier) || multiplier <= 0)
    throw new Error("Gate.io did not return a linear contract multiplier.");
  return samePageIds(
    "gateio",
    asset,
    items.map((item) => {
      const size = num(item.size);
      return {
        base: [
          item.contract,
          item.time,
          item.size,
          item.order_size,
          item.fill_price,
        ].join(":"),
        time: num(item.time) * 1000,
        side: size > 0 ? "long" : size < 0 ? "short" : "unknown",
        price: num(item.fill_price),
        quantity:
          Math.max(
            0,
            Math.abs(num(item.order_size)) - Math.abs(num(item.left)),
          ) * multiplier,
        symbol: item.contract,
      };
    }),
  );
}

export function hyperliquidLiquidations(
  fills: UserFill[],
  wallet: string,
  asset: string,
): Liquidation[] {
  const result: Liquidation[] = [];
  const address = wallet.toLowerCase();
  for (const fill of fills) {
    if (fill.coin.toUpperCase() !== asset) continue;
    const detail = fill.liquidation;
    if (!isRecord(detail) || typeof detail.liquidatedUser !== "string")
      continue;
    const liquidated = detail.liquidatedUser.toLowerCase();
    // The counterparty's fill has the opposite side.
    const own = liquidated === address;
    const side: Side = own
      ? fill.side === "A"
        ? "long"
        : "short"
      : fill.side === "B"
        ? "long"
        : "short";
    result.push(
      make(
        "hyperliquid",
        asset,
        fill.coin,
        [fill.coin, fill.time, fill.tid, liquidated].join(":"),
        fill.time,
        side,
        num(fill.px),
        num(fill.sz),
      ),
    );
  }
  return result;
}

export async function collectHistory(options: {
  asset: string;
  exchanges?: Exchange[];
  pages?: number;
  wallets?: string[];
}): Promise<Collection> {
  const selected = options.exchanges ?? ["bitget", "gateio", "htx"];
  const tasks = selected.map(
    async (
      exchange,
    ): Promise<{ rows: Liquidation[]; source: SourceResult }> => {
      try {
        let rows: Liquidation[];
        if (exchange === "htx")
          rows = await htxHistory(options.asset, options.pages ?? 1);
        else if (exchange === "bitget")
          rows = await bitgetHistory(options.asset, options.pages ?? 1);
        else if (exchange === "gateio") rows = await gateHistory(options.asset);
        else if (exchange === "hyperliquid") {
          if (!options.wallets?.length)
            throw new Error(
              "Hyperliquid requires at least one public wallet address.",
            );
          const client = new HyperliquidClient();
          const endTime = Date.now();
          let startTime = endTime - 30 * 86400000;
          rows = [];
          for (const user of options.wallets) {
            startTime = endTime - 30 * 86400000;
            for (let page = 0; page < (options.pages ?? 1); page++) {
              const fills = await client.getUserFillsByTime({
                user,
                startTime,
                endTime,
              });
              rows.push(...hyperliquidLiquidations(fills, user, options.asset));
              if (fills.length < 2000) break;
              const latest = Math.max(...fills.map((f) => f.time));
              if (latest <= startTime) break;
              startTime = latest;
            }
          }
        } else {
          throw new Error(exchange + " is available with the stream command.");
        }
        const accepted = mergeLiquidations(rows.filter(valid));
        return {
          rows: accepted,
          source: {
            exchange,
            records: accepted.length,
            rejected: rows.filter((r) => !valid(r)).length,
          },
        };
      } catch (e) {
        return {
          rows: [],
          source: { exchange, records: 0, rejected: 0, error: errorText(e) },
        };
      }
    },
  );
  // Give each source a deadline so a stalled exchange cannot stop the others.
  const timed = tasks.map(async (task, i) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        task,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("Request timed out.")),
            30000,
          );
        }),
      ]);
    } catch (e) {
      const exchange = selected[i]!;
      return {
        rows: [] as Liquidation[],
        source: { exchange, records: 0, rejected: 0, error: errorText(e) },
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  });
  const results = await Promise.all(timed);
  return {
    liquidations: mergeLiquidations(...results.map((r) => r.rows)),
    sources: results.map((r) => r.source),
  };
}

function tick(raw: number): number {
  const power = 10 ** Math.floor(Math.log10(raw));
  const fraction = raw / power;
  const factor = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10;
  return factor * power;
}

const tidy = (x: number): number => Number(x.toPrecision(12));

export function buildHeatmap(
  input: Liquidation[],
  options: HeatmapOptions,
): Heatmap {
  const rows = mergeLiquidations(input).filter(
    (l) =>
      l.asset === options.asset &&
      l.currency === options.currency &&
      (!options.side || l.side === options.side) &&
      l.value >= (options.minValue ?? 0) &&
      (!options.exchanges || options.exchanges.includes(l.exchange)),
  );
  let first = Infinity;
  let last = -Infinity;
  let low = Infinity;
  let high = -Infinity;
  for (const l of rows) {
    first = Math.min(first, l.time);
    last = Math.max(last, l.time);
    low = Math.min(low, l.price);
    high = Math.max(high, l.price);
  }
  let minutes = options.minutes ?? 5;
  if (rows.length && options.minutes === undefined) {
    const choices = [1, 5, 15, 30, 60, 120, 240, 360, 720, 1440, 10080, 43200];
    minutes =
      choices.find(
        (m) =>
          Math.floor(last / (m * 60000)) - Math.floor(first / (m * 60000)) < 36,
      ) ?? 43200;
  }
  const width = minutes * 60000;
  const priceStep =
    options.priceStep ??
    (rows.length ? tick(Math.max((high - low) / 16, high * 0.00001)) : 1);

  const heatmap: Heatmap = {
    asset: options.asset,
    currency: options.currency,
    minutes,
    priceStep,
    times: [],
    prices: [],
    cells: [],
    records: rows.length,
    long: 0,
    short: 0,
    unknown: 0,
    total: 0,
    byExchange: [],
    largest: [...rows].sort((a, b) => b.value - a.value).slice(0, 10),
  };
  if (!rows.length) return heatmap;

  const t0 = Math.floor(first / width);
  const t1 = Math.floor(last / width);
  const bucket = (price: number): number => Math.floor(tidy(price / priceStep));
  const p0 = bucket(low);
  const p1 = bucket(high);
  if (t1 - t0 + 1 > 200)
    throw new Error("More than 200 time intervals. Increase minutes.");
  if (p1 - p0 + 1 > 100)
    throw new Error("More than 100 price intervals. Increase priceStep.");
  for (let t = t0; t <= t1; t++) heatmap.times.push(t * width);
  for (let p = p0; p <= p1; p++) heatmap.prices.push(tidy(p * priceStep));

  const cells = new Map<string, HeatCell>();
  const byExchange = new Map<Exchange, Heatmap["byExchange"][number]>();
  for (const l of rows) {
    const t = Math.floor(l.time / width);
    const p = bucket(l.price);
    const key = t + ":" + p;
    let cell = cells.get(key);
    if (!cell) {
      cell = {
        time: t * width,
        priceFrom: tidy(p * priceStep),
        priceTo: tidy((p + 1) * priceStep),
        count: 0,
        long: 0,
        short: 0,
        unknown: 0,
        total: 0,
      };
      cells.set(key, cell);
    }
    let ex = byExchange.get(l.exchange);
    if (!ex) {
      ex = {
        exchange: l.exchange,
        records: 0,
        long: 0,
        short: 0,
        unknown: 0,
        total: 0,
      };
      byExchange.set(l.exchange, ex);
    }
    cell.count++;
    cell[l.side] += l.value;
    cell.total += l.value;
    heatmap[l.side] += l.value;
    heatmap.total += l.value;
    ex.records++;
    ex[l.side] += l.value;
    ex.total += l.value;
  }
  heatmap.cells = [...cells.values()].sort(
    (a, b) => a.time - b.time || a.priceFrom - b.priceFrom,
  );
  heatmap.byExchange = [...byExchange.values()].sort(
    (a, b) => b.total - a.total,
  );
  return heatmap;
}

function escape(x: unknown): string {
  return String(x)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
function compact(x: number): string {
  return new Intl.NumberFormat("en-GB", {
    notation: "compact",
    maximumFractionDigits: 2,
  }).format(x);
}
function priceLabel(x: number): string {
  return new Intl.NumberFormat("en-GB", { maximumSignificantDigits: 7 }).format(
    x,
  );
}
function timeLabel(x: number): string {
  return new Date(x).toISOString().slice(5, 16).replace("T", " ");
}

export function renderSvg(h: Heatmap): string {
  const left = 100;
  const top = 86;
  const plotWidth = 1040;
  const plotHeight = Math.max(320, h.prices.length * 18);
  const width = left + plotWidth + 40;
  const height = top + plotHeight + 150;
  const title =
    h.asset + " liquidations by time and price (" + h.currency + ")";
  const parts = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="' +
      width +
      '" height="' +
      height +
      '" viewBox="0 0 ' +
      width +
      " " +
      height +
      '" role="img" aria-label="' +
      escape(title) +
      '">',
    "<title>" + escape(title) + "</title>",
    '<rect width="100%" height="100%" fill="#10151f"/>',
    '<g font-family="Arial, sans-serif" fill="#e6edf5">',
    '<text x="24" y="34" font-size="24" font-weight="bold">' +
      escape(title) +
      "</text>",
    '<text x="24" y="61" font-size="14">' +
      escape(
        h.records +
          " recorded liquidations | Total " +
          compact(h.total) +
          " | Long " +
          compact(h.long) +
          " | Short " +
          compact(h.short) +
          (h.unknown ? " | Unknown " + compact(h.unknown) : ""),
      ) +
      "</text>",
  ];
  if (!h.cells.length) {
    parts.push(
      '<text x="100" y="200" font-size="20">No liquidation records match these filters.</text>',
      "</g></svg>",
    );
    return parts.join("\n");
  }
  const cw = plotWidth / h.times.length;
  const ch = plotHeight / h.prices.length;
  const timeIndex = new Map(h.times.map((t, i) => [t, i]));
  const max = Math.max(...h.cells.map((c) => c.total), 1);
  // A logarithmic scale keeps smaller liquidation groups visible.
  const colour = (v: number): string => {
    const stops = [
      [30, 48, 86],
      [25, 126, 150],
      [85, 180, 110],
      [246, 211, 77],
      [244, 105, 65],
    ];
    const z = Math.max(0, Math.min(1, Math.log1p(v) / Math.log1p(max)));
    const scaled = z * (stops.length - 1);
    const i = Math.min(stops.length - 2, Math.floor(scaled));
    const a = stops[i]!;
    const b = stops[i + 1]!;
    const f = scaled - i;
    return (
      "rgb(" + a.map((c, j) => Math.round(c + (b[j]! - c) * f)).join(",") + ")"
    );
  };
  parts.push(
    '<rect x="' +
      left +
      '" y="' +
      top +
      '" width="' +
      plotWidth +
      '" height="' +
      plotHeight +
      '" fill="#1b2331"/>',
  );
  for (const c of h.cells) {
    const xi = timeIndex.get(c.time)!;
    const yi = Math.round((c.priceFrom - h.prices[0]!) / h.priceStep);
    const x = left + xi * cw;
    const y = top + (h.prices.length - 1 - yi) * ch;
    const tip =
      timeLabel(c.time) +
      " UTC | Price " +
      priceLabel(c.priceFrom) +
      " to " +
      priceLabel(c.priceTo) +
      " | " +
      c.count +
      " liquidations | Long " +
      compact(c.long) +
      " | Short " +
      compact(c.short) +
      (c.unknown ? " | Unknown " + compact(c.unknown) : "") +
      " " +
      h.currency;
    parts.push(
      '<rect x="' +
        (x + 0.5).toFixed(2) +
        '" y="' +
        (y + 0.5).toFixed(2) +
        '" width="' +
        Math.max(0.5, cw - 1).toFixed(2) +
        '" height="' +
        Math.max(0.5, ch - 1).toFixed(2) +
        '" fill="' +
        colour(c.total) +
        '"><title>' +
        escape(tip) +
        "</title></rect>",
    );
  }
  const yEvery = Math.ceil(h.prices.length / 20);
  h.prices.forEach((p, i) => {
    if (i % yEvery !== 0) return;
    const y = top + (h.prices.length - i) * ch;
    parts.push(
      '<text x="' +
        (left - 8) +
        '" y="' +
        (y + 4).toFixed(2) +
        '" text-anchor="end" font-size="12">' +
        priceLabel(p) +
        "</text>",
    );
  });
  const xEvery = Math.ceil(h.times.length / 12);
  h.times.forEach((t, i) => {
    if (i % xEvery !== 0) return;
    const x = left + i * cw;
    const y = top + plotHeight + 18;
    parts.push(
      '<text transform="translate(' +
        x.toFixed(2) +
        " " +
        y +
        ') rotate(40)" font-size="12">' +
        timeLabel(t) +
        "</text>",
    );
  });
  parts.push(
    '<text x="' +
      left +
      '" y="' +
      (height - 65) +
      '" font-size="12">Time (UTC), ' +
      h.minutes +
      " minute intervals. Vertical axis: liquidation price, lower boundary of each interval.</text>",
  );
  for (let i = 0; i < 10; i++) {
    const v = Math.expm1((Math.log1p(max) * i) / 9);
    parts.push(
      '<rect x="' +
        (left + i * 25) +
        '" y="' +
        (height - 45) +
        '" width="25" height="14" fill="' +
        colour(v) +
        '"/>',
    );
  }
  parts.push(
    '<text x="' +
      (left + 262) +
      '" y="' +
      (height - 33) +
      '" font-size="12">0 to ' +
      compact(max) +
      " " +
      h.currency +
      ", logarithmic colour scale. Dark cells: no recorded liquidations.</text>",
  );
  parts.push("</g></svg>");
  return parts.join("\n");
}

export async function collectStream(options: {
  asset: string;
  exchanges: Exchange[];
  seconds: number;
  signal?: AbortSignal;
}): Promise<Collection> {
  const { asset } = options;
  const data = new Map<string, Liquidation>();
  const sources = new Map<Exchange, SourceResult>(
    options.exchanges.map((exchange) => [
      exchange,
      { exchange, records: 0, rejected: 0 },
    ]),
  );
  const closers: (() => void)[] = [];
  const sequence = new Map<Exchange, number>();
  const fail = (exchange: Exchange, e: unknown): void => {
    const source = sources.get(exchange)!;
    source.error = errorText(e);
  };
  const emit = (l: Liquidation): void => {
    const source = sources.get(l.exchange)!;
    if (!valid(l)) {
      source.rejected++;
      return;
    }
    const key = l.exchange + ":" + l.id;
    if (!data.has(key) && data.size >= 100000) {
      source.error = "Stopped recording at 100,000 liquidations.";
      return;
    }
    data.set(key, l);
  };
  const next = (exchange: Exchange): number => {
    const value = (sequence.get(exchange) ?? 0) + 1;
    sequence.set(exchange, value);
    return value;
  };
  let finished = false;
  try {
    const starts: Promise<unknown>[] = [];
    if (options.exchanges.includes("binance")) {
      const ws = new BinanceWebsocket({ beautify: true }, quietLogger);
      closers.push(() => ws.closeAll());
      ws.on("exception", () =>
        fail("binance", new Error("Binance WebSocket error.")),
      );
      ws.on("formattedMessage", (message) => {
        if (finished || !isWsFormattedForceOrder(message)) return;
        const o = message.liquidationOrder;
        if (o.symbol !== asset + "USDT") return;
        const filled = Number(o.orderFilledAccumulatedQuantity);
        if (filled <= 0) return;
        const price = Number(o.averagePrice) || Number(o.price);
        const time = Number(o.orderTradeTime) || Number(message.eventTime);
        emit(
          make(
            "binance",
            asset,
            o.symbol,
            [o.symbol, time, o.side, price, filled].join(":"),
            time,
            opposite(o.side),
            price,
            filled,
          ),
        );
      });
      starts.push(
        Promise.resolve(
          ws.subscribeSymbolLiquidationOrders(asset + "USDT", "usdm"),
        ).catch((e: unknown) => fail("binance", e)),
      );
    }
    if (options.exchanges.includes("bybit")) {
      const ws = new BybitWebsocket({}, quietLogger);
      closers.push(() => ws.closeAll());
      ws.on("exception", () =>
        fail("bybit", new Error("Bybit WebSocket error.")),
      );
      ws.on("update", (message: unknown) => {
        if (finished || !isWsAllLiquidationEvent(message)) return;
        for (const item of message.data) {
          if (item.s !== asset + "USDT") continue;
          emit(
            make(
              "bybit",
              asset,
              item.s,
              [item.s, item.T, Date.now(), next("bybit"), randomUUID()].join(
                ":",
              ),
              num(item.T),
              direct(item.S),
              num(item.p),
              num(item.v),
            ),
          );
        }
      });
      starts.push(
        Promise.all(
          ws.subscribeV5("allLiquidation." + asset + "USDT", "linear"),
        ).catch((e: unknown) => fail("bybit", e)),
      );
    }
    if (options.exchanges.includes("okx")) {
      starts.push(
        (async () => {
          const symbol = asset + "-USDT-SWAP";
          const instruments: Instrument[] =
            await new OkxClient().getInstruments({
              instType: "SWAP",
              instId: symbol,
            });
          const instrument = instruments[0];
          if (!instrument || instrument.ctType !== "linear")
            throw new Error("OKX has no linear USDT swap for " + asset + ".");
          const multiplier =
            num(instrument.ctVal) * num(instrument.ctMult || "1");
          if (!Number.isFinite(multiplier) || multiplier <= 0)
            throw new Error("OKX returned an invalid contract multiplier.");
          if (finished) return;
          const ws = new OkxWebsocket({}, quietLogger);
          closers.push(() => ws.closeAll());
          ws.on("exception", () =>
            fail("okx", new Error("OKX WebSocket error.")),
          );
          ws.on("update", (message: unknown) => {
            if (
              finished ||
              !isRecord(message) ||
              !isRecord(message.arg) ||
              message.arg.channel !== "liquidation-orders"
            )
              return;
            for (const item of list(message.data)) {
              if (!isRecord(item) || item.instId !== symbol) continue;
              for (const detail of list(item.details)) {
                if (!isRecord(detail)) continue;
                const pos = str(detail.posSide);
                const side =
                  pos === "long" || pos === "short"
                    ? pos
                    : opposite(str(detail.side));
                emit(
                  make(
                    "okx",
                    asset,
                    symbol,
                    [symbol, str(detail.ts), next("okx"), randomUUID()].join(
                      ":",
                    ),
                    num(detail.ts),
                    side,
                    num(detail.bkPx),
                    num(detail.sz) * multiplier,
                  ),
                );
              }
            }
          });
          await Promise.all(
            ws.subscribe([{ channel: "liquidation-orders", instType: "SWAP" }]),
          );
        })().catch((e: unknown) => fail("okx", e)),
      );
    }
    let stop!: () => void;
    const stopped = new Promise<void>((r) => {
      stop = r;
    });
    const timer = setTimeout(stop, options.seconds * 1000);
    const abort = (): void => stop();
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) stop();
    try {
      await stopped;
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
    }
  } finally {
    finished = true;
    for (const close of closers) close();
  }
  const liquidations = mergeLiquidations([...data.values()]);
  for (const source of sources.values())
    source.records = liquidations.filter(
      (l) => l.exchange === source.exchange,
    ).length;
  return { liquidations, sources: [...sources.values()] };
}

export interface LiquidationHeatmapRequest {
  symbol?: string;
  exchanges?: Exchange[];
  pages?: number;
  hyperliquidWallets?: string[];
  seconds?: number;
  minutes?: number;
  priceStep?: number;
  side?: "long" | "short";
  minValue?: number;
  maxCells?: number;
  includeChart?: boolean;
}

export async function getLiquidationHeatmap(
  input: LiquidationHeatmapRequest = {},
  signal?: AbortSignal,
) {
  const asset = (input.symbol ?? "BTC").toUpperCase();
  if (!/^[A-Z0-9]{1,20}$/.test(asset))
    throw new Error("symbol must be one base asset, such as BTC or ETH.");
  const wallets = [
    ...new Set((input.hyperliquidWallets ?? []).map((w) => w.toLowerCase())),
  ];
  if (
    wallets.length > 10 ||
    wallets.some((w) => !/^0x[0-9a-fA-F]{40}$/.test(w))
  )
    throw new Error(
      "hyperliquidWallets accepts up to 10 public Hyperliquid addresses.",
    );
  const selected = [
    ...new Set<Exchange>(
      input.exchanges ??
        (wallets.length
          ? ["hyperliquid", "bitget", "gateio", "htx"]
          : ["bitget", "gateio", "htx"]),
    ),
  ];
  if (!selected.length || selected.some((e) => !isExchange(e)))
    throw new Error("Select at least one supported exchange.");
  if (selected.includes("hyperliquid") && !wallets.length)
    throw new Error("Hyperliquid requires hyperliquidWallets.");
  signal?.throwIfAborted();

  const live = selected.filter((e) => ["binance", "bybit", "okx"].includes(e));
  const historical = selected.filter((e) => !live.includes(e));
  const empty = (): Collection => ({ liquidations: [], sources: [] });
  const [history, stream] = await Promise.all([
    historical.length
      ? collectHistory({
          asset,
          exchanges: historical,
          pages: input.pages ?? 1,
          wallets,
        })
      : Promise.resolve(empty()),
    live.length
      ? collectStream({
          asset,
          exchanges: live,
          seconds: input.seconds ?? 10,
          ...(signal ? { signal } : {}),
        })
      : Promise.resolve(empty()),
  ]);
  signal?.throwIfAborted();

  const liquidations = mergeLiquidations(
    history.liquidations,
    stream.liquidations,
  );
  const sources = [...history.sources, ...stream.sources];
  const maxCells = input.maxCells ?? 100;
  const rendered: { currency: Currency; svg: string }[] = [];
  const heatmaps = (["USDT", "USDC"] as const).flatMap((currency) => {
    if (!liquidations.some((l) => l.currency === currency)) return [];
    const h = buildHeatmap(liquidations, {
      asset,
      currency,
      ...(input.minutes !== undefined ? { minutes: input.minutes } : {}),
      ...(input.priceStep !== undefined ? { priceStep: input.priceStep } : {}),
      ...(input.side ? { side: input.side } : {}),
      ...(input.minValue !== undefined ? { minValue: input.minValue } : {}),
    });
    if (input.includeChart) rendered.push({ currency, svg: renderSvg(h) });
    const cells = [...h.cells]
      .sort((a, b) => b.total - a.total || a.time - b.time)
      .slice(0, maxCells)
      .map((c) => ({
        ...c,
        startTime: new Date(c.time).toISOString(),
        endTime: new Date(c.time + h.minutes * 60000).toISOString(),
      }));
    return [
      {
        currency,
        minutes: h.minutes,
        priceStep: h.priceStep,
        startTime: h.times.length ? new Date(h.times[0]!).toISOString() : null,
        endTime: h.times.length
          ? new Date(
              h.times[h.times.length - 1]! + h.minutes * 60000,
            ).toISOString()
          : null,
        records: h.records,
        long: h.long,
        short: h.short,
        unknown: h.unknown,
        total: h.total,
        byExchange: h.byExchange,
        cellCount: h.cells.length,
        cells,
        truncated: cells.length < h.cells.length,
        largest: h.largest,
      },
    ];
  });
  return {
    data: {
      symbol: asset,
      succeeded: sources.filter((s) => !s.error).length,
      sources,
      heatmaps,
      note: "Recorded liquidations only. USDT and USDC values are separate. Each exchange returns a limited history, and live sources record only during this call.",
    },
    charts: rendered,
  };
}
