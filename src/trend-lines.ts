import { SpotClient as HtxSpotClient } from "@siebly/htx-api";
import {
  SpotClient as KucoinSpotClient,
  type GetSpotKlinesRequest,
} from "kucoin-api";
import {
  RestClientV2 as BitgetClient,
  type SpotHistoricCandlesRequestV2,
} from "bitget-api";
import type { KlineResult } from "./market-data.js";
import { formatExchangeError } from "./exchanges.js";
import {
  INTERVAL_MS,
  fetchKlines,
  type Candle as MarketCandle,
  type KlineInterval,
  type MarketKind,
} from "./market-data.js";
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
  "1m": "1min",
  "5m": "5min",
  "15m": "15min",
  "1h": "1hour",
  "4h": "4hour",
  "1d": "1day",
};
const bitgetIntervals: Record<
  KlineInterval,
  SpotHistoricCandlesRequestV2["granularity"]
> = {
  "1m": "1min",
  "5m": "5min",
  "15m": "15min",
  "1h": "1h",
  "4h": "4h",
  "1d": "1Dutc",
};

async function loadTrendLinesKlines(
  exchange: ExchangeId,
  symbol: string,
  interval: KlineInterval,
  limit: number,
  market?: MarketKind,
): Promise<KlineResult> {
  if (exchange === "htx" && interval === "1d") {
    // HTX native daily candles do not start at midnight UTC, so build UTC days from 4-hour candles.
    const reference = await fetchKlines(exchange, symbol, "4h", 1, market);
    const step = INTERVAL_MS["4h"];
    const day = INTERVAL_MS["1d"];
    const res = await new HtxSpotClient().getKlines({
      symbol: reference.symbol.toLowerCase(),
      period: "4hour",
      size: Math.min(2000, (limit + 2) * 6),
    });
    if (!Array.isArray(res.data))
      throw new Error("HTX returned an invalid candle response");
    const groups = new Map<number, Map<number, MarketCandle>>();
    for (const k of res.data) {
      const t = Number(k.id) * 1000;
      const c: MarketCandle = {
        openTimeMs: t,
        openTime: iso(t),
        open: Number(k.open),
        high: Number(k.high),
        low: Number(k.low),
        close: Number(k.close),
        volume: Number(k.amount),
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
      const parts = [...group.values()].sort(
        (a, b) => a.openTimeMs - b.openTimeMs,
      );
      if (parts.length !== 6) continue;
      candles.push({
        openTimeMs: d,
        openTime: iso(d),
        open: parts[0]!.open,
        high: Math.max(...parts.map((c) => c.high)),
        low: Math.min(...parts.map((c) => c.low)),
        close: parts[5]!.close,
        volume: parts.reduce((sum, c) => sum + c.volume, 0),
      });
    }
    const selected = candles.slice(-limit);
    return {
      ...reference,
      interval,
      candles: selected,
      count: selected.length,
    };
  }

  const loaded = await fetchKlines(exchange, symbol, interval, limit, market);
  if (
    loaded.market !== "spot" ||
    (exchange !== "kucoin" && exchange !== "bitget")
  )
    return loaded;
  const step = INTERVAL_MS[interval];
  const start = Math.floor(Date.now() / step) * step - (limit - 2) * step;
  const map = new Map(loaded.candles.map((c) => [c.openTimeMs, c]));
  try {
    for (let page = 0; page < 5; page++) {
      const earliest = Math.min(...map.keys());
      if (!Number.isFinite(earliest) || earliest <= start) break;
      let rows: Array<Array<string | number>> = [];
      if (exchange === "kucoin") {
        const params: GetSpotKlinesRequest = {
          symbol: loaded.symbol,
          type: kucoinIntervals[interval],
          startAt: Math.floor(start / 1000),
          endAt: Math.floor(earliest / 1000),
        };
        rows = (await new KucoinSpotClient().getKlines(params)).data;
      } else {
        const params: SpotHistoricCandlesRequestV2 = {
          symbol: loaded.symbol,
          granularity: bitgetIntervals[interval],
          endTime: String(earliest),
          limit: "200",
        };
        rows = (await new BitgetClient().getSpotHistoricCandles(params)).data;
      }
      let added = 0;
      for (const row of rows ?? []) {
        const t = Number(row[0]) * (exchange === "kucoin" ? 1000 : 1);
        if (t < start || t >= earliest || map.has(t)) continue;
        map.set(t, {
          openTimeMs: t,
          openTime: iso(t),
          open: Number(row[1]),
          high: Number(exchange === "kucoin" ? row[3] : row[2]),
          low: Number(exchange === "kucoin" ? row[4] : row[3]),
          close: Number(exchange === "kucoin" ? row[2] : row[4]),
          volume: Number(row[5]),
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

interface TrendLinesOptions {
  tolerance: number;
}

interface TrendPoint {
  time: string;
  price: number;
}

type PatternStatus =
  | "intact"
  | "broken"
  | "retested"
  | "false-break"
  | "superseded"
  | "invalidated"
  | "expired";

interface TrackedPattern {
  id: number;
  pattern: "rising-trend-line" | "falling-trend-line";
  direction: "bullish" | "bearish";
  kind: PatternStatus;
  firstAnchor: TrendPoint;
  secondAnchor: TrendPoint;
  touches: TrendPoint[];
  trendPrice: number | null;
  channelPrice: number | null;
  channelWidth: number;
  slopePerCandle: number;
  slopePercentPerCandle: number;
  originTime: string;
  confirmedAt: string;
  breakoutAt: string | null;
  retestAt: string | null;
  falseBreakAt: string | null;
  endedAt: string | null;
  breakVolumeRatio: number | null;
}

interface TrendLinesEvent {
  id: string;
  type:
    | "trend-line-detected"
    | "trend-line-touched"
    | "trend-line-broken"
    | "trend-line-retested"
    | "trend-line-false-break"
    | "trend-line-superseded"
    | "trend-line-invalidated"
    | "trend-line-expired";
  time: string;
  patternId: number;
  origin: string;
  direction: "bullish" | "bearish";
  trendPrice: number | null;
  close: number;
}

export function calculateTrendLines(input: Candle[], o: TrendLinesOptions) {
  const candles = [...input].sort((a, b) => a.timestamp - b.timestamp);
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i]!;
    if (i > 0 && c.timestamp === candles[i - 1]!.timestamp)
      throw new Error("Duplicate candle at " + iso(c.timestamp));
    if (
      ![c.timestamp, c.open, c.high, c.low, c.close, c.volume].every(
        Number.isFinite,
      ) ||
      c.low <= 0 ||
      c.high < Math.max(c.open, c.close, c.low) ||
      c.low > Math.min(c.open, c.close) ||
      c.volume < 0
    )
      throw new Error("Invalid candle at " + iso(c.timestamp));
  }
  const width = 2;
  const tracked: TrackedPattern[] = [];
  const events: TrendLinesEvent[] = [];
  const last = candles.length - 1;
  const finished = (z: TrackedPattern): boolean =>
    z.kind !== "intact" && z.kind !== "broken" && z.kind !== "retested";

  for (const sign of [1, -1]) {
    // Mirror falling trend lines so that every calculated line rises.
    const direction = sign === 1 ? ("bullish" as const) : ("bearish" as const);
    const near = (i: number): number =>
      sign === 1 ? candles[i]!.low : -candles[i]!.high;
    const far = (i: number): number =>
      sign === 1 ? candles[i]!.high : -candles[i]!.low;
    const close = (i: number): number => sign * candles[i]!.close;
    const actual = (v: number): number | null =>
      sign * v > 0 ? sign * v : null;
    const point = (i: number, v = near(i)): TrendPoint => ({
      time: iso(candles[i]!.timestamp),
      price: sign * v,
    });
    const closeTime = (i: number): string =>
      iso(candles[i]!.timestamp + INTERVAL_MS[candles[i]!.interval]);
    const emit = (
      type: TrendLinesEvent["type"],
      i: number,
      z: TrackedPattern,
    ): void => {
      const time = closeTime(i);
      const origin =
        z.originTime + ":" + z.direction + ":" + z.secondAnchor.time;
      events.push({
        id: type + ":" + origin + ":" + time,
        type,
        time,
        patternId: z.id,
        origin,
        direction,
        trendPrice: z.trendPrice,
        close: candles[i]!.close,
      });
    };
    type State = {
      z: TrackedPattern;
      first: number;
      second: number;
      confirmed: number;
      line: (i: number) => number;
    };
    let pivots: number[] = [];
    let current: State | null = null;
    let segment = 0;
    const allowance = (v: number): number => (Math.abs(v) * o.tolerance) / 100;
    const end = (
      s: State,
      i: number,
      kind: PatternStatus,
      type: TrendLinesEvent["type"],
    ): void => {
      s.z.kind = kind;
      s.z.endedAt = closeTime(i);
      emit(type, i, s.z);
      if (current === s) current = null;
    };

    for (let i = 0; i < candles.length; i++) {
      const c = candles[i]!;
      if (
        i > 0 &&
        c.timestamp - candles[i - 1]!.timestamp !== INTERVAL_MS[c.interval]
      ) {
        if (current) end(current, i, "invalidated", "trend-line-invalidated");
        pivots = [];
        segment = i;
      }

      if (current) {
        const s: State = current;
        const z = s.z;
        const v = s.line(i);
        z.trendPrice = actual(v);
        z.channelPrice = actual(v + z.channelWidth);
        const tol = allowance(v);
        if (
          z.trendPrice === null ||
          i - s.confirmed >= 90 ||
          (z.breakoutAt !== null &&
            c.timestamp >=
              Date.parse(z.breakoutAt) + 19 * INTERVAL_MS[c.interval])
        ) {
          end(s, i, "expired", "trend-line-expired");
        } else if (z.breakoutAt === null) {
          if (close(i) < v - tol) {
            z.kind = "broken";
            z.breakoutAt = closeTime(i);
            const previous = candles.slice(Math.max(segment, i - 20), i);
            const average = previous.length
              ? previous.reduce((sum, p) => sum + p.volume, 0) / previous.length
              : 0;
            z.breakVolumeRatio = average > 0 ? c.volume / average : null;
            emit("trend-line-broken", i, z);
          }
        } else if (close(i) > v + tol) {
          z.falseBreakAt = closeTime(i);
          end(s, i, "false-break", "trend-line-false-break");
        } else if (z.retestAt === null && far(i) >= v - tol && close(i) <= v) {
          z.kind = "retested";
          z.retestAt = closeTime(i);
          emit("trend-line-retested", i, z);
        }
      }

      const j = i - width;
      if (j - width < segment) continue;
      let swing = true;
      for (let k = j - width; k <= j + width; k++) {
        if (k === j) continue;
        if (k < j ? near(k) <= near(j) : near(k) < near(j)) {
          swing = false;
          break;
        }
      }
      if (!swing) continue;
      pivots.push(j);
      if (pivots.length > 8) pivots = pivots.slice(-8);

      if (current) {
        const s: State = current;
        if (
          s.z.breakoutAt === null &&
          j > s.second &&
          Math.abs(near(j) - s.line(j)) <= allowance(s.line(j))
        ) {
          s.z.touches.push(point(j));
          emit("trend-line-touched", i, s.z);
          continue;
        }
      }

      type Candidate = {
        first: number;
        second: number;
        slope: number;
        touches: number[];
      };
      const candidates: Candidate[] = [];
      for (const first of pivots.slice(0, -1)) {
        if (j - first < 3 || near(j) <= near(first)) continue;
        const slope = (near(j) - near(first)) / (j - first);
        let crossed = false;
        for (let k = first; k <= i; k++) {
          const v = near(first) + slope * (k - first);
          if (sign * v <= 0 || close(k) < v - allowance(v)) {
            crossed = true;
            break;
          }
        }
        if (crossed) continue;
        const touches = pivots.filter((p) => {
          if (p < first) return false;
          const v = near(first) + slope * (p - first);
          return Math.abs(near(p) - v) <= allowance(v);
        });
        candidates.push({ first, second: j, slope, touches });
      }
      candidates.sort(
        (a, b) => b.touches.length - a.touches.length || a.first - b.first,
      );
      const best = candidates[0];
      if (!best) continue;
      if (current) {
        const s: State = current;
        // Keep an intact line unless a newer line contains more swing points.
        if (s.z.breakoutAt !== null) {
          end(s, i, "expired", "trend-line-expired");
        } else {
          if (best.touches.length <= Math.max(2, s.z.touches.length)) continue;
          end(s, i, "superseded", "trend-line-superseded");
        }
      }

      const line = (k: number): number =>
        near(best.first) + best.slope * (k - best.first);
      let channelWidth = 0;
      for (let k = best.first; k <= i; k++)
        channelWidth = Math.max(channelWidth, far(k) - line(k));
      const v = line(i);
      const z: TrackedPattern = {
        id: tracked.length + 1,
        pattern: sign === 1 ? "rising-trend-line" : "falling-trend-line",
        direction,
        kind: "intact",
        firstAnchor: point(best.first),
        secondAnchor: point(best.second),
        touches: best.touches.map((p) => point(p)),
        trendPrice: actual(v),
        channelPrice: actual(v + channelWidth),
        channelWidth,
        slopePerCandle: sign * best.slope,
        slopePercentPerCandle:
          ((sign * best.slope) / (sign * near(best.first))) * 100,
        originTime: iso(candles[best.first]!.timestamp),
        confirmedAt: closeTime(i),
        breakoutAt: null,
        retestAt: null,
        falseBreakAt: null,
        endedAt: null,
        breakVolumeRatio: null,
      };
      tracked.push(z);
      current = {
        z,
        first: best.first,
        second: best.second,
        confirmed: i,
        line,
      };
      emit("trend-line-detected", i, z);
    }
  }

  tracked.sort(
    (a, b) =>
      Date.parse(a.confirmedAt) - Date.parse(b.confirmedAt) || a.id - b.id,
  );
  const ids = new Map<number, number>();
  tracked.forEach((z, i) => {
    ids.set(z.id, i + 1);
    z.id = i + 1;
  });
  for (const e of events) e.patternId = ids.get(e.patternId)!;
  events.sort(
    (a, b) =>
      Date.parse(a.time) - Date.parse(b.time) || a.patternId - b.patternId,
  );
  const trendLines = tracked.map((z) => {
    const c = candles[last]!.close;
    return {
      ...z,
      distancePercent:
        z.trendPrice === null ? 0 : ((z.trendPrice - c) / c) * 100,
    };
  });
  const active = trendLines
    .filter((z) => !finished(z))
    .sort((a, b) => b.id - a.id);
  return {
    candles,
    trendLines,
    events,
    latestRisingTrendLine:
      active.find((z) => z.direction === "bullish") ?? null,
    latestFallingTrendLine:
      active.find((z) => z.direction === "bearish") ?? null,
  };
}

export interface TrendLinesInput {
  symbol?: string;
  exchanges?: ExchangeId[];
  interval?: KlineInterval;
  market?: MarketKind;

  count?: number;
  tolerance?: number;
  limit?: number;
  maxPatterns?: number;
  includeSeries?: boolean;
}

function levelSummary(
  input: Candle[],
  start: number,
  end: number,
  interval: Interval,
  options: {
    tolerance?: number;
    limit?: number;
    maxPatterns?: number;
    includeSeries?: boolean;
  },
) {
  const step = INTERVAL_MS[interval];
  const tolerance = options.tolerance ?? 0.5;
  const a = calculateTrendLines(input, { tolerance });
  if (a.candles.length < 3)
    throw new Error("Not enough closed candles for trend lines.");
  const latest = a.candles.at(-1)!;
  const stale = latest.timestamp !== end - step;
  const found = a.events.filter((e) => Date.parse(e.time) > start);
  const priority: Record<PatternStatus, number> = {
    intact: 0,
    broken: 0,
    retested: 0,
    "false-break": 1,
    superseded: 2,
    invalidated: 2,
    expired: 2,
  };
  const trendLines = [...a.trendLines]
    .sort((p, q) => priority[p.kind] - priority[q.kind] || q.id - p.id)
    .slice(0, options.maxPatterns ?? 10)
    .sort((p, q) => q.id - p.id);
  return {
    stale,
    latest: { time: iso(latest.timestamp), close: latest.close },
    latestRisingTrendLine: stale ? null : a.latestRisingTrendLine,
    latestFallingTrendLine: stale ? null : a.latestFallingTrendLine,
    totalPatterns: a.trendLines.length,
    trendLines,
    totalEvents: found.length,
    events: found.slice(-(options.limit ?? 10)).reverse(),
    ...(options.includeSeries
      ? {
          series: a.candles.map((c) => ({
            time: iso(c.timestamp),
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close,
          })),
        }
      : {}),
  };
}

function validateLevels(o: {
  count?: number;
  tolerance?: number;
  limit?: number;
  maxPatterns?: number;
}) {
  const check = (name: string, value: number, min: number, max: number) => {
    if (!Number.isInteger(value) || value < min || value > max)
      throw new Error(
        name + " must be an integer between " + min + " and " + max,
      );
  };
  const count = o.count ?? 90;
  const tolerance = o.tolerance ?? 0.5;
  check("count", count, 10, 280);
  check("limit", o.limit ?? 10, 1, 50);
  check("maxPatterns", o.maxPatterns ?? 10, 1, 50);
  if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance > 10)
    throw new Error("tolerance must be a percentage between 0 and 10.");
}

export function analyseCrossExchangeTrendLines(
  input: MarketCandle[],
  interval: KlineInterval,
  options: TrendLinesInput = {},
  end = Math.floor(Date.now() / INTERVAL_MS[interval]) * INTERVAL_MS[interval],
) {
  const step = INTERVAL_MS[interval];
  const count = options.count ?? 90;
  const start = end - count * step;
  const map = new Map<number, Candle>();
  let invalidCandles = 0;
  for (const c of input) {
    if (c.openTimeMs < start || c.openTimeMs >= end) continue;
    if (
      ![c.openTimeMs, c.open, c.high, c.low, c.close, c.volume].every(
        Number.isFinite,
      ) ||
      c.openTimeMs % step !== 0 ||
      c.low <= 0 ||
      c.volume < 0 ||
      c.high < Math.max(c.open, c.close, c.low) ||
      c.low > Math.min(c.open, c.close)
    ) {
      invalidCandles++;
      continue;
    }
    map.set(c.openTimeMs, {
      timestamp: c.openTimeMs,
      interval,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
    });
  }
  const candles = [...map.values()].sort((a, b) => a.timestamp - b.timestamp);
  return {
    candleCount: candles.length,
    missingCandles: Math.max(0, count - candles.length),
    invalidCandles,
    ...levelSummary(candles, start, end, interval, options),
  };
}

export async function getCrossExchangeTrendLines(
  input: TrendLinesInput = {},
  loader: typeof fetchKlines = loadTrendLinesKlines,
  now = Date.now(),
) {
  const symbol = (input.symbol ?? "BTC").trim();
  const exchanges = [...new Set<ExchangeId>(input.exchanges ?? ALL_EXCHANGES)];
  const interval = input.interval ?? "1d";
  const count = input.count ?? 90;
  const tolerance = input.tolerance ?? 0.5;
  const maxPatterns = input.maxPatterns ?? 10;
  if (!symbol || symbol.length > 50)
    throw new Error("Provide a symbol of 1 to 50 characters");
  if (
    !exchanges.length ||
    exchanges.length > 10 ||
    exchanges.some((e) => !ALL_EXCHANGES.includes(e))
  )
    throw new Error("Provide between 1 and 10 supported exchanges");
  if (!Object.prototype.hasOwnProperty.call(INTERVAL_MS, interval))
    throw new Error("Unsupported interval");
  validateLevels(input);
  const step = INTERVAL_MS[interval];
  const end = Math.floor(now / step) * step;
  const errors: { exchange: ExchangeId; error: string }[] = [];
  const settled = await Promise.all(
    exchanges.map(async (exchange) => {
      try {
        const loaded = await loader(
          exchange,
          symbol,
          interval,
          count + 2,
          input.market,
        );
        const result = {
          exchange,
          symbol: loaded.symbol,
          market: loaded.market,
          ...analyseCrossExchangeTrendLines(
            loaded.candles,
            interval,
            input,
            end,
          ),
        };
        const all = analyseCrossExchangeTrendLines(
          loaded.candles,
          interval,
          { ...input, maxPatterns: count, includeSeries: false },
          end,
        );
        return { result, allPatterns: all.trendLines };
      } catch (error) {
        errors.push({ exchange, error: formatExchangeError(error) });
        return null;
      }
    }),
  );
  const successful = settled.filter(
    (r): r is NonNullable<typeof r> => r !== null,
  );
  const results = successful.map((r) => r.result);
  const candidates = successful
    .filter((r) => !r.result.stale)
    .flatMap((r) =>
      [r.result.latestRisingTrendLine, r.result.latestFallingTrendLine]
        .filter(
          (z): z is NonNullable<typeof z> =>
            z !== null && z.trendPrice !== null,
        )
        .map((z) => ({
          exchange: r.result.exchange,
          direction: z.direction,
          price: z.trendPrice!,
        })),
    )
    .sort((a, b) => a.price - b.price);
  const clusters: (typeof candidates)[] = [];
  for (const candidate of candidates) {
    const cluster = clusters.find(
      (items) =>
        items[0]!.direction === candidate.direction &&
        candidate.price - items[0]!.price <= items[0]!.price * 0.01 &&
        !items.some((c) => c.exchange === candidate.exchange),
    );
    if (cluster) cluster.push(candidate);
    else clusters.push([candidate]);
  }
  const sharedTrendLineGroups = clusters
    .filter((c) => c.length >= 2)
    .map((c) => {
      const low = Math.min(...c.map((z) => z.price));
      const high = Math.max(...c.map((z) => z.price));
      return {
        direction: c[0]!.direction,
        price: (low + high) / 2,
        low,
        high,
        exchanges: c.map((z) => z.exchange),
      };
    })
    .sort(
      (a, b) => b.exchanges.length - a.exchanges.length || b.price - a.price,
    );

  return {
    symbol,
    interval,
    tolerance,
    endTime: iso(end),
    requested: exchanges.length,
    succeeded: results.length,
    totalSharedTrendLineGroups: sharedTrendLineGroups.length,
    sharedTrendLineGroups: sharedTrendLineGroups.slice(0, maxPatterns),
    results,
    errors,
    notes:
      "Calculated from closed candles. Rising trend lines connect higher swing lows; falling trend lines connect lower swing highs. Each line includes a parallel channel, touches, closing breaks, retests and false breaks. Projected lines describe historical prices and do not forecast future prices. Shared trend line groups contain the latest active lines of the same direction on different exchanges whose prices are within 1% of each other.",
  };
}
