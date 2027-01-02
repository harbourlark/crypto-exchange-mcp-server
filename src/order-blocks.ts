import { SpotClient as HtxSpotClient } from "@siebly/htx-api";
import { SpotClient as KucoinSpotClient, type GetSpotKlinesRequest } from "kucoin-api";
import { RestClientV2 as BitgetClient, type SpotHistoricCandlesRequestV2 } from "bitget-api";
import type { KlineResult } from "./market-data.js";
import { formatExchangeError } from "./exchanges.js";
import { INTERVAL_MS, fetchKlines, type Candle as MarketCandle, type KlineInterval, type MarketKind } from "./market-data.js";
import { ALL_EXCHANGES, type ExchangeId } from "./types.js";

type Interval = KlineInterval;
const iso = (time: number): string => new Date(time).toISOString();

interface Candle {
  timestamp: number;
  interval: Interval;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}


const kucoinIntervals: Record<KlineInterval, GetSpotKlinesRequest["type"]> = {
  "1m": "1min", "5m": "5min", "15m": "15min", "1h": "1hour", "4h": "4hour", "1d": "1day"
};
const bitgetIntervals: Record<KlineInterval, SpotHistoricCandlesRequestV2["granularity"]> = {
  "1m": "1min",
  "5m": "5min",
  "15m": "15min",
  "1h": "1h",
  "4h": "4h",
  "1d": "1Dutc",
};

async function loadOrderBlocksKlines(
  exchange: ExchangeId, symbol: string, interval: KlineInterval, limit: number, market?: MarketKind
): Promise<KlineResult> {
  if (exchange === "htx" && interval === "1d") {
    // HTX native daily candles do not start at midnight UTC, so build UTC days from 4-hour candles.
    const reference = await fetchKlines(exchange, symbol, "4h", 1, market);
    const step = INTERVAL_MS["4h"];
    const day = INTERVAL_MS["1d"];
    const res = await new HtxSpotClient().getKlines({
      symbol: reference.symbol.toLowerCase(),
      period: "4hour",
      size: Math.min(2000, (limit + 2) * 6)
    });
    if (!Array.isArray(res.data)) throw new Error("HTX returned an invalid candle response");
    const groups = new Map<number, Map<number, MarketCandle>>();
    for (const k of res.data) {
      const t = Number(k.id) * 1000;
      const c: MarketCandle = {
        openTimeMs: t, openTime: iso(t), open: Number(k.open), high: Number(k.high),
        low: Number(k.low), close: Number(k.close), volume: Number(k.amount)
      };
      if (!Number.isFinite(t) || t % step !== 0) continue;
      const d = Math.floor(t / day) * day;
      let group = groups.get(d);
      if (!group) {
        group = new Map();
        groups.set(d, group);
      }
      group.set(t, c);
    }
    const candles: MarketCandle[] = [];
    for (const [d, group] of [...groups].sort((a, b) => a[0] - b[0])) {
      const parts = [...group.values()].sort((a, b) => a.openTimeMs - b.openTimeMs);
      if (parts.length !== 6) continue;
      candles.push({
        openTimeMs: d, openTime: iso(d),
        open: parts[0]!.open,
        high: Math.max(...parts.map(c => c.high)),
        low: Math.min(...parts.map(c => c.low)),
        close: parts[5]!.close,
        volume: parts.reduce((sum, c) => sum + c.volume, 0)
      });
    }
    const selected = candles.slice(-limit);
    return { ...reference, interval, candles: selected, count: selected.length };
  }

  const loaded = await fetchKlines(exchange, symbol, interval, limit, market);
  if (loaded.market !== "spot" || (exchange !== "kucoin" && exchange !== "bitget")) return loaded;
  const step = INTERVAL_MS[interval];
  const start = Math.floor(Date.now() / step) * step - (limit - 2) * step;
  const map = new Map(loaded.candles.map(c => [c.openTimeMs, c]));
  try {
    for (let page = 0; page < 5; page++) {
      const earliest = Math.min(...map.keys());
      if (!Number.isFinite(earliest) || earliest <= start) break;
      let rows: Array<Array<string | number>> = [];
      if (exchange === "kucoin") {
        const params: GetSpotKlinesRequest = {
          symbol: loaded.symbol, type: kucoinIntervals[interval],
          startAt: Math.floor(start / 1000), endAt: Math.floor(earliest / 1000)
        };
        rows = (await new KucoinSpotClient().getKlines(params)).data;
      } else {
        const params: SpotHistoricCandlesRequestV2 = {
          symbol: loaded.symbol, granularity: bitgetIntervals[interval],
          endTime: String(earliest), limit: "200"
        };
        rows = (await new BitgetClient().getSpotHistoricCandles(params)).data;
      }
      let added = 0;
      for (const row of rows ?? []) {
        const t = Number(row[0]) * (exchange === "kucoin" ? 1000 : 1);
        if (t < start || t >= earliest || map.has(t)) continue;
        map.set(t, {
          openTimeMs: t, openTime: iso(t),
          open: Number(row[1]),
          high: Number(exchange === "kucoin" ? row[3] : row[2]),
          low: Number(exchange === "kucoin" ? row[4] : row[3]),
          close: Number(exchange === "kucoin" ? row[2] : row[4]),
          volume: Number(row[5])
        });
        added++;
      }
      if (!added) break;
    }
  } catch {
    // Return the candles already received; missing candles are reported in the analysis.
  }
  const candles = [...map.values()].sort((a, b) => a.openTimeMs - b.openTimeMs);
  return { ...loaded, candles, count: candles.length };
}


