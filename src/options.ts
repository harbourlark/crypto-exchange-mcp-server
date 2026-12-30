import { RestClientV5 as BybitClient } from "bybit-api";
import { RestClient as OkxClient } from "okx-api";
import { RestClient as GateClient } from "gateio-api";
import { formatExchangeError } from "./exchanges.js";

export const OPTION_EXCHANGES = ["bybit", "okx", "gate"] as const;
export type OptionExchange = (typeof OPTION_EXCHANGES)[number];

export interface OptionContract {
  exchange: OptionExchange;
  symbol: string;
  expiry: string;
  market?: string;
  type: "call" | "put";
  strike: number;
  underlyingPrice: number | null;
  quoteAsset: string;
  settlementAsset: string;
  underlyingUnitsPerContract: number;
  bid: number | null;
  ask: number | null;
  bidUsd: number | null;
  askUsd: number | null;
  mark: number | null;
  markUsd: number | null;
  impliedVolatilityPercent: number | null;
  delta: number | null;
  gamma: number | null;
  vega: number | null;
  theta: number | null;
  openInterestContracts: number | null;
  openInterestUnderlying: number | null;
}

export interface OptionsQuery {
  symbol: string;
  exchanges?: OptionExchange[] | undefined;
  expiry?: string | undefined;
}

function numeric(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  if (String(value).trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function fields(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Unexpected options data in the exchange response.");
  }
  return Object.fromEntries(Object.entries(value));
}

function keyed(values: unknown[]): Map<string, Record<string, unknown>> {
  return new Map(values.map((value) => {
    const row = fields(value);
    return [String(row.instId), row] as const;
  }));
}

const rounded = (n: number): number => Number(n.toFixed(8));
const times = (a: number | null, b: number | null): number | null =>
  a === null || b === null ? null : rounded(a * b);
const positive = (n: number | null): number | null => n !== null && n > 0 ? n : null;

let bybit: BybitClient | undefined;
let okx: OkxClient | undefined;
let gate: GateClient | undefined;

async function fetchBybit(base: string): Promise<OptionContract[]> {
  const client = bybit ??= new BybitClient();
  const instruments = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const response = await client.getInstrumentsInfo({
      category: "option",
      baseCoin: base,
      limit: 1000,
      ...(cursor ? { cursor } : {}),
    });
    if (response.retCode !== 0) throw new Error("Bybit: " + response.retMsg);
    instruments.push(...response.result.list);
    cursor = response.result.nextPageCursor || undefined;
    if (cursor) {
      if (seen.has(cursor)) throw new Error("Bybit repeated an options pagination cursor.");
      seen.add(cursor);
    }
  } while (cursor);
  if (!instruments.length) throw new Error("No Bybit options found for " + base + ".");
  const response = await client.getTickers({ category: "option", baseCoin: base });
  if (response.retCode !== 0) throw new Error("Bybit: " + response.retMsg);
  const tickers = new Map(response.result.list.map((t) => [t.symbol, t]));
  return instruments.filter((i) => i.status === "Trading").map((i): OptionContract => {
    const t = tickers.get(i.symbol);
    const bid = positive(numeric(t?.bid1Price));
    const ask = positive(numeric(t?.ask1Price));
    const mark = numeric(t?.markPrice);
    const oi = numeric(t?.openInterest);
    return {
      exchange: "bybit",
      symbol: i.symbol,
      expiry: new Date(Number(i.deliveryTime)).toISOString(),
      type: i.optionsType === "Call" ? "call" : "put",
      strike: Number(i.symbol.split("-")[2]),
      underlyingPrice: numeric(t?.underlyingPrice),
      quoteAsset: i.quoteCoin,
      settlementAsset: i.settleCoin,
      underlyingUnitsPerContract: 1,
      bid,
      ask,
      bidUsd: bid,
      askUsd: ask,
      mark,
      markUsd: mark,
      impliedVolatilityPercent: times(positive(numeric(t?.markIv)), 100),
      delta: numeric(t?.delta),
      gamma: numeric(t?.gamma),
      vega: numeric(t?.vega),
      theta: numeric(t?.theta),
      openInterestContracts: oi,
      openInterestUnderlying: oi,
    };
  });
}

