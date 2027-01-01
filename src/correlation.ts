import { formatExchangeError } from "./exchanges.js";
import {
  INTERVAL_MS,
  fetchKlines,
  type Candle,
  type KlineInterval,
  type MarketKind,
} from "./market-data.js";
import { ALL_EXCHANGES, type ExchangeId } from "./types.js";

export interface CorrelationInput {
  symbols?: string[];
  benchmark?: string;
  exchanges?: ExchangeId[];
  interval?: KlineInterval;
  limit?: number;
  market?: MarketKind;
  rollingWindow?: number;
}

const round = (n: number): number => Number(n.toFixed(6));
const mean = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

function covariance(a: readonly number[], b: readonly number[]): number {
  const ma = mean(a);
  const mb = mean(b);
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += (a[i] - ma) * (b[i] - mb);
  return sum / (a.length - 1);
}

export function compareReturns(a: Map<number, number>, b: Map<number, number>) {
  const times = [...a.keys()].filter((t) => b.has(t)).sort((x, y) => x - y);
  const x = times.map((t) => a.get(t) as number);
  const y = times.map((t) => b.get(t) as number);
  if (times.length < 3) {
    return { samples: times.length, correlation: null, beta: null };
  }
  const vx = covariance(x, x);
  const vy = covariance(y, y);
  const cov = covariance(x, y);
  const correlation = vx > 0 && vy > 0
    ? Math.max(-1, Math.min(1, cov / Math.sqrt(vx * vy)))
    : null;
  return {
    samples: times.length,
    correlation: correlation === null ? null : round(correlation),
    beta: vy > 0 ? round(cov / vy) : null,
  };
}

export function logarithmicReturns(
  candles: readonly Candle[],
  step: number,
  limit: number,
  now: number,
): Map<number, number> {
  const closes = new Map<number, number>();
  for (const c of candles) {
    if (Number.isFinite(c.openTimeMs) && Number.isFinite(c.close) && c.close > 0 && c.openTimeMs + step <= now) {
      closes.set(c.openTimeMs, c.close);
    }
  }
  const times = [...closes.keys()].sort((a, b) => a - b).slice(-(limit + 1));
  const returns = new Map<number, number>();
  for (const t of times) {
    const previous = closes.get(t - step);
    const current = closes.get(t) as number;
    if (previous !== undefined) returns.set(t, Math.log(current / previous));
  }
  return new Map([...returns].slice(-limit));
}

interface Loaded {
  input: string;
  symbol: string;
  market: MarketKind;
  returns: Map<number, number>;
}

