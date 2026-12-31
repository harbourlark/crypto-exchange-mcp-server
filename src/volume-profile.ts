import { formatExchangeError } from "./exchanges.js";
import {
  INTERVAL_MS,
  fetchKlines,
  type Candle,
  type KlineInterval,
  type MarketKind,
} from "./market-data.js";
import type { ExchangeId } from "./types.js";

export interface VolumeProfileInput {
  symbol?: string;
  exchanges?: ExchangeId[];
  interval?: KlineInterval;
  limit?: number;
  market?: MarketKind;
  bins?: number;
  valueAreaPercent?: number;
}

function round(value: number): number {
  return Number(value.toPrecision(12));
}

export function calculateVolumeProfile(
  candles: readonly Candle[],
  bins: number,
  valueAreaPercent: number,
) {
  if (!candles.length) throw new Error("No closed candles are available");
  const low = Math.min(...candles.map((c) => c.low));
  const high = Math.max(...candles.map((c) => c.high));
  const count = high === low ? 1 : bins;
  const width = count === 1 && high === low ? 0 : (high - low) / count;
  const volumes = new Array<number>(count).fill(0);
  const indexOf = (price: number) =>
    width === 0 ? 0 : Math.max(0, Math.min(count - 1, Math.floor((price - low) / width)));

  let totalVolume = 0;
  let weightedPrice = 0;
  for (const c of candles) {
    totalVolume += c.volume;
    weightedPrice += ((c.high + c.low + c.close) / 3) * c.volume;
    if (c.high === c.low || width === 0) {
      volumes[indexOf(c.close)] += c.volume;
      continue;
    }
    const range = c.high - c.low;
    for (let i = indexOf(c.low); i <= indexOf(c.high); i++) {
      const binLow = low + i * width;
      const binHigh = i === count - 1 ? high : low + (i + 1) * width;
      const overlap = Math.min(c.high, binHigh) - Math.max(c.low, binLow);
      if (overlap > 0) volumes[i] += (c.volume * overlap) / range;
    }
  }

  const rows = volumes.map((volume, i) => ({
    low: round(low + i * width),
    high: round(i === count - 1 ? high : low + (i + 1) * width),
    midpoint: round(low + (i + 0.5) * width),
    volume: round(volume),
    volumePercent: totalVolume > 0 ? round((volume / totalVolume) * 100) : 0,
  }));

  const first = candles[0];
  const last = candles[candles.length - 1];
  let pocIndex = 0;
  for (let i = 1; i < count; i++) {
    if (volumes[i] > volumes[pocIndex]) pocIndex = i;
  }

  let area:
    | {
        low: number;
        high: number;
        volumePercent: number;
        lastClosePosition: "above" | "below" | "inside";
      }
    | null = null;
  if (totalVolume > 0) {
    let left = pocIndex;
    let right = pocIndex;
    let included = volumes[pocIndex];
    const target = (totalVolume * valueAreaPercent) / 100;
    while (included < target && (left > 0 || right < count - 1)) {
      const below = left > 0 ? volumes[left - 1] : -1;
      const above = right < count - 1 ? volumes[right + 1] : -1;
      if (above > below) {
        right++;
        included += volumes[right];
      } else {
        left--;
        included += volumes[left];
      }
    }
    area = {
      low: rows[left].low,
      high: rows[right].high,
      volumePercent: round((included / totalVolume) * 100),
      lastClosePosition:
        last.close > rows[right].high ? "above" : last.close < rows[left].low ? "below" : "inside",
    };
  }

  const vwap = totalVolume > 0 ? weightedPrice / totalVolume : null;
  return {
    from: first.openTime,
    to: last.openTime,
    candles: candles.length,
    low,
    high,
    lastClose: last.close,
    totalVolume: round(totalVolume),
    vwap: vwap === null ? null : round(vwap),
    lastCloseVsVwapPercent: vwap === null ? null : round((last.close / vwap - 1) * 100),
    pointOfControl: totalVolume > 0 ? rows[pocIndex] : null,
    valueArea: area,
    profile: rows,
  };
}