async function fetchOkx(base: string): Promise<OptionContract[]> {
  const client = okx ??= new OkxClient();
  const discovered = await client.getInstruments({ instType: "OPTION", uly: base + "-USD" });
  const instruments = discovered.filter((i) => i.state === "live");
  if (!instruments.length) throw new Error("No OKX options found for " + base + ".");
  const families = [...new Set(instruments.map((i) => i.instFamily))];
  const groups = await Promise.all(families.map(async (instFamily) => {
    const params = { instType: "OPTION" as const, instFamily };
    const [tickers, greeks, marks, oi] = await Promise.all([
      client.getTickers(params),
      client.getOptionMarketData({ instFamily }),
      client.getMarkPrice(params),
      client.getOpenInterest(params),
    ]);
    const tickerMap = new Map(tickers.map((t) => [t.instId, t]));
    const greekMap = keyed(greeks);
    const markMap = keyed(marks);
    const oiMap = keyed(oi);
    return instruments.filter((i) => i.instFamily === instFamily).map((i): OptionContract => {
      const t = tickerMap.get(i.instId);
      const g = greekMap.get(i.instId);
      const forward = numeric(g?.fwdPx);
      const conversion = i.ctType === "inverse" ? forward : 1;
      const bid = positive(numeric(t?.bidPx));
      const ask = positive(numeric(t?.askPx));
      const mark = numeric(markMap.get(i.instId)?.markPx);
      const oiRow = oiMap.get(i.instId);
      const size = Number(i.ctVal) * Number(i.ctMult || "1");
      const openInterest = numeric(oiRow?.oi);
      return {
        exchange: "okx",
        symbol: i.instId,
        expiry: new Date(Number(i.expTime)).toISOString(),
        market: i.instFamily,
        type: i.optType === "C" ? "call" : "put",
        strike: Number(i.stk),
        underlyingPrice: forward,
        quoteAsset: i.settleCcy || "USD",
        settlementAsset: i.settleCcy,
        underlyingUnitsPerContract: size,
        bid,
        ask,
        bidUsd: times(bid, conversion),
        askUsd: times(ask, conversion),
        mark,
        markUsd: times(mark, conversion),
        impliedVolatilityPercent: times(positive(numeric(g?.markVol)), 100),
        delta: numeric(g?.deltaBS),
        gamma: numeric(g?.gammaBS),
        vega: numeric(g?.vegaBS),
        theta: numeric(g?.thetaBS),
        openInterestContracts: openInterest,
        openInterestUnderlying: times(openInterest, size),
      };
    });
  }));
  return groups.flat();
}

async function fetchGate(base: string): Promise<OptionContract[]> {
  const client = gate ??= new GateClient();
  const underlying = base + "_USDT";
  const [contracts, tickers] = await Promise.all([
    client.getOptionsContracts({ underlying }),
    client.getOptionsTickers({ underlying }),
  ]);
  if (!contracts.length) throw new Error("No Gate.io options found for " + base + ".");
  const tickerMap = new Map(tickers.map((t) => [t.name, t]));
  return contracts.filter((c) => fields(c).is_active !== false).map((c): OptionContract => {
    const t = tickerMap.get(c.name);
    const bid = positive(numeric(t?.bid1_price));
    const ask = positive(numeric(t?.ask1_price));
    const mark = numeric(t?.mark_price ?? c.mark_price);
    const size = Number(c.multiplier);
    const oi = numeric(t?.position_size ?? c.position_size);
    return {
      exchange: "gate",
      symbol: c.name,
      expiry: new Date(c.expiration_time * 1000).toISOString(),
      type: c.is_call ? "call" : "put",
      strike: Number(c.strike_price),
      underlyingPrice: numeric(c.underlying_price),
      quoteAsset: "USDT",
      settlementAsset: "USDT",
      underlyingUnitsPerContract: size,
      bid,
      ask,
      bidUsd: bid,
      askUsd: ask,
      mark,
      markUsd: mark,
      impliedVolatilityPercent: times(positive(numeric(t?.mark_iv)), 100),
      delta: numeric(t?.delta),
      gamma: numeric(t?.gamma),
      vega: numeric(t?.vega),
      theta: numeric(t?.theta),
      openInterestContracts: oi,
      openInterestUnderlying: times(oi, size),
    };
  });
}

interface ExchangeResult {
  exchange: OptionExchange;
  contracts: OptionContract[];
  fetchedAt: string;
}

export interface OptionsLoaded {
  base: string;
  results: ExchangeResult[];
  errors: { exchange: OptionExchange; error: string }[];
}

export async function loadOptions(query: Pick<OptionsQuery, "symbol" | "exchanges">): Promise<OptionsLoaded> {
  const base = query.symbol.trim().toUpperCase();
  if (!/^[A-Z0-9]{1,20}$/.test(base)) throw new Error("Use a base asset symbol such as BTC or ETH.");
  const exchanges = [...new Set(query.exchanges?.length ? query.exchanges : OPTION_EXCHANGES)];
  const loaders: Record<OptionExchange, (base: string) => Promise<OptionContract[]>> = {
    bybit: fetchBybit,
    okx: fetchOkx,
    gate: fetchGate,
  };
  const settled = await Promise.allSettled(exchanges.map((exchange) => loaders[exchange](base)));
  const results: ExchangeResult[] = [];
  const errors: OptionsLoaded["errors"] = [];
  const now = Date.now();
  settled.forEach((result, index) => {
    const exchange = exchanges[index]!;
    if (result.status === "fulfilled") {
      results.push({
        exchange,
        contracts: result.value
          .filter((c) => Date.parse(c.expiry) > now && Number.isFinite(c.strike))
          .sort((a, b) => a.expiry.localeCompare(b.expiry) || a.strike - b.strike || a.type.localeCompare(b.type)),
        fetchedAt: new Date().toISOString(),
      });
    } else {
      errors.push({ exchange, error: formatExchangeError(result.reason) });
    }
  });
  return { base, results, errors };
}

