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

async function loadDivergenceKlines(
  exchange: ExchangeId, symbol: string, interval: KlineInterval, limit: number, market?: MarketKind
): Promise<KlineResult> {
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


const TYPES = [
  "regular-bullish",
  "regular-bearish",
  "hidden-bullish",
  "hidden-bearish",
] as const;
type DivergenceType = (typeof TYPES)[number];

interface Pivot {
  index: number;
  kind: "low" | "high";
  time: string;
  confirmedAt: string;
  confirmedIndex: number;
  price: number;
  rsi: number;
}

interface Divergence {
  id: string;
  type: DivergenceType;
  previousTime: string;
  time: string;
  confirmedAt: string;
  previousPrice: number;
  price: number;
  previousRsi: number;
  rsi: number;
  priceChangePercent: number;
  rsiChange: number;
  barsBetween: number;
  invalidatedAt: string | null;
}

interface Bar {
  time: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  rsi: number | null;
}

interface PivotOptions {
  period: number;
  left: number;
  right: number;
  minGap: number;
  maxGap: number;
  minChange: number;
  source: "close" | "high-low";
  types: readonly DivergenceType[];
}

function rsiValue(gain: number, loss: number): number {
  if (loss === 0) return gain === 0 ? 50 : 100;
  return 100 - 100 / (1 + gain / loss);
}

function analyseSegment(candles: Candle[], o: PivotOptions) {
  const interval = candles[0]?.interval ?? "1h";
  const step = INTERVAL_MS[interval];
  const values: (number | null)[] = candles.map(() => null);
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < candles.length; i++) {
    const change = candles[i]!.close - candles[i - 1]!.close;
    const up = Math.max(change, 0);
    const down = Math.max(-change, 0);
    if (i <= o.period) {
      gain += up / o.period;
      loss += down / o.period;
    } else {
      gain = (gain * (o.period - 1) + up) / o.period;
      loss = (loss * (o.period - 1) + down) / o.period;
    }
    if (i >= o.period) values[i] = rsiValue(gain, loss);
  }

  const bars: Bar[] = candles.map((c, i) => ({
    time: iso(c.timestamp),
    timestamp: c.timestamp,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: c.volume,
    rsi: values[i] ?? null,
  }));
  const pivots: Pivot[] = [];
  const divergences: Divergence[] = [];

  for (const kind of ["low", "high"] as const) {
    const price = (i: number): number => {
      const c = candles[i]!;
      if (o.source === "close") return c.close;
      return kind === "low" ? c.low : c.high;
    };
    let previous: Pivot | undefined;
    for (let i = o.left; i + o.right < candles.length; i++) {
      const rsi = values[i];
      if (rsi === null || rsi === undefined) continue;
      let isPivot = true;
      for (let j = i - o.left; j < i; j++) {
        const earlier = values[j];
        if (earlier === null || earlier === undefined) {
          isPivot = false;
          break;
        }
        if (kind === "low" ? !(rsi < earlier) : !(rsi > earlier)) {
          isPivot = false;
          break;
        }
      }
      if (!isPivot) continue;
      for (let j = i + 1; j <= i + o.right; j++) {
        const later = values[j]!;
        if (kind === "low" ? !(rsi <= later) : !(rsi >= later)) {
          isPivot = false;
          break;
        }
      }
      if (!isPivot) continue;
      const c = candles[i]!;
      const confirmed = candles[i + o.right]!;
      const pivot: Pivot = {
        index: i,
        kind,
        time: iso(c.timestamp),
        confirmedAt: iso(confirmed.timestamp + step),
        confirmedIndex: i + o.right,
        price: price(i),
        rsi,
      };
      pivots.push(pivot);
      const p = previous;
      previous = pivot;
      if (!p) continue;
      const gap = i - p.index;
      if (gap < o.minGap || gap > o.maxGap) continue;
      const rsiChange = pivot.rsi - p.rsi;
      if (Math.abs(rsiChange) < o.minChange) continue;

      let type: DivergenceType | undefined;
      if (kind === "low") {
        if (pivot.price < p.price && rsiChange > 0) type = "regular-bullish";
        if (pivot.price > p.price && rsiChange < 0) type = "hidden-bullish";
      } else {
        if (pivot.price > p.price && rsiChange < 0) type = "regular-bearish";
        if (pivot.price < p.price && rsiChange > 0) type = "hidden-bearish";
      }
      if (!type || !o.types.includes(type)) continue;

      // A regular divergence ends when a later close passes the second pivot's price.
      let invalidatedAt: string | null = null;
      if (type === "regular-bullish" || type === "regular-bearish") {
        for (let j = i + 1; j < candles.length; j++) {
          const close = candles[j]!.close;
          if (
            (kind === "low" && close < pivot.price) ||
            (kind === "high" && close > pivot.price)
          ) {
            invalidatedAt = iso(candles[j]!.timestamp + step);
            break;
          }
        }
      }
      divergences.push({
        id: type + ":" + pivot.time,
        type,
        previousTime: p.time,
        time: pivot.time,
        confirmedAt: pivot.confirmedAt,
        previousPrice: p.price,
        price: pivot.price,
        previousRsi: p.rsi,
        rsi: pivot.rsi,
        priceChangePercent: ((pivot.price - p.price) / p.price) * 100,
        rsiChange,
        barsBetween: gap,
        invalidatedAt,
      });
    }
  }
  pivots.sort((a, b) => a.index - b.index);
  divergences.sort(
    (a, b) =>
      Date.parse(a.confirmedAt) - Date.parse(b.confirmedAt) ||
      a.id.localeCompare(b.id),
  );
  return { bars, pivots, divergences };
}