interface OrderBlockOptions {
  structure: number;
  displacement: number;
}

interface TrackedOrderBlock {
  id: number;
  direction: "bullish" | "bearish";
  low: number;
  high: number;
  price: number;
  originTime: string;
  confirmedAt: string;
  confirmationIndex: number;
  breakLevel: number;
  displacement: number;
  retests: number;
  touching: boolean;
  lastRetest: string | null;
  invalidatedAt: string | null;
  breakerInvalidatedAt: string | null;
  fairValueGap: boolean;
}

interface OrderBlockEvent {
  id: string;
  type: "order-block-detected" | "order-block-retest" | "order-block-invalidated" | "breaker-invalidated";
  time: string;
  blockId: number;
  origin: string;
  direction: "bullish" | "bearish";
  low: number;
  high: number;
  close: number;
}

export function calculateOrderBlocks(input: Candle[], o: OrderBlockOptions) {
  const candles = [...input].sort((a, b) => a.timestamp - b.timestamp);
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i]!;
    if (i > 0 && c.timestamp === candles[i - 1]!.timestamp)
      throw new Error("Duplicate candle at " + iso(c.timestamp));
    if (
      ![c.timestamp, c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite) ||
      c.low <= 0 ||
      c.high < Math.max(c.open, c.close, c.low) ||
      c.low > Math.min(c.open, c.close) ||
      c.volume < 0
    )
      throw new Error("Invalid candle at " + iso(c.timestamp));
  }
  const contiguous = (a: Candle, b: Candle): boolean =>
    b.timestamp - a.timestamp === INTERVAL_MS[a.interval];
  const blocks: TrackedOrderBlock[] = [];
  const events: OrderBlockEvent[] = [];
  const used = new Set<number>();
  let atr = 0;
  let samples = 0;

  const emit = (type: OrderBlockEvent["type"], c: Candle, z: TrackedOrderBlock): void => {
    const time = iso(c.timestamp + INTERVAL_MS[c.interval]);
    const origin = z.originTime + ":" + z.direction;
    events.push({
      id: type + ":" + origin + ":" + time,
      type,
      time,
      blockId: z.id,
      origin,
      direction: z.direction,
      low: z.low,
      high: z.high,
      close: c.close,
    });
  };

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i]!;
    const previous = candles[i - 1];
    const canCompare = previous !== undefined && contiguous(previous, c);
    if (!canCompare) {
      atr = 0;
      samples = 0;
    }

    for (const z of blocks) {
      const bullish = z.direction === "bullish";
      if (z.breakerInvalidatedAt !== null) continue;
      if (z.invalidatedAt !== null) {
        if (bullish ? c.close > z.high : c.close < z.low) {
          z.breakerInvalidatedAt = iso(c.timestamp + INTERVAL_MS[c.interval]);
          emit("breaker-invalidated", c, z);
        }
        continue;
      }
      if (i === z.confirmationIndex + 1 && canCompare && i >= 2) {
        const before = candles[i - 2]!;
        if (bullish ? c.low > before.high : c.high < before.low) z.fairValueGap = true;
      }
      if (bullish ? c.close < z.low : c.close > z.high) {
        z.invalidatedAt = iso(c.timestamp + INTERVAL_MS[c.interval]);
        emit("order-block-invalidated", c, z);
        continue;
      }
      const overlap = bullish ? c.low <= z.high : c.high >= z.low;
      if (overlap && !z.touching) {
        z.retests++;
        z.lastRetest = iso(c.timestamp + INTERVAL_MS[c.interval]);
        emit("order-block-retest", c, z);
      }
      z.touching = overlap;
    }

    const body = c.close - c.open;
    if (samples >= 5 && i >= o.structure && Math.abs(body) > 0 && Math.abs(body) >= atr * o.displacement) {
      let complete = true;
      for (let j = Math.max(1, i - o.structure + 1); j <= i; j++) {
        if (!contiguous(candles[j - 1]!, candles[j]!)) complete = false;
      }
      const bullish = body > 0;
      const prior = candles.slice(i - o.structure, i);
      const breakLevel = bullish
        ? Math.max(...prior.map((b) => b.high))
        : Math.min(...prior.map((b) => b.low));
      if (complete && (bullish ? c.close > breakLevel : c.close < breakLevel)) {
        let originIndex = -1;
        for (let j = i - 1; j >= Math.max(0, i - 10); j--) {
          const b = candles[j]!;
          if (!contiguous(b, candles[j + 1]!)) break;
          if (bullish ? b.close < b.open : b.close > b.open) {
            originIndex = j;
            break;
          }
        }
        if (originIndex >= 0 && !used.has(originIndex)) {
          const origin = candles[originIndex]!;
          const beyond = bullish ? c.close > origin.high : c.close < origin.low;
          let crossed = false;
          for (let j = originIndex + 1; j <= i; j++) {
            const close = candles[j]!.close;
            if (bullish ? close < origin.low : close > origin.high) crossed = true;
          }
          if (beyond && !crossed) {
            used.add(originIndex);
            const twoBefore = candles[i - 2];
            const gap =
              twoBefore !== undefined &&
              i - 2 >= originIndex - 1 &&
              contiguous(twoBefore, candles[i - 1]!) &&
              canCompare &&
              (bullish ? c.low > twoBefore.high : c.high < twoBefore.low);
            const z: TrackedOrderBlock = {
              id: blocks.length + 1,
              direction: bullish ? "bullish" : "bearish",
              low: origin.low,
              high: origin.high,
              price: (origin.low + origin.high) / 2,
              originTime: iso(origin.timestamp),
              confirmedAt: iso(c.timestamp + INTERVAL_MS[c.interval]),
              confirmationIndex: i,
              breakLevel,
              displacement: Math.abs(body) / atr,
              retests: 0,
              touching: bullish ? c.low <= origin.high : c.high >= origin.low,
              lastRetest: null,
              invalidatedAt: null,
              breakerInvalidatedAt: null,
              fairValueGap: gap,
            };
            blocks.push(z);
            emit("order-block-detected", c, z);
          }
        }
      }
    }

    const trueRange = canCompare
      ? Math.max(c.high - c.low, Math.abs(c.high - previous.close), Math.abs(c.low - previous.close))
      : c.high - c.low;
    samples++;
    if (samples <= 14) atr += (trueRange - atr) / samples;
    else atr = (atr * 13 + trueRange) / 14;
  }

  const zones = blocks.map((z) => {
    const close = candles[candles.length - 1]!.close;
    const kind: "active" | "breaker" | "invalidated" =
      z.breakerInvalidatedAt !== null ? "invalidated" : z.invalidatedAt !== null ? "breaker" : "active";
    const edge = close > z.high ? z.high : close < z.low ? z.low : close;
    return {
      id: z.id,
      direction: z.direction,
      kind,
      low: z.low,
      high: z.high,
      price: z.price,
      originTime: z.originTime,
      confirmedAt: z.confirmedAt,
      breakLevel: z.breakLevel,
      displacement: z.displacement,
      retests: z.retests,
      lastRetest: z.lastRetest,
      invalidatedAt: z.invalidatedAt,
      breakerInvalidatedAt: z.breakerInvalidatedAt,
      fairValueGap: z.fairValueGap,
      distancePercent: ((edge - close) / close) * 100,
    };
  });
  const active = zones
    .filter((z) => z.kind === "active")
    .sort((a, b) => Math.abs(a.distancePercent) - Math.abs(b.distancePercent) || b.id - a.id);
  return {
    candles,
    zones,
    events,
    nearestBullish: active.find((z) => z.direction === "bullish") ?? null,
    nearestBearish: active.find((z) => z.direction === "bearish") ?? null,
  };
}