function expiryDates(contracts: OptionContract[]): string[] {
  return [...new Set(contracts.map((c) => c.expiry.slice(0, 10)))].sort();
}

function selectExpiry(dates: string[], expiry: string | undefined): string | undefined {
  return !expiry || expiry === "nearest" ? dates[0] : dates.find((d) => d === expiry);
}

function closest(contracts: OptionContract[], distance: (c: OptionContract) => number): OptionContract | undefined {
  let best: OptionContract | undefined;
  for (const c of contracts) {
    if (!best || distance(c) < distance(best)) best = c;
  }
  return best;
}

function total(contracts: OptionContract[], value: (c: OptionContract) => number | null): number {
  return rounded(contracts.reduce((sum, c) => sum + (value(c) ?? 0), 0));
}

function summarise(contracts: OptionContract[], expiry: string) {
  const calls = contracts.filter((c) => c.type === "call");
  const puts = contracts.filter((c) => c.type === "put");
  const underlying = contracts.find((c) => c.underlyingPrice !== null)?.underlyingPrice ?? null;
  const implied = calls.concat(puts);
  const atm: number[] = [];
  if (underlying !== null) {
    for (const side of [calls, puts]) {
      const c = closest(side.filter((o) => o.impliedVolatilityPercent !== null), (o) => Math.abs(o.strike - underlying));
      if (c?.impliedVolatilityPercent != null) atm.push(c.impliedVolatilityPercent);
    }
  }
  const wing = (side: OptionContract[], target: number): number | null =>
    closest(
      side.filter((c) => c.delta !== null && c.impliedVolatilityPercent !== null),
      (c) => Math.abs(c.delta! - target),
    )?.impliedVolatilityPercent ?? null;
  const put25 = wing(puts, -0.25);
  const call25 = wing(calls, 0.25);
  const callOi = total(calls, (c) => c.openInterestUnderlying);
  const putOi = total(puts, (c) => c.openInterestUnderlying);
  return {
    expiry,
    contracts: implied.length,
    underlyingPrice: underlying,
    atmImpliedVolatilityPercent: atm.length ? Number((atm.reduce((a, b) => a + b, 0) / atm.length).toFixed(4)) : null,
    put25ImpliedVolatilityPercent: put25,
    call25ImpliedVolatilityPercent: call25,
    skewVolatilityPoints: put25 !== null && call25 !== null ? rounded(put25 - call25) : null,
    callOpenInterestUnderlying: callOi,
    putOpenInterestUnderlying: putOi,
    putCallOpenInterestRatio: callOi > 0 ? rounded(putOi / callOi) : null,
  };
}

export async function fetchOptionsExpiries(query: OptionsQuery) {
  const loaded = await loadOptions(query);
  const exchanges = loaded.results.map((r) => {
    const groups = new Map<string, OptionContract[]>();
    for (const c of r.contracts) {
      const key = c.expiry + "|" + (c.market ?? "");
      const group = groups.get(key);
      if (group) group.push(c);
      else groups.set(key, [c]);
    }
    return {
      exchange: r.exchange,
      fetchedAt: r.fetchedAt,
      expiries: [...groups.entries()]
        .filter(([expiry]) => !query.expiry || query.expiry === "nearest" || expiry.slice(0, 10) === query.expiry)
        .filter(([,], index) => query.expiry !== "nearest" || index === 0)
        .map(([, contracts]) => ({
        ...summarise(contracts, contracts[0]!.expiry),
        ...(contracts[0]!.market ? { market: contracts[0]!.market } : {}),
      })),
    };
  });
  return {
    symbol: loaded.base,
    succeeded: exchanges.length,
    exchanges,
    errors: loaded.errors,
  };
}

