import { formatExchangeError } from "./exchanges.js";
import {
  INTERVAL_MS,
  fetchKlines,
  type Candle,
  type KlineInterval,
  type MarketKind,
} from "./market-data.js";
import { ALL_EXCHANGES, type ExchangeId } from "./types.js";

export interface IchimokuInput {
  symbol?: string;
  exchanges?: ExchangeId[];
  interval?: KlineInterval;
  limit?: number;
  market?: MarketKind;
  conversionPeriod?: number;
  basePeriod?: number;
  leadingPeriod?: number;
  displacement?: number;
  history?: number;
}

export interface IchimokuSettings {
  conversionPeriod: number;
  basePeriod: number;
  leadingPeriod: number;
  displacement: number;
  history: number;
}

const DEFAULTS: IchimokuSettings = {
  conversionPeriod: 9,
  basePeriod: 26,
  leadingPeriod: 52,
  displacement: 26,
  history: 0,
};

type Position = "above" | "inside" | "below";
type Direction = "above" | "equal" | "below";

function relation(a: number, b: number): Direction {
  return a > b ? "above" : a < b ? "below" : "equal";
}

function cross(previous: number, current: number): "up" | "down" | null {
  if (previous <= 0 && current > 0) return "up";
  if (previous >= 0 && current < 0) return "down";
  return null;
}

interface Cloud {
  spanA: number;
  spanB: number;
  top: number;
  bottom: number;
  thicknessPercent: number;
}

function cloud(a: number, b: number): Cloud {
  const top = Math.max(a, b), bottom = Math.min(a, b);
  return { spanA: a, spanB: b, top, bottom, thicknessPercent: (top - bottom) / ((top + bottom) / 2) * 100 };
}

function position(price: number, c: Cloud): Position {
  return price > c.top ? "above" : price < c.bottom ? "below" : "inside";
}

interface Event {
  time: string;
  type: "conversion-base cross" | "cloud position change" | "cloud twist";
  from: string;
  to: string;
  close: number;
  pricePosition: Position;
}

