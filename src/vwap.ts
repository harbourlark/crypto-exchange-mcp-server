import { formatExchangeError } from "./exchanges.js";
import { INTERVAL_MS, fetchKlines, type Candle, type KlineInterval, type MarketKind } from "./market-data.js";
import { ALL_EXCHANGES, type ExchangeId } from "./types.js";

export const VWAP_MODES = ["daily", "weekly", "monthly", "anchored", "rolling"] as const;
export type VwapMode = (typeof VWAP_MODES)[number];

export interface VwapInput {
  symbol?: string;
  exchanges?: ExchangeId[];
  modes?: VwapMode[];
  interval?: KlineInterval;
  anchor?: string;
  window?: number;
  bands?: number[];
  source?: "typical" | "close" | "ohlc4";
  market?: MarketKind;
  history?: number;
}

const DAY = 86_400_000;
const iso = (t: number): string => new Date(t).toISOString();

function periodStart(time: number, mode: VwapMode): number {
  const date = new Date(time);
  const day = Math.floor(time / DAY) * DAY;
  if (mode === "weekly") return day - ((date.getUTCDay() + 6) % 7) * DAY;
  if (mode === "monthly") return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  return day;
}

interface Plan {
  mode: VwapMode;
  start: number;
  previousPeriod: boolean;
}