export async function getCorrelations(
  input: CorrelationInput = {},
  loader: typeof fetchKlines = fetchKlines,
  now: number = Date.now(),
) {
  const interval = input.interval ?? "1h";
  const limit = input.limit ?? 100;
  const rollingWindow = input.rollingWindow ?? Math.min(24, Math.floor(limit / 2));
  const symbols = [...new Set((input.symbols ?? ["ETH", "SOL", "HYPE"]).map((s) => s.trim()))];
  const benchmark = (input.benchmark ?? "BTC").trim();
  const exchanges = [...new Set(input.exchanges ?? [...ALL_EXCHANGES])];

  for (const s of [...symbols, benchmark]) {
    if (!s || s.length > 50) throw new Error("Provide symbols of 1 to 50 characters");
  }
  if (!symbols.length || symbols.length > 6) throw new Error("Provide between 1 and 6 symbols");
  if (!exchanges.length || exchanges.length > 10 || exchanges.some((e) => !ALL_EXCHANGES.includes(e))) {
    throw new Error("Provide between 1 and 10 supported exchanges");
  }
  if (exchanges.length * (symbols.length + (symbols.includes(benchmark) ? 0 : 1)) > 60) {
    throw new Error("Request at most 60 exchange and symbol combinations, including the benchmark");
  }
  if (!Object.prototype.hasOwnProperty.call(INTERVAL_MS, interval)) throw new Error("Unsupported interval");
  if (!Number.isInteger(limit) || limit < 10 || limit > 299) throw new Error("limit must be an integer between 10 and 299");
  if (!Number.isInteger(rollingWindow) || rollingWindow < 3 || rollingWindow > limit) {
    throw new Error("rollingWindow must be an integer between 3 and limit");
  }

  const step = INTERVAL_MS[interval];
  const requestedSymbols = [...new Set([benchmark, ...symbols])];
  const errors: { exchange: ExchangeId; symbol: string; error: string }[] = [];

  const results = await Promise.all(exchanges.map(async (exchange) => {
    const loaded: Loaded[] = [];
    // Limit concurrent requests to two per exchange.
    for (let i = 0; i < requestedSymbols.length; i += 2) {
      const batch = requestedSymbols.slice(i, i + 2);
      const settled = await Promise.allSettled(batch.map(async (symbol): Promise<Loaded> => {
        const result = await loader(exchange, symbol, interval, limit + 1, input.market);
        const returns = logarithmicReturns(result.candles, step, limit, now);
        if (returns.size < 3) throw new Error("Fewer than three consecutive closed candle returns");
        return { input: symbol, symbol: result.symbol, market: result.market, returns };
      }));
      settled.forEach((item, j) => {
        if (item.status === "fulfilled") loaded.push(item.value);
        else errors.push({ exchange, symbol: batch[j], error: formatExchangeError(item.reason) });
      });
    }
    if (!loaded.length) return null;

    const base = loaded.find((item) => item.input === benchmark);
    const matrix = loaded.map((a) =>
      loaded.map((b) => compareReturns(a.returns, b.returns).correlation),
    );
    const assets = loaded.map((item) => {
      const values = [...item.returns.values()];
      const sd = Math.sqrt(covariance(values, values));
      const comparison = base ? compareReturns(item.returns, base.returns) : null;
      let rolling: {
        window: number;
        latest: ReturnType<typeof compareReturns> | null;
        minimumCorrelation: number | null;
        maximumCorrelation: number | null;
        windows: number;
      } | null = null;
      if (base) {
        const common = [...item.returns.keys()].filter((t) => base.returns.has(t)).sort((a, b) => a - b);
        const correlations: number[] = [];
        let latest: ReturnType<typeof compareReturns> | null = null;
        for (let end = rollingWindow; end <= common.length; end++) {
          const times = common.slice(end - rollingWindow, end);
          const a = new Map(times.map((t) => [t, item.returns.get(t) as number]));
          const b = new Map(times.map((t) => [t, base.returns.get(t) as number]));
          latest = compareReturns(a, b);
          if (latest.correlation !== null) correlations.push(latest.correlation);
        }
        rolling = {
          window: rollingWindow,
          latest,
          minimumCorrelation: correlations.length ? Math.min(...correlations) : null,
          maximumCorrelation: correlations.length ? Math.max(...correlations) : null,
          windows: Math.max(0, common.length - rollingWindow + 1),
        };
      }
      const times = [...item.returns.keys()].sort((a, b) => a - b);
      return {
        input: item.input,
        symbol: item.symbol,
        market: item.market,
        returns: values.length,
        from: new Date(times[0]).toISOString(),
        to: new Date(times[times.length - 1]).toISOString(),
        volatilityPercent: round(sd * 100),
        annualisedVolatilityPercent: round(sd * Math.sqrt(365 * 86_400_000 / step) * 100),
        benchmark: comparison,
        rolling,
      };
    });
    return {
      exchange,
      benchmarkAvailable: Boolean(base),
      matrixSymbols: loaded.map((item) => item.input),
      correlationMatrix: matrix,
      assets,
    };
  }));

  const available = results.flatMap((r) => r ? [r] : []);
  const summary = requestedSymbols
    .filter((symbol) => symbol !== benchmark)
    .map((symbol) => {
      const values = available.flatMap((r) => {
        const a = r.assets.find((item) => item.input === symbol);
        return a?.benchmark?.correlation !== null && a?.benchmark?.correlation !== undefined
          ? [{ exchange: r.exchange, correlation: a.benchmark.correlation, beta: a.benchmark.beta }]
          : [];
      });
      return {
        symbol,
        benchmark,
        byExchange: values,
        correlationRange: values.length
          ? {
              minimum: Math.min(...values.map((v) => v.correlation)),
              maximum: Math.max(...values.map((v) => v.correlation)),
            }
          : null,
      };
    });

  errors.sort((a, b) => exchanges.indexOf(a.exchange) - exchanges.indexOf(b.exchange));
  return {
    benchmark,
    interval,
    limit,
    requested: exchanges.length,
    succeeded: available.length,
    exchanges: available,
    summary,
    errors,
    notes:
      "Pearson correlation and beta use logarithmic returns of closed candles. Returns are matched by candle opening time; missing intervals are skipped rather than joined. Beta is the asset's covariance with the benchmark divided by benchmark variance. Null values indicate insufficient overlapping data or constant returns. Each exchange is calculated separately.",
  };
}