export interface OrderBlocksInput {
  symbol?: string;
  exchanges?: ExchangeId[];
  interval?: KlineInterval;
  market?: MarketKind;

  count?: number;
  structure?: number;
  displacement?: number;
  limit?: number;
  maxZones?: number;
  includeSeries?: boolean;
}

function levelSummary(input: Candle[], start: number, end: number, interval: Interval,
  options: { structure?: number; displacement?: number; limit?: number; maxZones?: number; includeSeries?: boolean }) {
  const step = INTERVAL_MS[interval];
  const structure = options.structure ?? 3;
  const displacement = options.displacement ?? 1.5;
  const a = calculateOrderBlocks(input, { structure, displacement });
  if (a.candles.length < structure + 6) throw new Error("Not enough closed candles for order blocks.");
  const latest = a.candles.at(-1)!;
  const stale = latest.timestamp !== end - step;
  const found = a.events.filter(e => Date.parse(e.time) > start);
  const priority = { active: 0, breaker: 1, invalidated: 2 };
  const zones = [...a.zones]
    .sort((p, q) => priority[p.kind] - priority[q.kind] || Math.abs(p.distancePercent) - Math.abs(q.distancePercent) || q.id - p.id)
    .slice(0, options.maxZones ?? 10)
    .sort((p, q) => q.price - p.price);
  return {
    stale,
    latest: { time: iso(latest.timestamp), close: latest.close },
    nearestBullish: stale ? null : a.nearestBullish,
    nearestBearish: stale ? null : a.nearestBearish,
    totalZones: a.zones.length,
    zones,
    totalEvents: found.length,
    events: found.slice(-(options.limit ?? 10)).reverse(),
    ...(options.includeSeries ? {
      series: a.candles.map(c => ({ time: iso(c.timestamp), open: c.open, high: c.high, low: c.low, close: c.close }))
    } : {})
  };
}