function validate(input: VwapInput, now: number) {
  const symbol = (input.symbol ?? "BTC").trim();
  const exchanges = [...new Set<ExchangeId>(input.exchanges ?? ALL_EXCHANGES)];
  const modes = [...new Set<VwapMode>(input.modes ?? ["daily"])];
  if (!symbol || symbol.length > 50) throw new Error("Provide a symbol of 1 to 50 characters");
  if (!exchanges.length || exchanges.length > 10 || exchanges.some(e => !ALL_EXCHANGES.includes(e))) {
    throw new Error("Provide between 1 and 10 supported exchanges");
  }
  if (!modes.length || modes.some(m => !VWAP_MODES.includes(m))) throw new Error("Unsupported VWAP mode");
  const window = input.window ?? 20;
  const history = input.history ?? 0;
  const bands = [...new Set(input.bands ?? [1, 2])];
  const source = input.source ?? "typical";
  if (!Number.isInteger(window) || window < 1 || window > 200) throw new Error("window must be an integer between 1 and 200");
  if (!Number.isInteger(history) || history < 0 || history > 100) throw new Error("history must be an integer between 0 and 100");
  if (!bands.length || bands.length > 4 || bands.some(b => !Number.isFinite(b) || b <= 0 || b > 10)) {
    throw new Error("Provide between 1 and 4 bands greater than 0 and no greater than 10");
  }
  if (!["typical", "close", "ohlc4"].includes(source)) throw new Error("Unsupported price source");
  if (input.anchor !== undefined && !modes.includes("anchored")) throw new Error("anchor requires anchored mode");
  if (input.window !== undefined && !modes.includes("rolling")) throw new Error("window requires rolling mode");

  let anchor: number | undefined;
  if (modes.includes("anchored")) {
    const raw = input.anchor;
    if (!raw || !/^(\d{4}-\d{2}-\d{2})(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z)?$/.test(raw)) {
      throw new Error("Anchored VWAP requires an anchor UTC date or timestamp ending in Z");
    }
    anchor = Date.parse(raw);
    const day = Date.parse(raw.slice(0, 10));
    if (!Number.isFinite(anchor) || !Number.isFinite(day) || iso(day).slice(0, 10) !== raw.slice(0, 10)) {
      throw new Error("Invalid anchor time");
    }
  }

  const make = (interval: KlineInterval) => {
    if (!Object.prototype.hasOwnProperty.call(INTERVAL_MS, interval)) throw new Error("Unsupported interval");
    const step = INTERVAL_MS[interval];
    const end = Math.floor(now / step) * step;
    const plans: Plan[] = modes.map(mode => {
      if (mode === "rolling") {
        return { mode, start: end - (window + Math.max(1, history)) * step, previousPeriod: false };
      }
      if (mode === "anchored") {
        if (anchor! % step !== 0) throw new Error("anchor must align to the " + interval + " interval");
        if (anchor! >= end) throw new Error("No closed candle exists since the anchor");
        return { mode, start: anchor!, previousPeriod: false };
      }
      let start = periodStart(end, mode);
      const previousPeriod = start === end;
      if (previousPeriod) start = periodStart(end - step, mode);
      return { mode, start, previousPeriod };
    });
    for (const p of plans) {
      if (p.start < 0) throw new Error("VWAP start must be after 1970");
      if (p.start % step !== 0) throw new Error("VWAP period does not align to " + interval);
    }
    const start = Math.min(...plans.map(p => p.start));
    return { interval, step, end, plans, start, required: Math.round((end - start) / step) };
  };

  let selected: ReturnType<typeof make> | undefined;
  if (input.interval !== undefined) {
    selected = make(input.interval);
  } else {
    const preferred: KlineInterval[] =
      modes.length === 1 && modes[0] === "daily" ? ["15m", "1h", "1d"] :
      modes.every(m => m === "monthly") ? ["1d"] :
      ["1h", "4h", "1d"];
    const errors: string[] = [];
    for (const interval of [...new Set(preferred)]) {
      try {
        const candidate = make(interval);
        if (candidate.required <= 290) { selected = candidate; break; }
        errors.push(interval + " needs " + candidate.required + " candles");
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
    if (!selected) throw new Error("No automatic interval covers this selection. Use a more recent anchor or fewer modes. " + [...new Set(errors)].join("; "));
  }
  if (selected.required > 298) {
    throw new Error("This selection needs " + selected.required + " candles per exchange; the limit is 298. Use a longer interval.");
  }
  return { symbol, exchanges, modes, window, history, bands, source, ...selected };
}

type Selection = ReturnType<typeof validate>;

function valid(c: Candle, step: number): boolean {
  return [c.openTimeMs, c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite) &&
    c.openTimeMs % step === 0 && c.low > 0 && c.open > 0 && c.close > 0 && c.volume >= 0 &&
    c.high >= Math.max(c.open, c.close, c.low) && c.low <= Math.min(c.open, c.close);
}

class Stats {
  weight = 0;
  mean = 0;
  m2 = 0;
  first = 0;
  changed = false;

  add(price: number, volume: number): void {
    if (volume === 0) return;
    if (this.weight === 0) {
      this.weight = volume;
      this.mean = price;
      this.first = price;
      return;
    }
    if (price !== this.first) this.changed = true;
    const total = this.weight + volume;
    if (this.changed) {
      const delta = price - this.mean;
      this.mean += delta * volume / total;
      this.m2 += volume * delta * (price - this.mean);
    }
    this.weight = total;
  }
}

export function calculateExchangeVwap(candles: readonly Candle[], selection: Selection, plan: Plan) {
  const { step, end, source, window, bands, history } = selection;
  const map = new Map(candles.map(c => [c.openTimeMs, c]));
  const price = (c: Candle): number =>
    source === "close" ? c.close :
    source === "ohlc4" ? (c.open + c.high + c.low + c.close) / 4 :
    (c.high + c.low + c.close) / 3;

  let stats = new Stats();
  let missing = 0;
  type Point = {
    time: string;
    close: number;
    cumulativeVolume: number;
    vwap: number | null;
    standardDeviation: number | null;
    bands: { multiplier: number; lower: number; upper: number }[];
    distancePercent: number | null;
    cross: "above" | "below" | null;
    missingCandles: number;
  };
  const points: Point[] = [];
  const loopStart = plan.mode === "rolling" ? plan.start + window * step : plan.start;

  for (let t = plan.start; t < end; t += step) {
    const c = map.get(t);
    if (plan.mode === "rolling") {
      if (t < loopStart) continue;
      stats = new Stats();
      missing = 0;
      for (let j = t - (window - 1) * step; j <= t; j += step) {
        const item = map.get(j);
        if (item) stats.add(price(item), item.volume);
        else missing++;
      }
    } else if (c) {
      stats.add(price(c), c.volume);
    } else {
      missing++;
    }
    if (!c) continue;
    const vwap = stats.weight > 0 ? stats.mean : null;
    const deviation = stats.weight > 0 ? Math.sqrt(Math.max(0, stats.m2 / stats.weight)) : null;
    const previous = points.at(-1);
    let cross: Point["cross"] = null;
    if (previous && previous.vwap !== null && vwap !== null && Date.parse(previous.time) + step === t) {
      if (previous.close <= previous.vwap && c.close > vwap) cross = "above";
      else if (previous.close >= previous.vwap && c.close < vwap) cross = "below";
    }
    points.push({
      time: iso(t),
      close: c.close,
      cumulativeVolume: stats.weight,
      vwap,
      standardDeviation: deviation,
      bands: vwap !== null && deviation !== null ? bands.map(multiplier => ({
        multiplier, lower: vwap - multiplier * deviation, upper: vwap + multiplier * deviation,
      })) : [],
      distancePercent: vwap !== null ? (c.close / vwap - 1) * 100 : null,
      cross,
      missingCandles: missing,
    });
  }
  let missingTotal = 0;
  for (let t = plan.start; t < end; t += step) if (!map.has(t)) missingTotal++;
  const latest = points.at(-1);
  if (!latest) throw new Error("No closed candles available for " + plan.mode + " VWAP");
  const visible = plan.mode === "rolling" ? points.slice(-Math.max(1, history)) : points;
  const crosses = (plan.mode === "rolling" ? visible : points)
    .filter(p => p.cross !== null)
    .map(p => ({ time: p.time, direction: p.cross, close: p.close, vwap: p.vwap }));
  return {
    mode: plan.mode,
    startTime: iso(plan.mode === "rolling" ? end - window * step : plan.start),
    endTime: iso(end),
    previousCompletedPeriod: plan.previousPeriod,
    candleCount: points.length,
    missingCandles: plan.mode === "rolling" ? latest.missingCandles : missingTotal,
    partial: plan.mode === "rolling" ? latest.missingCandles > 0 : missingTotal > 0,
    stale: Date.parse(latest.time) + step < end,
    position: latest.vwap === null ? null :
      latest.close > latest.vwap ? "above" as const :
      latest.close < latest.vwap ? "below" as const : "equal" as const,
    latest,
    crossoverCount: crosses.length,
    recentCrossovers: crosses.slice(-10),
    ...(history > 0 ? { history: points.slice(-history) } : {}),
  };
}

export async function getCrossExchangeVwap(
  input: VwapInput = {},
  loader: typeof fetchKlines = fetchKlines,
  now: number = Date.now(),
) {
  const selection = validate(input, now);
  const { symbol, exchanges, interval, step, start, end, modes } = selection;
  const errors: { exchange: ExchangeId; error: string }[] = [];
  const settled = await Promise.all(exchanges.map(async exchange => {
    try {
      const loaded = await loader(exchange, symbol, interval, Math.min(498, selection.required + 2), input.market);
      const map = new Map<number, Candle>();
      let invalidCandles = 0;
      for (const c of loaded.candles) {
        if (c.openTimeMs < start || c.openTimeMs >= end) continue;
        if (!valid(c, step)) { invalidCandles++; continue; }
        map.set(c.openTimeMs, c);
      }
      const candles = [...map.values()].sort((a, b) => a.openTimeMs - b.openTimeMs);
      const values = selection.plans.map(plan => calculateExchangeVwap(candles, selection, plan));
      return {
        exchange,
        symbol: loaded.symbol,
        market: loaded.market,
        invalidCandles,
        values,
      };
    } catch (error) {
      errors.push({ exchange, error: formatExchangeError(error) });
      return null;
    }
  }));
  const results = settled.filter((r): r is NonNullable<typeof r> => r !== null);
  const summary = modes.map(mode => {
    const rows = results.flatMap(r => r.values.filter(v => v.mode === mode).map(v => ({ exchange: r.exchange, value: v })));
    const distances = rows.flatMap(r => r.value.latest.distancePercent === null ? [] : [r.value.latest.distancePercent]).sort((a, b) => a - b);
    const mid = Math.floor(distances.length / 2);
    return {
      mode,
      above: rows.filter(r => r.value.position === "above").map(r => r.exchange),
      below: rows.filter(r => r.value.position === "below").map(r => r.exchange),
      equal: rows.filter(r => r.value.position === "equal").map(r => r.exchange),
      partial: rows.filter(r => r.value.partial || r.value.stale).map(r => r.exchange),
      medianDistancePercent: !distances.length ? null :
        distances.length % 2 ? distances[mid]! : (distances[mid - 1]! + distances[mid]!) / 2,
    };
  });
  return {
    symbol,
    interval,
    source: selection.source,
    endTime: iso(end),
    requested: exchanges.length,
    succeeded: results.length,
    summary,
    results,
    errors,
    notes: "Estimated from closed candles, separately for each exchange. Daily VWAP resets at 00:00 UTC, weekly VWAP on Monday and monthly VWAP on the first day of the month. If the current period has no closed candle yet, the previous completed period is returned and previousCompletedPeriod is true.",
  };
}

export function parseVwapSelection(input: VwapInput, now = Date.now()): Selection {
  return validate(input, now);
}