export function calculateIchimoku(input: readonly Candle[], interval: KlineInterval, settings: IchimokuSettings = DEFAULTS) {
  const step = INTERVAL_MS[interval];
  const { conversionPeriod, basePeriod, leadingPeriod, displacement, history } = settings;
  let gapStart = 0;
  let missingIntervals = 0;
  for (let i = 1; i < input.length; i++) {
    const difference = input[i].openTimeMs - input[i - 1].openTimeMs;
    if (difference !== step) {
      gapStart = i;
      missingIntervals += Math.max(0, Math.round(difference / step) - 1);
    }
  }
  const candles = input.slice(gapStart);
  const required = leadingPeriod + displacement;
  if (candles.length < required) {
    throw new Error("Ichimoku needs at least " + required + " consecutive closed candles; found " + candles.length +
      (missingIntervals ? " after the latest missing candle interval" : ""));
  }
  const midpoint = (i: number, period: number): number | null => {
    if (i + 1 < period) return null;
    let high = -Infinity, low = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      high = Math.max(high, candles[j].high);
      low = Math.min(low, candles[j].low);
    }
    return (high + low) / 2;
  };
  const calculated = candles.map((_, i) => {
    const conversion = midpoint(i, conversionPeriod);
    const base = midpoint(i, basePeriod);
    return {
      conversion,
      base,
      spanA: conversion !== null && base !== null ? (conversion + base) / 2 : null,
      spanB: midpoint(i, leadingPeriod),
    };
  });
  const rows = candles.flatMap((c, i) => {
    if (i < required - 1) return [];
    const current = calculated[i];
    const past = calculated[i - displacement];
    const currentCloud = cloud(past.spanA!, past.spanB!);
    const pastClose = candles[i - displacement].close;
    return [{
      time: new Date(c.openTimeMs).toISOString(),
      close: c.close,
      conversion: current.conversion!,
      base: current.base!,
      cloud: currentCloud,
      pricePosition: position(c.close, currentCloud),
      conversionVsBase: relation(current.conversion!, current.base!),
      lagging: {
        time: new Date(c.openTimeMs - displacement * step).toISOString(),
        value: c.close,
        closeAtLaggedTime: pastClose,
        relativeToPastClose: relation(c.close, pastClose),
      },
    }];
  });

  const events: Event[] = [];
  for (let i = 1; i < rows.length; i++) {
    const before = rows[i - 1], row = rows[i];
    const tk = cross(before.conversion - before.base, row.conversion - row.base);
    if (tk) events.push({
      time: row.time, type: "conversion-base cross", from: before.conversionVsBase,
      to: row.conversionVsBase, close: row.close, pricePosition: row.pricePosition,
    });
    if (before.pricePosition !== row.pricePosition) events.push({
      time: row.time, type: "cloud position change", from: before.pricePosition,
      to: row.pricePosition, close: row.close, pricePosition: row.pricePosition,
    });
    if (cross(before.cloud.spanA - before.cloud.spanB, row.cloud.spanA - row.cloud.spanB)) {
      events.push({
        time: row.time, type: "cloud twist",
        from: relation(before.cloud.spanA, before.cloud.spanB),
        to: relation(row.cloud.spanA, row.cloud.spanB),
        close: row.close, pricePosition: row.pricePosition,
      });
    }
  }

  const lastIndex = candles.length - 1;
  const latest = rows[rows.length - 1];
  const last = candles[lastIndex];
  const projectedCloud = Array.from({ length: displacement }, (_, offset) => {
    const source = calculated[lastIndex - displacement + 1 + offset];
    return { time: new Date(last.openTimeMs + (offset + 1) * step).toISOString(), ...cloud(source.spanA!, source.spanB!) };
  });
  const futureTwists: { time: string; from: Direction; to: Direction }[] = [];
  let previousCloud = latest.cloud;
  for (const next of projectedCloud) {
    if (cross(previousCloud.spanA - previousCloud.spanB, next.spanA - next.spanB)) {
      futureTwists.push({
        time: next.time,
        from: relation(previousCloud.spanA, previousCloud.spanB),
        to: relation(next.spanA, next.spanB),
      });
    }
    previousCloud = next;
  }
  const distanceToCloudPercent =
    latest.pricePosition === "above" ? (latest.close / latest.cloud.top - 1) * 100 :
    latest.pricePosition === "below" ? (latest.close / latest.cloud.bottom - 1) * 100 : 0;
  const bullish = latest.pricePosition === "above" && latest.conversion > latest.base &&
    latest.cloud.spanA > latest.cloud.spanB && latest.lagging.relativeToPastClose === "above";
  const bearish = latest.pricePosition === "below" && latest.conversion < latest.base &&
    latest.cloud.spanA < latest.cloud.spanB && latest.lagging.relativeToPastClose === "below";
  return {
    candlesUsed: candles.length,
    missingIntervals,
    discardedBeforeGap: gapStart,
    latest: {
      ...latest,
      distanceToCloudPercent,
      alignment: bullish ? "bullish" : bearish ? "bearish" : "mixed",
    },
    projectedCloud,
    futureTwists,
    recentEvents: events.slice(-20),
    ...(history > 0 ? { history: rows.slice(-history) } : {}),
  };
}

function valid(c: Candle): boolean {
  return [c.openTimeMs, c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite) &&
    c.low > 0 && c.open > 0 && c.close > 0 && c.volume >= 0 &&
    c.high >= Math.max(c.open, c.close, c.low) && c.low <= Math.min(c.open, c.close);
}

