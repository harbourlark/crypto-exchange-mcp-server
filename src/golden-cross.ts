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

async function loadGoldenCrossKlines(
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


interface CrossoverOptions {
  fast: number;
  slow: number;
  average: "sma" | "ema";
}
interface Bar {
  time: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  fast: number | null;
  slow: number | null;
  differencePercent: number | null;
}
interface Crossover {
  id: string;
  type: "golden-cross" | "death-cross";
  time: string;
  confirmedAt: string;
  close: number;
  fast: number;
  slow: number;
  volumeRatio: number | null;
  reversedAt: string | null;
  barsUntilReversal: number | null;
}

function movingAverage(
  closes: number[],
  period: number,
  kind: "sma" | "ema",
): (number | null)[] {
  const result: (number | null)[] = [];
  let sum = 0;
  let ema = 0;
  const alpha = 2 / (period + 1);
  for (let i = 0; i < closes.length; i++) {
    const close = closes[i]!;
    sum += close;
    if (i >= period) sum -= closes[i - period]!;
    if (i < period - 1) {
      result.push(null);
    } else if (kind === "sma") {
      result.push(sum / period);
    } else {
      ema = i === period - 1 ? sum / period : ema + alpha * (close - ema);
      result.push(ema);
    }
  }
  return result;
}

export function detectCrossovers(candles: Candle[], o: CrossoverOptions) {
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
  const crossovers: Crossover[] = [];
  for (const segment of segments) {
    const closes = segment.map((c) => c.close);
    const fast = movingAverage(closes, o.fast, o.average);
    const slow = movingAverage(closes, o.slow, o.average);
    let direction = 0;
    let previous: { event: Crossover; index: number } | undefined;
    for (let i = 0; i < segment.length; i++) {
      const c = segment[i]!;
      const f = fast[i] ?? null;
      const s = slow[i] ?? null;
      bars.push({
        time: iso(c.timestamp),
        timestamp: c.timestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
        fast: f,
        slow: s,
        differencePercent:
          f !== null && s !== null && s !== 0 ? ((f - s) / s) * 100 : null,
      });
      if (f === null || s === null) continue;
      const difference = f - s;
      // Ignore floating-point noise when both averages are mathematically equal.
      const scale = Math.max(Math.abs(f), Math.abs(s), 1e-300);
      const sign =
        Math.abs(difference) <= scale * 1e-12 ? 0 : Math.sign(difference);
      if (sign === 0) continue;
      if (direction !== 0 && sign !== direction) {
        const type = sign > 0 ? "golden-cross" : "death-cross";
        const confirmedAt = iso(c.timestamp + INTERVAL_MS[c.interval]);
        let volumeRatio: number | null = null;
        if (i >= 20) {
          const mean =
            segment.slice(i - 20, i).reduce((sum, x) => sum + x.volume, 0) / 20;
          if (mean > 0) volumeRatio = c.volume / mean;
        }
        if (previous) {
          previous.event.reversedAt = confirmedAt;
          previous.event.barsUntilReversal = i - previous.index;
        }
        const event: Crossover = {
          id: type + ":" + c.timestamp,
          type,
          time: iso(c.timestamp),
          confirmedAt,
          close: c.close,
          fast: f,
          slow: s,
          volumeRatio,
          reversedAt: null,
          barsUntilReversal: null,
        };
        crossovers.push(event);
        previous = { event, index: i };
      }
      direction = sign;
    }
  }
  const last = bars.at(-1);
  const finalSegment = segments.at(-1) ?? [];
  const state: "above" | "below" | "equal" | "unavailable" =
    !last || last.fast === null || last.slow === null
      ? "unavailable"
      : last.fast > last.slow
        ? "above"
        : last.fast < last.slow
          ? "below"
          : "equal";
  let stateBars = 0;
  if (state !== "unavailable") {
    for (let i = bars.length - 1; i >= bars.length - finalSegment.length; i--) {
      const b = bars[i]!;
      if (b.fast === null || b.slow === null) break;
      const current =
        b.fast > b.slow ? "above" : b.fast < b.slow ? "below" : "equal";
      if (current !== state) break;
      stateBars++;
    }
  }
  return {
    bars,
    crossovers,
    state,
    stateBars,
    segments: segments.length,
  };
}


export interface GoldenCrossInput {
  symbol?: string;
  exchanges?: ExchangeId[];
  interval?: KlineInterval;
  count?: number;
  fast?: number;
  slow?: number;
  average?: "sma" | "ema";
  market?: MarketKind;
  limit?: number;
  includeSeries?: boolean;
}

export function analyseCrossExchangeGoldenCross(input: MarketCandle[], interval: KlineInterval,
  options: GoldenCrossInput = {}, end = Math.floor(Date.now() / INTERVAL_MS[interval]) * INTERVAL_MS[interval]) {
  const step = INTERVAL_MS[interval];
  const count = options.count ?? 90;
  const fast = options.fast ?? 50;
  const slow = options.slow ?? 200;
  const average = options.average ?? "sma";
  const start = end - count * step;
  const warmup = slow;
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
  if (candles.length < slow + 1) throw new Error("Not enough closed candles for the slow moving average");
  const a = detectCrossovers(candles, { fast, slow, average });
  const found = a.crossovers.filter(d => Date.parse(d.time) >= start);
  const selected = a.bars.filter(b => b.timestamp >= start);
  const latest = a.bars.at(-1)!;
  return {
    candleCount: selected.length,
    missingCandles: Math.max(0, count - selected.length),
    warmupCandles: candles.length - selected.length,
    invalidCandles,
    stale: latest.timestamp + step < end,
    latest: {
      time: latest.time, close: latest.close, fast: latest.fast, slow: latest.slow,
      differencePercent: latest.differencePercent,
      fastIs: latest.timestamp + step < end ? "unavailable" as const : a.state
    },
    totalCrossovers: found.length,
    crossovers: found.slice(-(options.limit ?? 10)).reverse(),
    ...(options.includeSeries ? { series: selected.map(b => ({ time: b.time, close: b.close, fast: b.fast, slow: b.slow })) } : {})
  };
}

export async function getCrossExchangeGoldenCross(
  input: GoldenCrossInput = {},
  loader: typeof fetchKlines = loadGoldenCrossKlines,
  now = Date.now()
) {
  const symbol = (input.symbol ?? "BTC").trim();
  const exchanges = [...new Set<ExchangeId>(input.exchanges ?? ALL_EXCHANGES)];
  const interval = input.interval ?? "1d";
  const count = input.count ?? 90;
  const fast = input.fast ?? 50;
  const slow = input.slow ?? 200;
  const average = input.average ?? "sma";
  const limit = input.limit ?? 10;
  if (!symbol || symbol.length > 50) throw new Error("Provide a symbol of 1 to 50 characters");
  if (!exchanges.length || exchanges.length > 10 || exchanges.some(e => !ALL_EXCHANGES.includes(e)))
    throw new Error("Provide between 1 and 10 supported exchanges");
  if (!Object.prototype.hasOwnProperty.call(INTERVAL_MS, interval)) throw new Error("Unsupported interval");
  const check = (name: string, value: number, min: number, max: number) => {
    if (!Number.isInteger(value) || value < min || value > max)
      throw new Error(name + " must be an integer between " + min + " and " + max);
  };
  check("count", count, 10, 280);
  check("fast", fast, 2, 287);
  check("slow", slow, 3, 288);
  check("limit", limit, 1, 50);
  if (fast >= slow) throw new Error("fast must be smaller than slow");
  if (average !== "sma" && average !== "ema") throw new Error("Unsupported average");
  const step = INTERVAL_MS[interval];
  const end = Math.floor(now / step) * step;
  const required = count + slow;
  if (required > 298)
    throw new Error("This selection needs " + required + " candles including moving average initialisation; the limit is 298. Reduce count.");
  const errors: { exchange: ExchangeId; error: string }[] = [];
  const settled = await Promise.all(exchanges.map(async exchange => {
    try {
      const loaded = await loader(exchange, symbol, interval, Math.min(498, required + 2), input.market);
      return {
        exchange, symbol: loaded.symbol, market: loaded.market,
        ...analyseCrossExchangeGoldenCross(loaded.candles, interval, input, end)
      };
    } catch (error) {
      errors.push({ exchange, error: formatExchangeError(error) });
      return null;
    }
  }));
  const results = settled.filter((r): r is NonNullable<typeof r> => r !== null);
  const states = ["above", "below", "equal", "unavailable"] as const;
  const comparison = Object.fromEntries(states.map(state => [
    state, results.filter(r => r.latest.fastIs === state).map(r => r.exchange)
  ]));
  return {
    symbol, interval, fast, slow, average, endTime: iso(end), requested: exchanges.length, succeeded: results.length,
    comparison, results, errors,
    notes: "Calculated separately for each exchange from closed candles. A golden cross occurs when the fast moving average crosses above the slow moving average; a death cross is the opposite. Crossovers are listed newest first. Both averages restart after a missing candle."
  };
}