function validateLevels(o: { count?: number; structure?: number; displacement?: number; limit?: number; maxZones?: number }) {
  const check = (name: string, value: number, min: number, max: number) => {
    if (!Number.isInteger(value) || value < min || value > max)
      throw new Error(name + " must be an integer between " + min + " and " + max);
  };
  const count = o.count ?? 90;
  const structure = o.structure ?? 3;
  const displacement = o.displacement ?? 1.5;
  check("count", count, 10, 280);
  check("structure", structure, 1, 20);
  check("limit", o.limit ?? 10, 1, 50);
  check("maxZones", o.maxZones ?? 10, 1, 50);
  if (!Number.isFinite(displacement) || displacement < 0.1 || displacement > 10)
    throw new Error("displacement must be an ATR multiple between 0.1 and 10");
  if (count < structure + 6) throw new Error("count must be at least structure plus six");
}

export function analyseCrossExchangeOrderBlocks(input: MarketCandle[], interval: KlineInterval,
  options: OrderBlocksInput = {}, end = Math.floor(Date.now() / INTERVAL_MS[interval]) * INTERVAL_MS[interval]) {
  const step = INTERVAL_MS[interval];
  const count = options.count ?? 90;
  const start = end - count * step;
  const map = new Map<number, Candle>();
  let invalidCandles = 0;
  for (const c of input) {
    if (c.openTimeMs < start || c.openTimeMs >= end) continue;
    if (![c.openTimeMs, c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite) ||
        c.openTimeMs % step !== 0 || c.low <= 0 || c.volume < 0 ||
        c.high < Math.max(c.open, c.close, c.low) || c.low > Math.min(c.open, c.close)) {
      invalidCandles++;
      continue;
    }
    map.set(c.openTimeMs, { timestamp: c.openTimeMs, interval, open: c.open, high: c.high,
      low: c.low, close: c.close, volume: c.volume });
  }
  const candles = [...map.values()].sort((a, b) => a.timestamp - b.timestamp);
  return {
    candleCount: candles.length,
    missingCandles: Math.max(0, count - candles.length),
    invalidCandles,
    ...levelSummary(candles, start, end, interval, options)
  };
}