export async function getIchimoku(
  input: IchimokuInput = {},
  loader: typeof fetchKlines = fetchKlines,
  now: number = Date.now(),
) {
  const symbol = (input.symbol ?? "BTC").trim();
  const exchanges = [...new Set<ExchangeId>(input.exchanges ?? ALL_EXCHANGES)];
  const interval = input.interval ?? "1h";
  const limit = input.limit ?? 250;
  const settings: IchimokuSettings = {
    conversionPeriod: input.conversionPeriod ?? DEFAULTS.conversionPeriod,
    basePeriod: input.basePeriod ?? DEFAULTS.basePeriod,
    leadingPeriod: input.leadingPeriod ?? DEFAULTS.leadingPeriod,
    displacement: input.displacement ?? DEFAULTS.displacement,
    history: input.history ?? DEFAULTS.history,
  };
  if (!symbol || symbol.length > 50) throw new Error("Provide a symbol of 1 to 50 characters");
  if (!exchanges.length || exchanges.length > 10 || exchanges.some(e => !ALL_EXCHANGES.includes(e))) {
    throw new Error("Provide between 1 and 10 supported exchanges");
  }
  if (!Object.prototype.hasOwnProperty.call(INTERVAL_MS, interval)) throw new Error("Unsupported interval");
  const check = (name: string, value: number, min: number, max: number) => {
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(name + " must be an integer between " + min + " and " + max);
    }
  };
  check("limit", limit, 10, 299);
  check("conversionPeriod", settings.conversionPeriod, 1, 100);
  check("basePeriod", settings.basePeriod, 2, 150);
  check("leadingPeriod", settings.leadingPeriod, 3, 200);
  check("displacement", settings.displacement, 1, 99);
  check("history", settings.history, 0, 100);
  if (!(settings.conversionPeriod < settings.basePeriod && settings.basePeriod < settings.leadingPeriod)) {
    throw new Error("Periods must satisfy conversionPeriod < basePeriod < leadingPeriod");
  }
  if (limit < settings.leadingPeriod + settings.displacement) {
    throw new Error("limit must be at least leadingPeriod + displacement (" + (settings.leadingPeriod + settings.displacement) + ")");
  }
  const step = INTERVAL_MS[interval];
  const errors: { exchange: ExchangeId; error: string }[] = [];
  const settled = await Promise.all(exchanges.map(async exchange => {
    try {
      const result = await loader(exchange, symbol, interval, limit + 1, input.market);
      const map = new Map<number, Candle>();
      let invalidCandles = 0;
      for (const c of result.candles) {
        if (!valid(c)) { invalidCandles++; continue; }
        if (c.openTimeMs + step <= now) map.set(c.openTimeMs, c);
      }
      const candles = [...map.values()].sort((a, b) => a.openTimeMs - b.openTimeMs).slice(-limit);
      return {
        exchange,
        symbol: result.symbol,
        market: result.market,
        invalidCandles,
        ...calculateIchimoku(candles, interval, settings),
      };
    } catch (error) {
      errors.push({ exchange, error: formatExchangeError(error) });
      return null;
    }
  }));
  const results = settled.filter((r): r is NonNullable<typeof r> => r !== null);
  const summary = {
    above: results.filter(r => r.latest.pricePosition === "above").map(r => r.exchange),
    inside: results.filter(r => r.latest.pricePosition === "inside").map(r => r.exchange),
    below: results.filter(r => r.latest.pricePosition === "below").map(r => r.exchange),
    bullish: results.filter(r => r.latest.alignment === "bullish").map(r => r.exchange),
    bearish: results.filter(r => r.latest.alignment === "bearish").map(r => r.exchange),
    mixed: results.filter(r => r.latest.alignment === "mixed").map(r => r.exchange),
  };
  return {
    symbol,
    interval,
    settings,
    requested: exchanges.length,
    succeeded: results.length,
    summary,
    results,
    errors,
    notes: "Calculated from closed candles. The projected cloud shifts values already calculated into subsequent periods; it does not predict future prices. If candles are missing, only the consecutive candles after the latest gap are used.",
  };
}