function detectDivergences(candles: Candle[], o: PivotOptions) {
  const sorted = [...candles].sort((a, b) => a.timestamp - b.timestamp);
  const segments: Candle[][] = [];
  for (const c of sorted) {
    const segment = segments.at(-1);
    const last = segment?.at(-1);
    if (!segment || !last) {
      segments.push([c]);
    } else if (c.timestamp === last.timestamp) {
      throw new Error("Duplicate candle at " + iso(c.timestamp));
    } else if (c.timestamp - last.timestamp !== INTERVAL_MS[last.interval]) {
      segments.push([c]);
    } else {
      segment.push(c);
    }
  }
  const bars: Bar[] = [];
  const divergences: Divergence[] = [];
  let pivotCount = 0;
  for (const segment of segments) {
    const r = analyseSegment(segment, o);
    bars.push(...r.bars);
    divergences.push(...r.divergences);
    pivotCount += r.pivots.length;
  }
  divergences.sort(
    (a, b) =>
      Date.parse(a.confirmedAt) - Date.parse(b.confirmedAt) ||
      a.id.localeCompare(b.id),
  );
  return { bars, divergences, pivotCount, segments: segments.length };
}




export const RSI_DIVERGENCE_TYPES = TYPES;
export type RsiDivergenceType = (typeof TYPES)[number];

export interface RsiDivergenceInput {
  symbol?: string;
  exchanges?: ExchangeId[];
  interval?: KlineInterval;
  count?: number;
  period?: number;
  pivot?: number;
  source?: "close" | "high-low";
  types?: RsiDivergenceType[];
  minChange?: number;
  market?: MarketKind;
  limit?: number;
  includeSeries?: boolean;
}

