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

async function loadMacdKlines(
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


interface MacdOptions {
  fast: number;
  slow: number;
  signal: number;
  pivot: number;
}
type SeriesValue = number | null;
interface Bar {
  time: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  fastEma: SeriesValue;
  slowEma: SeriesValue;
  macd: SeriesValue;
  signal: SeriesValue;
  histogram: SeriesValue;
  macdPercent: SeriesValue;
}
type EventType =
  | "bullish-signal-cross"
  | "bearish-signal-cross"
  | "bullish-zero-cross"
  | "bearish-zero-cross"
  | "bullish-divergence"
  | "bearish-divergence";
interface MacdEvent {
  id: string;
  type: EventType;
  time: string;
  confirmedAt: string;
  close: number;
  macd: number;
  signal: SeriesValue;
  histogram: SeriesValue;
  previousPivotTime?: string;
}

function ema(values: SeriesValue[], period: number): SeriesValue[] {
  const result: SeriesValue[] = [];
  const initial: number[] = [];
  let previous: number | undefined;
  const alpha = 2 / (period + 1);
  for (const value of values) {
    if (value === null) {
      result.push(null);
      continue;
    }
    if (previous === undefined) {
      initial.push(value);
      if (initial.length < period) {
        result.push(null);
        continue;
      }
      previous = initial.reduce((sum, v) => sum + v, 0) / period;
    } else {
      previous += alpha * (value - previous);
    }
    result.push(previous);
  }
  return result;
}

function clean(value: number, scale: number): number {
  return Math.abs(value) <= Math.max(Math.abs(scale), 1e-300) * 1e-12
    ? 0
    : value;
}

export function calculateMacd(candles: Candle[], o: MacdOptions) {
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
  const events: MacdEvent[] = [];
  for (const segment of segments) {
    const closes = segment.map((c) => c.close);
    const fast = ema(closes, o.fast);
    const slow = ema(closes, o.slow);
    const macd = closes.map((close, i) => {
      const f = fast[i];
      const s = slow[i];
      return f == null || s == null
        ? null
        : clean(f - s, Math.max(Math.abs(close), Math.abs(f), Math.abs(s)));
    });
    const signal = ema(macd, o.signal);
    const start = bars.length;
    let signalDirection = 0;
    let zeroDirection = 0;
    for (let i = 0; i < segment.length; i++) {
      const c = segment[i]!;
      const m = macd[i] ?? null;
      const s = signal[i] ?? null;
      const h =
        m !== null && s !== null
          ? clean(m - s, Math.max(Math.abs(c.close), Math.abs(m), Math.abs(s)))
          : null;
      const bar: Bar = {
        time: iso(c.timestamp),
        timestamp: c.timestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
        fastEma: fast[i] ?? null,
        slowEma: slow[i] ?? null,
        macd: m,
        signal: s,
        histogram: h,
        macdPercent: m !== null && c.close !== 0 ? (m / c.close) * 100 : null,
      };
      bars.push(bar);
      if (m === null) continue;
      const add = (type: EventType) =>
        events.push({
          id: type + ":" + c.timestamp,
          type,
          time: bar.time,
          confirmedAt: iso(c.timestamp + INTERVAL_MS[c.interval]),
          close: c.close,
          macd: m,
          signal: s,
          histogram: h,
        });
      const z = Math.sign(m);
      if (z !== 0) {
        if (zeroDirection !== 0 && z !== zeroDirection)
          add(z > 0 ? "bullish-zero-cross" : "bearish-zero-cross");
        zeroDirection = z;
      }
      if (h !== null) {
        const direction = Math.sign(h);
        if (direction !== 0) {
          if (signalDirection !== 0 && direction !== signalDirection)
            add(
              direction > 0 ? "bullish-signal-cross" : "bearish-signal-cross",
            );
          signalDirection = direction;
        }
      }
    }

    let previousHigh: Bar | undefined;
    let previousLow: Bar | undefined;
    for (let i = o.pivot; i + o.pivot < segment.length; i++) {
      const pivot = bars[start + i]!;
      if (pivot.macd === null) continue;
      let high = true;
      let low = true;
      for (let j = i - o.pivot; j <= i + o.pivot; j++) {
        if (j === i) continue;
        const other = bars[start + j]!;
        if (other.macd === null) {
          high = false;
          low = false;
          break;
        }
        if (j < i) {
          if (other.close >= pivot.close) high = false;
          if (other.close <= pivot.close) low = false;
        } else {
          if (other.close > pivot.close) high = false;
          if (other.close < pivot.close) low = false;
        }
      }
      const confirmed = segment[i + o.pivot]!;
      const divergence = (type: EventType, previous: Bar) => {
        events.push({
          id: type + ":" + pivot.timestamp,
          type,
          time: pivot.time,
          confirmedAt: iso(
            confirmed.timestamp + INTERVAL_MS[confirmed.interval],
          ),
          close: pivot.close,
          macd: pivot.macd!,
          signal: pivot.signal,
          histogram: pivot.histogram,
          previousPivotTime: previous.time,
        });
      };
      if (high) {
        if (
          previousHigh?.macd != null &&
          pivot.close > previousHigh.close &&
          pivot.macd < previousHigh.macd
        )
          divergence("bearish-divergence", previousHigh);
        previousHigh = pivot;
      }
      if (low) {
        if (
          previousLow?.macd != null &&
          pivot.close < previousLow.close &&
          pivot.macd > previousLow.macd
        )
          divergence("bullish-divergence", previousLow);
        previousLow = pivot;
      }
    }
  }
  events.sort(
    (a, b) =>
      Date.parse(a.confirmedAt) - Date.parse(b.confirmedAt) ||
      a.type.localeCompare(b.type),
  );
  const last = bars.at(-1);
  const state: "above" | "below" | "equal" | "unavailable" =
    !last || last.histogram === null
      ? "unavailable"
      : last.histogram > 0
        ? "above"
        : last.histogram < 0
          ? "below"
          : "equal";
  let histogramTrend: "rising" | "falling" | "unchanged" | "unavailable" =
    "unavailable";
  const before = bars.at(-2);
  if (
    last?.histogram != null &&
    before?.histogram != null &&
    segments.length > 0 &&
    (segments.at(-1)?.length ?? 0) >= 2
  ) {
    histogramTrend =
      last.histogram > before.histogram
        ? "rising"
        : last.histogram < before.histogram
          ? "falling"
          : "unchanged";
  }
  return { bars, events, state, histogramTrend, segments: segments.length };
}

export interface MacdInput {
  symbol?: string;
  exchanges?: ExchangeId[];
  interval?: KlineInterval;
  count?: number;
  fast?: number;
  slow?: number;
  signal?: number;
  pivot?: number;
  market?: MarketKind;
  limit?: number;
  includeSeries?: boolean;
}

export function analyseCrossExchangeMacd(input: MarketCandle[], interval: KlineInterval,
  options: MacdInput = {}, end = Math.floor(Date.now() / INTERVAL_MS[interval]) * INTERVAL_MS[interval]) {
  const step = INTERVAL_MS[interval];
  const count = options.count ?? 90;
  const fast = options.fast ?? 12;
  const slow = options.slow ?? 26;
  const signal = options.signal ?? 9;
  const pivot = options.pivot ?? 5;
  const start = end - count * step;
  const warmup = Math.min(3 * slow + signal, Math.max(slow + signal - 1, 298 - count));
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
  if (candles.length < slow + signal - 1) throw new Error("Not enough closed candles for MACD and its signal line");
  const a = calculateMacd(candles, { fast, slow, signal, pivot });
  const found = a.events.filter(d => Date.parse(d.confirmedAt) > start);
  const selected = a.bars.filter(b => b.timestamp >= start);
  const latest = a.bars.at(-1)!;
  return {
    candleCount: selected.length,
    missingCandles: Math.max(0, count - selected.length),
    warmupCandles: candles.length - selected.length,
    invalidCandles,
    stale: latest.timestamp + step < end,
    latest: {
      time: latest.time, close: latest.close, fastEma: latest.fastEma, slowEma: latest.slowEma,
      macd: latest.macd, signal: latest.signal, histogram: latest.histogram, macdPercent: latest.macdPercent,
      macdVsSignal: latest.timestamp + step < end ? "unavailable" as const : a.state,
      histogramTrend: latest.timestamp + step < end ? "unavailable" as const : a.histogramTrend
    },
    totalEvents: found.length,
    events: found.slice(-(options.limit ?? 10)).reverse(),
    ...(options.includeSeries ? { series: selected.map(b => ({ time: b.time, close: b.close, macd: b.macd, signal: b.signal, histogram: b.histogram, macdPercent: b.macdPercent })) } : {})
  };
}

export async function getCrossExchangeMacd(
  input: MacdInput = {},
  loader: typeof fetchKlines = loadMacdKlines,
  now = Date.now()
) {
  const symbol = (input.symbol ?? "BTC").trim();
  const exchanges = [...new Set<ExchangeId>(input.exchanges ?? ALL_EXCHANGES)];
  const interval = input.interval ?? "1d";
  const count = input.count ?? 90;
  const fast = input.fast ?? 12;
  const slow = input.slow ?? 26;
  const signal = input.signal ?? 9;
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
  check("count", count, 10, 280);
  check("fast", fast, 2, 199);
  check("slow", slow, 3, 200);
  check("signal", signal, 2, 50);
  check("pivot", pivot, 1, 20);
  check("limit", limit, 1, 50);
  if (fast >= slow) throw new Error("fast must be smaller than slow");
  const step = INTERVAL_MS[interval];
  const end = Math.floor(now / step) * step;
  const required = count + slow + signal - 1;
  if (required > 298)
    throw new Error("This selection needs " + required + " candles including MACD initialisation; the limit is 298. Reduce count.");
  const errors: { exchange: ExchangeId; error: string }[] = [];
  const settled = await Promise.all(exchanges.map(async exchange => {
    try {
      const warmup = Math.min(3 * slow + signal, Math.max(slow + signal - 1, 298 - count));
      const loaded = await loader(exchange, symbol, interval, Math.min(498, count + warmup + 2), input.market);
      return {
        exchange, symbol: loaded.symbol, market: loaded.market,
        ...analyseCrossExchangeMacd(loaded.candles, interval, input, end)
      };
    } catch (error) {
      errors.push({ exchange, error: formatExchangeError(error) });
      return null;
    }
  }));
  const results = settled.filter((r): r is NonNullable<typeof r> => r !== null);
  const states = ["above", "below", "equal", "unavailable"] as const;
  const comparison = Object.fromEntries(states.map(state => [
    state, results.filter(r => r.latest.macdVsSignal === state).map(r => r.exchange)
  ]));
  return {
    symbol, interval, fast, slow, signal, pivot, endTime: iso(end), requested: exchanges.length, succeeded: results.length,
    comparison, results, errors,
    notes: "Calculated from closed candles. MACD is the fast EMA minus the slow EMA; the signal line is an EMA of MACD, and the histogram is MACD minus the signal line. The comparison indicates whether MACD is above, below or equal to its signal line. Events are listed with the most recently confirmed first. Divergence is confirmed only after the candles following its turning point close. The calculation restarts after a missing candle."
  };
}
