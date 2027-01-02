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

async function loadHeadAndShouldersKlines(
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

interface HeadAndShouldersOptions {
  shoulderTolerance: number;
}

interface PatternPoint {
  time: string;
  price: number;
}

type PatternStatus =
  | "awaiting-breakout"
  | "neckline-broken"
  | "neckline-retested"
  | "measured-move-reached"
  | "invalidated"
  | "expired";

interface TrackedPattern {
  id: number;
  pattern: "head-and-shoulders" | "inverse-head-and-shoulders";
  direction: "bullish" | "bearish";
  kind: PatternStatus;
  leftShoulder: PatternPoint;
  firstNeckPoint: PatternPoint;
  head: PatternPoint;
  secondNeckPoint: PatternPoint;
  rightShoulder: PatternPoint;
  shoulderDifferencePercent: number;
  rightToLeftShoulderVolume: number | null;
  neckline: number | null;
  measuredMove: number | null;
  originTime: string;
  confirmedAt: string;
  breakoutAt: string | null;
  retestAt: string | null;
  measuredMoveAt: string | null;
  invalidatedAt: string | null;
}

interface HeadAndShouldersEvent {
  id: string;
  type:
    | "head-and-shoulders-detected"
    | "neckline-broken"
    | "neckline-retested"
    | "measured-move-reached"
    | "head-and-shoulders-invalidated"
    | "head-and-shoulders-expired";
  time: string;
  patternId: number;
  origin: string;
  direction: "bullish" | "bearish";
  neckline: number | null;
  close: number;
}

export function calculateHeadAndShoulders(
  input: Candle[],
  o: HeadAndShouldersOptions,
) {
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
  const events: HeadAndShouldersEvent[] = [];
  const last = candles.length - 1;
  const finished = (z: TrackedPattern): boolean =>
    z.kind === "measured-move-reached" ||
    z.kind === "invalidated" ||
    z.kind === "expired";

  for (const sign of [1, -1]) {
    // Inverse tracked are calculated by reversing the price axis.
    const direction = sign === 1 ? ("bearish" as const) : ("bullish" as const);
    const upper = (i: number): number =>
      sign === 1 ? candles[i]!.high : -candles[i]!.low;
    const lower = (i: number): number =>
      sign === 1 ? candles[i]!.low : -candles[i]!.high;
    const close = (i: number): number => sign * candles[i]!.close;
    const actual = (v: number): number | null =>
      sign * v > 0 ? sign * v : null;
    const point = (i: number, v: number): PatternPoint => ({
      time: iso(candles[i]!.timestamp),
      price: sign * v,
    });
    const closeTime = (i: number): string =>
      iso(candles[i]!.timestamp + INTERVAL_MS[candles[i]!.interval]);
    const emit = (
      type: HeadAndShouldersEvent["type"],
      i: number,
      z: TrackedPattern,
      neckline: number | null,
    ): void => {
      const time = closeTime(i);
      const origin =
        z.originTime +
        ":" +
        z.direction +
        ":" +
        z.head.time +
        ":" +
        z.rightShoulder.time;
      events.push({
        id: type + ":" + origin + ":" + time,
        type,
        time,
        patternId: z.id,
        origin,
        direction,
        neckline,
        close: candles[i]!.close,
      });
    };
    type Pivot = { index: number; peak: boolean; value: number };
    type State = {
      z: TrackedPattern;
      l: Pivot;
      a: Pivot;
      h: Pivot;
      b: Pivot;
      r: Pivot;
      line: (i: number) => number;
      height: number;
      next: number;
      start: number;
    };
    let pivots: Pivot[] = [];
    let states: State[] = [];

    const addPivot = (p: Pivot): void => {
      const previous = pivots.at(-1);
      if (previous && previous.peak === p.peak) {
        if (p.peak ? p.value > previous.value : p.value < previous.value)
          pivots[pivots.length - 1] = p;
      } else {
        pivots.push(p);
      }
      if (pivots.length > 5) pivots = pivots.slice(-5);
    };

    const volume = (i: number): number => {
      const cs = candles.slice(
        Math.max(0, i - 1),
        Math.min(candles.length, i + 2),
      );
      return cs.reduce((sum, c) => sum + c.volume, 0);
    };

    const advance = (s: State, end: number, eventIndex?: number): void => {
      const z = s.z;
      for (; s.next <= end && !finished(z); s.next++) {
        const i = s.next;
        const neck = s.line(i);
        const time = closeTime(i);
        const notify = (type: HeadAndShouldersEvent["type"]) =>
          emit(type, eventIndex ?? i, z, actual(neck));
        z.neckline = actual(neck);
        const duration = Math.max(10, s.r.index - s.l.index);
        if (actual(neck) === null) {
          z.kind = "expired";
          notify("head-and-shoulders-expired");
          continue;
        }
        if (z.breakoutAt === null) {
          if (close(i) > s.r.value) {
            z.kind = "invalidated";
            z.invalidatedAt = time;
            notify("head-and-shoulders-invalidated");
          } else if (close(i) < neck) {
            z.kind = "neckline-broken";
            z.breakoutAt = time;
            z.measuredMove = actual(neck - s.height);
            notify("neckline-broken");
            if (z.measuredMove !== null && lower(i) <= sign * z.measuredMove) {
              z.kind = "measured-move-reached";
              z.measuredMoveAt = time;
              notify("measured-move-reached");
            }
          } else if (i - s.r.index >= duration) {
            z.kind = "expired";
            notify("head-and-shoulders-expired");
          }
          continue;
        }
        if (close(i) > neck) {
          z.kind = "invalidated";
          z.invalidatedAt = time;
          notify("head-and-shoulders-invalidated");
          continue;
        }
        if (z.measuredMove !== null && lower(i) <= sign * z.measuredMove) {
          z.kind = "measured-move-reached";
          z.measuredMoveAt = time;
          notify("measured-move-reached");
          continue;
        }
        if (z.retestAt === null && upper(i) >= neck) {
          z.kind = "neckline-retested";
          z.retestAt = time;
          notify("neckline-retested");
        }
        if (i - s.r.index >= duration * 3) {
          z.kind = "expired";
          notify("head-and-shoulders-expired");
        }
      }
    };

    for (let i = 0; i < candles.length; i++) {
      if (
        i > 0 &&
        candles[i]!.timestamp - candles[i - 1]!.timestamp !==
          INTERVAL_MS[candles[i]!.interval]
      ) {
        for (const s of states) {
          if (!finished(s.z)) {
            s.z.kind = "invalidated";
            s.z.invalidatedAt = closeTime(i);
            emit("head-and-shoulders-invalidated", i, s.z, s.z.neckline);
          }
        }
        pivots = [];
        states = [];
      }
      for (const s of states) advance(s, i);

      const j = i - width;
      if (j < width) continue;
      let contiguous = true;
      for (let k = j - width + 1; k <= i; k++) {
        if (
          candles[k]!.timestamp - candles[k - 1]!.timestamp !==
          INTERVAL_MS[candles[k]!.interval]
        )
          contiguous = false;
      }
      if (!contiguous) continue;
      let peak = true;
      let trough = true;
      for (let k = j - width; k <= i; k++) {
        if (k === j) continue;
        if (k < j) {
          if (upper(j) <= upper(k)) peak = false;
          if (lower(j) >= lower(k)) trough = false;
        } else {
          if (upper(j) < upper(k)) peak = false;
          if (lower(j) > lower(k)) trough = false;
        }
      }
      if (peak && trough) {
        // An outside candle contains both extremes; reset rather than guess their order.
        pivots = [];
        continue;
      }
      if (trough) addPivot({ index: j, peak: false, value: lower(j) });
      if (!peak) continue;
      addPivot({ index: j, peak: true, value: upper(j) });
      if (
        pivots.length < 5 ||
        pivots[4]!.index !== j ||
        pivots[4]!.value !== upper(j)
      )
        continue;

      const [l, a, h, b, r] = pivots as [Pivot, Pivot, Pivot, Pivot, Pivot];
      if (!(h.value > l.value && h.value > r.value)) continue;
      const line = (k: number): number =>
        a.value + ((b.value - a.value) * (k - a.index)) / (b.index - a.index);
      const height = h.value - line(h.index);
      if (height <= 0 || l.value <= line(l.index) || r.value <= line(r.index))
        continue;
      const headPrice = sign * h.value;
      if ((height / headPrice) * 100 < 1) continue;
      if (Math.abs(b.value - a.value) > height * 0.5) continue;
      const leftPrice = sign * l.value;
      const rightPrice = sign * r.value;
      const difference =
        (Math.abs(leftPrice - rightPrice) / ((leftPrice + rightPrice) / 2)) *
        100;
      if (difference > o.shoulderTolerance) continue;
      let valid = true;
      for (let k = l.index + 1; k <= r.index; k++) {
        if (upper(k) > h.value || close(k) < line(k)) {
          valid = false;
          break;
        }
      }
      if (!valid) continue;
      if (states.some((s) => s.h.index === h.index && !finished(s.z))) continue;
      const leftVolume = volume(l.index);
      const z: TrackedPattern = {
        id: tracked.length + 1,
        pattern:
          sign === 1 ? "head-and-shoulders" : "inverse-head-and-shoulders",
        direction,
        kind: "awaiting-breakout",
        leftShoulder: point(l.index, l.value),
        firstNeckPoint: point(a.index, a.value),
        head: point(h.index, h.value),
        secondNeckPoint: point(b.index, b.value),
        rightShoulder: point(r.index, r.value),
        shoulderDifferencePercent: difference,
        rightToLeftShoulderVolume:
          leftVolume > 0 ? volume(r.index) / leftVolume : null,
        neckline: actual(line(r.index)),
        measuredMove: actual(line(r.index) - height),
        originTime: iso(candles[l.index]!.timestamp),
        confirmedAt: closeTime(i),
        breakoutAt: null,
        retestAt: null,
        measuredMoveAt: null,
        invalidatedAt: null,
      };
      tracked.push(z);
      emit("head-and-shoulders-detected", i, z, z.neckline);
      const s: State = {
        z,
        l,
        a,
        h,
        b,
        r,
        line,
        height,
        next: r.index + 1,
        start: l.index,
      };
      states.push(s);
      advance(s, i, i);
    }
  }

  const patterns = tracked.map((z) => {
    const c = candles[last]!.close;
    return {
      ...z,
      distancePercent: z.neckline === null ? 0 : ((z.neckline - c) / c) * 100,
    };
  });
  // Retain active patterns; finished patterns remain available in patterns.
  const active = patterns
    .filter(
      (z) =>
        z.kind === "awaiting-breakout" ||
        z.kind === "neckline-broken" ||
        z.kind === "neckline-retested",
    )
    .sort((a, b) => b.id - a.id);
  events.sort(
    (a, b) =>
      Date.parse(a.time) - Date.parse(b.time) || a.patternId - b.patternId,
  );
  return {
    candles,
    patterns,
    events,
    latestInverse: active.find((z) => z.direction === "bullish") ?? null,
    latestHeadAndShoulders:
      active.find((z) => z.direction === "bearish") ?? null,
  };
}

export interface HeadAndShouldersInput {
  symbol?: string;
  exchanges?: ExchangeId[];
  interval?: KlineInterval;
  market?: MarketKind;

  count?: number;
  shoulderTolerance?: number;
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
    shoulderTolerance?: number;
    limit?: number;
    maxPatterns?: number;
    includeSeries?: boolean;
  },
) {
  const step = INTERVAL_MS[interval];
  const shoulderTolerance = options.shoulderTolerance ?? 3;
  const a = calculateHeadAndShoulders(input, { shoulderTolerance });
  if (a.candles.length < 3)
    throw new Error("Not enough closed candles for head and shoulders.");
  const latest = a.candles.at(-1)!;
  const stale = latest.timestamp !== end - step;
  const found = a.events.filter((e) => Date.parse(e.time) > start);
  const priority: Record<PatternStatus, number> = {
    "awaiting-breakout": 0,
    "neckline-broken": 0,
    "neckline-retested": 0,
    "measured-move-reached": 1,
    invalidated: 2,
    expired: 2,
  };
  const patterns = [...a.patterns]
    .sort((p, q) => priority[p.kind] - priority[q.kind] || q.id - p.id)
    .slice(0, options.maxPatterns ?? 10)
    .sort((p, q) => q.id - p.id);
  return {
    stale,
    latest: { time: iso(latest.timestamp), close: latest.close },
    latestInverse: stale ? null : a.latestInverse,
    latestHeadAndShoulders: stale ? null : a.latestHeadAndShoulders,
    totalPatterns: a.patterns.length,
    patterns,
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
  shoulderTolerance?: number;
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
  const shoulderTolerance = o.shoulderTolerance ?? 3;
  check("count", count, 10, 280);
  check("limit", o.limit ?? 10, 1, 50);
  check("maxPatterns", o.maxPatterns ?? 10, 1, 50);
  if (
    !Number.isFinite(shoulderTolerance) ||
    shoulderTolerance < 0 ||
    shoulderTolerance > 20
  )
    throw new Error("shoulderTolerance must be a percentage between 0 and 20.");
}

export function analyseCrossExchangeHeadAndShoulders(
  input: MarketCandle[],
  interval: KlineInterval,
  options: HeadAndShouldersInput = {},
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

export async function getCrossExchangeHeadAndShoulders(
  input: HeadAndShouldersInput = {},
  loader: typeof fetchKlines = loadHeadAndShouldersKlines,
  now = Date.now(),
) {
  const symbol = (input.symbol ?? "BTC").trim();
  const exchanges = [...new Set<ExchangeId>(input.exchanges ?? ALL_EXCHANGES)];
  const interval = input.interval ?? "1d";
  const count = input.count ?? 90;
  const shoulderTolerance = input.shoulderTolerance ?? 3;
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
          ...analyseCrossExchangeHeadAndShoulders(
            loaded.candles,
            interval,
            input,
            end,
          ),
        };
        const all = analyseCrossExchangeHeadAndShoulders(
          loaded.candles,
          interval,
          { ...input, maxPatterns: count, includeSeries: false },
          end,
        );
        return { result, allPatterns: all.patterns };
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
      [r.result.latestInverse, r.result.latestHeadAndShoulders]
        .filter(
          (z): z is NonNullable<typeof z> => z !== null && z.neckline !== null,
        )
        .map((z) => ({
          exchange: r.result.exchange,
          direction: z.direction,
          price: z.neckline!,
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
  const sharedNecklineGroups = clusters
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
    shoulderTolerance,
    endTime: iso(end),
    requested: exchanges.length,
    succeeded: results.length,
    totalSharedNecklineGroups: sharedNecklineGroups.length,
    sharedNecklineGroups: sharedNecklineGroups.slice(0, maxPatterns),
    results,
    errors,
    notes:
      "Calculated from closed candles. Finds head and shoulders and inverse head and shoulders patterns, connects the two intervening swing points to form a neckline, and tracks closing breakouts, retests, invalidations and measured-move levels. Measured moves are geometric projections, not forecasts. Shared neckline groups contain the latest active patterns of the same direction on different exchanges whose necklines are within 1% of each other.",
  };
}