export async function getVolumeProfile(
  input: VolumeProfileInput = {},
  loader: typeof fetchKlines = fetchKlines,
  now: number = Date.now(),
) {
  const symbol = (input.symbol ?? "BTC").trim();
  const exchanges = [...new Set(input.exchanges ?? ["hyperliquid" as ExchangeId])];
  const interval = input.interval ?? "1h";
  const limit = input.limit ?? 100;
  const bins = input.bins ?? 20;
  const valueAreaPercent = input.valueAreaPercent ?? 70;
  if (!symbol || symbol.length > 50) throw new Error("Provide a symbol of 1 to 50 characters");
  if (!exchanges.length || exchanges.length > 10) throw new Error("Provide between 1 and 10 exchanges");
  if (!Object.prototype.hasOwnProperty.call(INTERVAL_MS, interval)) throw new Error("Unsupported interval");
  if (!Number.isInteger(limit) || limit < 10 || limit > 299) {
    throw new Error("limit must be an integer between 10 and 299");
  }
  if (!Number.isInteger(bins) || bins < 5 || bins > 50) {
    throw new Error("bins must be an integer between 5 and 50");
  }
  if (!Number.isFinite(valueAreaPercent) || valueAreaPercent < 10 || valueAreaPercent > 100) {
    throw new Error("valueAreaPercent must be between 10 and 100");
  }

  const step = INTERVAL_MS[interval];
  const settled = await Promise.all(
    exchanges.map(async (exchange) => {
      try {
        const result = await loader(exchange, symbol, interval, limit + 1, input.market);
        const map = new Map<number, Candle>();
        for (const c of result.candles) {
          if (
            ![c.openTimeMs, c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite) ||
            !(c.low > 0) ||
            !(c.open > 0) ||
            !(c.close > 0) ||
            c.high < c.low ||
            c.high < Math.max(c.open, c.close) ||
            c.low > Math.min(c.open, c.close) ||
            c.volume < 0 ||
            c.openTimeMs + step > now
          ) continue;
          map.set(c.openTimeMs, c);
        }
        const candles = [...map.values()].sort((a, b) => a.openTimeMs - b.openTimeMs).slice(-limit);
        if (!candles.length) throw new Error("No closed candles are available");
        return { exchange, result, candles };
      } catch (error) {
        return { exchange, error: formatExchangeError(error) };
      }
    }),
  );

  const loaded = settled.flatMap((s) => ("result" in s && s.result && s.candles ? [{ exchange: s.exchange, result: s.result, candles: s.candles }] : []));
  const errors: { exchange: ExchangeId; error: string }[] = settled.flatMap((s) =>
    "error" in s && s.error !== undefined ? [{ exchange: s.exchange, error: s.error }] : [],
  );
  const start = loaded.length ? Math.max(...loaded.map((s) => s.candles[0].openTimeMs)) : 0;
  const end = loaded.length ? Math.min(...loaded.map((s) => s.candles[s.candles.length - 1].openTimeMs)) : 0;

  const profiles = loaded.flatMap((s) => {
    const candles = s.candles.filter((c) => c.openTimeMs >= start && c.openTimeMs <= end);
    if (!candles.length) {
      errors.push({ exchange: s.exchange, error: "No candles in the common time window" });
      return [];
    }
    let missingIntervals = 0;
    for (let i = 1; i < candles.length; i++) {
      missingIntervals += Math.max(0, Math.round((candles[i].openTimeMs - candles[i - 1].openTimeMs) / step) - 1);
    }
    return [{
      exchange: s.exchange,
      symbol: s.result.symbol,
      market: s.result.market,
      missingIntervals,
      ...calculateVolumeProfile(candles, bins, valueAreaPercent),
    }];
  });

  return {
    symbol,
    interval,
    commonWindow:
      profiles.length > 0
        ? { from: new Date(start).toISOString(), to: new Date(end).toISOString() }
        : null,
    requested: exchanges.length,
    succeeded: profiles.length,
    profiles,
    errors,
    notes:
      "Estimated from closed OHLCV candles by distributing each candle's volume evenly across its high-to-low range. Volume units differ between exchanges, so compare percentages rather than absolute volumes across venues. Each exchange has its own price bins.",
  };
}