export async function fetchOptionsChain(query: OptionsQuery & {
  type?: "call" | "put" | "all" | undefined;
  strikes?: number | undefined;
  sort?: "strike" | "open_interest" | undefined;
}) {
  const loaded = await loadOptions(query);
  const count = query.strikes ?? 5;
  const exchanges = loaded.results.map((r) => {
    const available = expiryDates(r.contracts);
    const selected = selectExpiry(available, query.expiry);
    let contracts = r.contracts.filter((c) =>
      c.expiry.slice(0, 10) === selected &&
      (!query.type || query.type === "all" || c.type === query.type),
    );
    if (query.sort === "open_interest") {
      const strikes = [...new Set([...contracts]
        .sort((a, b) => (b.openInterestUnderlying ?? 0) - (a.openInterestUnderlying ?? 0))
        .map((c) => c.strike))];
      const keep = new Set(strikes.slice(0, count));
      contracts = contracts.filter((c) => keep.has(c.strike))
        .sort((a, b) => (b.openInterestUnderlying ?? 0) - (a.openInterestUnderlying ?? 0));
    } else {
      const underlying = contracts.find((c) => c.underlyingPrice !== null)?.underlyingPrice;
      const strikes = [...new Set(contracts.map((c) => c.strike))];
      if (underlying != null) strikes.sort((a, b) => Math.abs(a - underlying) - Math.abs(b - underlying));
      const keep = new Set(strikes.slice(0, count));
      contracts = contracts.filter((c) => keep.has(c.strike));
    }
    return {
      exchange: r.exchange,
      fetchedAt: r.fetchedAt,
      expiry: selected ?? null,
      availableExpiries: available,
      contracts,
    };
  });
  return {
    symbol: loaded.base,
    succeeded: exchanges.filter((e) => e.contracts.length > 0).length,
    exchanges,
    errors: loaded.errors,
  };
}

export async function compareOptions(query: OptionsQuery & { strikes?: number | undefined }) {
  const loaded = await loadOptions(query);
  const coverage = new Map<string, { expiry: string; exchanges: Set<OptionExchange>; contracts: OptionContract[] }>();
  for (const r of loaded.results) {
    for (const c of r.contracts) {
      const key = [c.expiry, c.type, c.strike].join("|");
      let group = coverage.get(key);
      if (!group) {
        group = { expiry: c.expiry, exchanges: new Set(), contracts: [] };
        coverage.set(key, group);
      }
      group.exchanges.add(c.exchange);
      group.contracts.push(c);
    }
  }
  const common = [...coverage.values()].filter((g) => g.exchanges.size >= 2);
  const dates = expiryDates(common.flatMap((g) => g.contracts));
  const selected = selectExpiry(dates, query.expiry);
  const matched = common.filter((g) => g.expiry.slice(0, 10) === selected);
  const prices = matched.flatMap((g) => g.contracts.map((c) => c.underlyingPrice)).filter((p): p is number => p !== null);
  const underlying = prices.length ? prices.reduce((a, b) => a + b, 0) / prices.length : null;
  const strikes = [...new Set(matched.map((g) => g.contracts[0]!.strike))];
  if (underlying !== null) strikes.sort((a, b) => Math.abs(a - underlying) - Math.abs(b - underlying));
  const keep = new Set(strikes.slice(0, query.strikes ?? 5));
  const comparisons = matched
    .filter((g) => keep.has(g.contracts[0]!.strike))
    .map((g) => {
      const ivs = g.contracts.map((c) => c.impliedVolatilityPercent).filter((v): v is number => v !== null);
      const asks = g.contracts.filter((c) => c.askUsd !== null).sort((a, b) => a.askUsd! - b.askUsd!);
      const bids = g.contracts.filter((c) => c.bidUsd !== null).sort((a, b) => b.bidUsd! - a.bidUsd!);
      return {
        expiry: g.expiry,
        type: g.contracts[0]!.type,
        strike: g.contracts[0]!.strike,
        impliedVolatilityRangePoints: ivs.length >= 2 ? rounded(Math.max(...ivs) - Math.min(...ivs)) : null,
        lowestAsk: asks[0] ? { exchange: asks[0].exchange, priceUsd: asks[0].askUsd } : null,
        highestBid: bids[0] ? { exchange: bids[0].exchange, priceUsd: bids[0].bidUsd } : null,
        quotes: g.contracts.map((c) => ({
          exchange: c.exchange,
          symbol: c.symbol,
          bidUsdPerUnit: c.bidUsd,
          askUsdPerUnit: c.askUsd,
          markUsdPerUnit: c.markUsd,
          underlyingUnitsPerContract: c.underlyingUnitsPerContract,
          impliedVolatilityPercent: c.impliedVolatilityPercent,
          delta: c.delta,
        })),
      };
    });
  return {
    symbol: loaded.base,
    succeeded: loaded.results.length,
    expiry: selected ?? null,
    commonExpiries: dates,
    comparisons,
    errors: loaded.errors,
    notes: "Matching requires the same expiry time, option type and strike. USD prices are per underlying unit; USDT and USDC are treated as USD. Prices exclude trading charges.",
  };
}