export async function getCrossExchangeOrderBlocks(
  input: OrderBlocksInput = {},
  loader: typeof fetchKlines = loadOrderBlocksKlines,
  now = Date.now()
) {
  const symbol = (input.symbol ?? "BTC").trim();
  const exchanges = [...new Set<ExchangeId>(input.exchanges ?? ALL_EXCHANGES)];
  const interval = input.interval ?? "1d";
  const count = input.count ?? 90;
  const structure = input.structure ?? 3;
  const displacement = input.displacement ?? 1.5;
  const maxZones = input.maxZones ?? 10;
  if (!symbol || symbol.length > 50) throw new Error("Provide a symbol of 1 to 50 characters");
  if (!exchanges.length || exchanges.length > 10 || exchanges.some(e => !ALL_EXCHANGES.includes(e)))
    throw new Error("Provide between 1 and 10 supported exchanges");
  if (!Object.prototype.hasOwnProperty.call(INTERVAL_MS, interval)) throw new Error("Unsupported interval");
  validateLevels(input);
  const step = INTERVAL_MS[interval];
  const end = Math.floor(now / step) * step;
  const errors: { exchange: ExchangeId; error: string }[] = [];
  const settled = await Promise.all(exchanges.map(async exchange => {
    try {
      const loaded = await loader(exchange, symbol, interval, count + 2, input.market);
      const result = { exchange, symbol: loaded.symbol, market: loaded.market,
        ...analyseCrossExchangeOrderBlocks(loaded.candles, interval, input, end) };
      const all = analyseCrossExchangeOrderBlocks(loaded.candles, interval, { ...input, maxZones: count, includeSeries: false }, end);
      return { result, allZones: all.zones };
    } catch (error) {
      errors.push({ exchange, error: formatExchangeError(error) });
      return null;
    }
  }));
  const successful = settled.filter((r): r is NonNullable<typeof r> => r !== null);
  const results = successful.map(r => r.result);
  const candidates = successful.filter(r => !r.result.stale)
    .flatMap(r => r.allZones.filter(z => z.kind === 'active').map(z => ({ exchange: r.result.exchange, direction: z.direction, price: z.price, low: z.low, high: z.high })))
    .sort((a, b) => a.price - b.price);
  const clusters: (typeof candidates)[] = [];
  for (const candidate of candidates) {
    const cluster = clusters.find(items => items[0]!.direction === candidate.direction &&
      !items.some(c => c.exchange === candidate.exchange) &&
      Math.max(candidate.low, ...items.map(c => c.low)) <= Math.min(candidate.high, ...items.map(c => c.high)));
    if (cluster) cluster.push(candidate);
    else clusters.push([candidate]);
  }
  const sharedZones = clusters.filter(c => c.length >= 2).map(c => {
    const low = Math.max(...c.map(z => z.low));
    const high = Math.min(...c.map(z => z.high));
    return { direction: c[0]!.direction, price: (low + high) / 2, low, high, exchanges: c.map(z => z.exchange) };
  }).sort((a, b) => b.exchanges.length - a.exchanges.length || b.price - a.price);

  return {
    symbol, interval, structure, displacement, endTime: iso(end), requested: exchanges.length, succeeded: results.length,
    totalSharedZones: sharedZones.length,
    sharedZones: sharedZones.slice(0, maxZones),
    results, errors,
    notes: "Calculated from closed candles. An order block is the high-to-low range of the last opposing candle before a large move measured against average true range. Active, breaker and invalidated order blocks are distinguished by later closes. Shared zones are overlapping price ranges of active order blocks with the same direction on different exchanges."
  };
}