export function analyseCrossExchangeDivergence(input: MarketCandle[], interval: KlineInterval,
  options: RsiDivergenceInput = {}, end = Math.floor(Date.now() / INTERVAL_MS[interval]) * INTERVAL_MS[interval]) {
  const step = INTERVAL_MS[interval];
  const count = options.count ?? 200;
  const period = options.period ?? 14;
  const pivot = options.pivot ?? 5;
  const start = end - count * step;
  const warmup = Math.max(period * 4, 30);
  const from = start - warmup * step;
  const map = new Map<number, Candle>();
  let invalidCandles = 0;
  for (const c of input) {
    if (c.openTimeMs < from || c.openTimeMs >= end) continue;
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
  if (candles.length < period + 2 * pivot + 1) throw new Error("Not enough closed candles to detect RSI divergence");
  const a = detectDivergences(candles, {
    period, left: pivot, right: pivot, minGap: pivot, maxGap: 60,
    minChange: options.minChange ?? 1, source: options.source ?? "close",
    types: options.types ?? TYPES
  });
  const found = a.divergences.filter(d => Date.parse(d.time) >= start);
  const selected = a.bars.filter(b => b.timestamp >= start);
  const latest = a.bars.at(-1)!;
  return {
    candleCount: selected.length,
    missingCandles: Math.max(0, count - selected.length),
    warmupCandles: candles.length - selected.length,
    invalidCandles,
    stale: latest.timestamp + step < end,
    latest: { time: latest.time, close: latest.close, rsi: latest.rsi },
    totalDivergences: found.length,
    divergences: found.slice(-(options.limit ?? 10)).reverse(),
    ...(options.includeSeries ? { series: selected.map(b => ({ time: b.time, close: b.close, rsi: b.rsi })) } : {})
  };
}

export async function getCrossExchangeRsiDivergence(
  input: RsiDivergenceInput = {},
  loader: typeof fetchKlines = loadDivergenceKlines,
  now = Date.now()
) {
  const symbol = (input.symbol ?? "BTC").trim();
  const exchanges = [...new Set<ExchangeId>(input.exchanges ?? ALL_EXCHANGES)];
  const interval = input.interval ?? "1h";
  const count = input.count ?? 200;
  const period = input.period ?? 14;
  const pivot = input.pivot ?? 5;
  const limit = input.limit ?? 10;
  if (!symbol || symbol.length > 50) throw new Error("Provide a symbol of 1 to 50 characters");
  if (!exchanges.length || exchanges.length > 10 || exchanges.some(e => !ALL_EXCHANGES.includes(e)))
    throw new Error("Provide between 1 and 10 supported exchanges");
  if (!Object.prototype.hasOwnProperty.call(INTERVAL_MS, interval)) throw new Error("Unsupported interval");
  const check = (name: string, value: number, min: number, max: number) => {
    if (!Number.isInteger(value) || value < min || value > max)
      throw new Error(name + " must be an integer between " + min + " and " + max);
  };
  check("count", count, 30, 280);
  check("period", period, 2, 30);
  check("pivot", pivot, 1, 10);
  check("limit", limit, 1, 50);
  if (input.source !== undefined && !["close", "high-low"].includes(input.source)) throw new Error("Unsupported price source");
  if (input.types !== undefined && (!input.types.length || input.types.some(t => !TYPES.includes(t))))
    throw new Error("Specify at least one valid divergence type");
  if (input.minChange !== undefined && (!Number.isFinite(input.minChange) || input.minChange < 0 || input.minChange > 100))
    throw new Error("minChange must be between 0 and 100");
  const step = INTERVAL_MS[interval];
  const end = Math.floor(now / step) * step;
  const required = count + Math.max(period * 4, 30);
  if (required > 298)
    throw new Error("This selection needs " + required + " candles including RSI initialisation; the limit is 298. Reduce count.");
  const errors: { exchange: ExchangeId; error: string }[] = [];
  const settled = await Promise.all(exchanges.map(async exchange => {
    try {
      const loaded = await loader(exchange, symbol, interval, Math.min(498, required + 2), input.market);
      return {
        exchange, symbol: loaded.symbol, market: loaded.market,
        ...analyseCrossExchangeDivergence(loaded.candles, interval, input, end)
      };
    } catch (error) {
      errors.push({ exchange, error: formatExchangeError(error) });
      return null;
    }
  }));
  const results = settled.filter((r): r is NonNullable<typeof r> => r !== null);
  const agreement = TYPES.map(type => ({
    type,
    exchanges: results.flatMap(r => {
      const d = r.divergences[0];
      if (!d || d.type !== type || d.invalidatedAt || r.stale) return [];
      if (end - Date.parse(d.confirmedAt) > 20 * step) return [];
      return [r.exchange];
    })
  })).filter(g => g.exchanges.length > 0);
  return {
    symbol, interval, endTime: iso(end), requested: exchanges.length, succeeded: results.length,
    agreement, results, errors,
    notes: "Calculated separately for each exchange from closed candles using Wilder's RSI. Divergences are listed newest first. A pivot is confirmed after the following pivot candles close. Agreement groups recent divergences of the same type that were confirmed within the last 20 candles and have not been invalidated. Divergence does not predict future prices."
  };
}
