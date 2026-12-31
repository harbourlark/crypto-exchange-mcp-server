import { ALL_EXCHANGES, type ExchangeId } from './types.js';
import { formatExchangeError } from './exchanges.js';

type Exchange = ExchangeId;

import {
  RestClient as HyperliquidClient,
  type PerpMeta,
} from "@siebly/hyperliquid-api";

import { MainClient as BinanceClient } from "binance";

import { RestClientV5 as BybitClient } from "bybit-api";

import { RestClient as OkxClient } from "okx-api";

import { RestClientV3 as BitgetClient } from "bitget-api";

import { SpotClient as KucoinClient } from "kucoin-api";

import { RestClient as GateClient } from "gateio-api";

import { CBAdvancedTradeClient as CoinbaseClient } from "coinbase-api";

import { SpotClient as KrakenClient } from "@siebly/kraken-api";

import { SpotClient as HtxClient } from "@siebly/htx-api";

type Numeric = string | number | null | undefined;

interface Market {
  exchange: Exchange;
  type: "spot" | "perpetual";
  symbol: string;
  pair: string;
  base: string;
  quote: string;
  active: boolean;
  status: string;
  priceTick: number | null;
  sizeStep: number | null;
  minSize: number | null;
  minValue: number | null;
}

function positive(value: Numeric): number | null {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function step(decimals: Numeric): number | null {
  if (decimals === undefined || decimals === null || decimals === "")
    return null;
  const n = Number(decimals);
  return Number.isInteger(n) && n >= 0 && n <= 20 ? 10 ** -n : null;
}

function check(ok: boolean, message: unknown): asserts ok {
  if (!ok)
    throw new Error(
      typeof message === "string" ? message : JSON.stringify(message),
    );
}

type MarketInput = Omit<
  Market,
  "exchange" | "pair" | "priceTick" | "sizeStep" | "minSize" | "minValue"
> & {
  priceTick: Numeric;
  sizeStep: Numeric;
  minSize: Numeric;
  minValue: Numeric;
};

function market(exchange: Exchange, input: MarketInput): Market {
  const base = input.base.toUpperCase();
  const quote = input.quote.toUpperCase();
  return {
    exchange,
    type: input.type,
    symbol: input.symbol,
    pair: base + "/" + quote,
    base,
    quote,
    active: input.active,
    status: input.status,
    priceTick: positive(input.priceTick),
    sizeStep: positive(input.sizeStep),
    minSize: positive(input.minSize),
    minValue: positive(input.minValue),
  };
}

const krakenAssets: Readonly<Record<string, string>> = {
  XXBT: "BTC",
  XBT: "BTC",
  XETH: "ETH",
  XXDG: "DOGE",
  XDG: "DOGE",
  XLTC: "LTC",
  XXRP: "XRP",
  XXLM: "XLM",
  XZEC: "ZEC",
  XETC: "ETC",
  XXMR: "XMR",
  XMLN: "MLN",
  ZUSD: "USD",
  ZEUR: "EUR",
  ZGBP: "GBP",
  ZJPY: "JPY",
  ZCAD: "CAD",
  ZAUD: "AUD",
};

function krakenAsset(value: string): string {
  return krakenAssets[value] ?? value;
}

async function fetchMarkets(
  exchange: Exchange,
  hip3: boolean,
): Promise<Market[]> {
  const rows: Market[] = [];
  const add = (
    input: Omit<MarketInput, "type"> & { type?: Market["type"] },
  ) => {
    rows.push(market(exchange, { ...input, type: input.type ?? "spot" }));
  };

  switch (exchange) {
    case "hyperliquid": {
      const client = new HyperliquidClient();
      const [spot, perps] = await Promise.all([
        client.getSpotMetadata(),
        hip3
          ? client.getAllPerpMetadata()
          : client.getPerpMetadata().then((m) => [m]),
      ]);
      const tokens = new Map(spot.tokens.map((token) => [token.index, token]));
      for (const pair of spot.universe) {
        const base = tokens.get(pair.tokens[0]);
        const quote = tokens.get(pair.tokens[1]);
        if (!base || !quote)
          throw new Error("Unknown Hyperliquid Spot token in " + pair.name);
        add({
          symbol: pair.name,
          base: base.name,
          quote: quote.name,
          active: true,
          status: "listed",
          priceTick: null,
          sizeStep: step(base.szDecimals),
          minSize: null,
          minValue: 10,
        });
      }
      perps.forEach((meta: PerpMeta) => {
        const collateral = tokens.get(meta.collateralToken);
        if (!collateral)
          throw new Error(
            "Unknown Hyperliquid collateral token " + meta.collateralToken,
          );
        for (const asset of meta.universe) {
          add({
            type: "perpetual",
            symbol: asset.name,
            base: asset.name,
            quote: collateral.name,
            active: !asset.isDelisted,
            status: asset.isDelisted ? "delisted" : "listed",
            priceTick: null,
            sizeStep: step(asset.szDecimals),
            minSize: null,
            minValue: 10,
          });
        }
      });
      break;
    }
    case "binance": {
      const info = await new BinanceClient().getExchangeInfo();
      for (const s of info.symbols) {
        let priceTick: Numeric = null;
        let sizeStep: Numeric = null;
        let minSize: Numeric = null;
        let minValue: Numeric = null;
        for (const filter of s.filters) {
          if (filter.filterType === "PRICE_FILTER" && "tickSize" in filter)
            priceTick = filter.tickSize;
          if (
            filter.filterType === "LOT_SIZE" &&
            "stepSize" in filter &&
            "minQty" in filter
          ) {
            sizeStep = filter.stepSize;
            minSize = filter.minQty;
          }
          if (
            (filter.filterType === "NOTIONAL" ||
              filter.filterType === "MIN_NOTIONAL") &&
            "minNotional" in filter
          ) {
            minValue = filter.minNotional;
          }
        }
        add({
          symbol: s.symbol,
          base: s.baseAsset,
          quote: s.quoteAsset,
          active: s.status === "TRADING" && s.isSpotTradingAllowed,
          status: s.status,
          priceTick,
          sizeStep,
          minSize,
          minValue,
        });
      }
      break;
    }
    case "bybit": {
      const response = await new BybitClient().getInstrumentsInfo({
        category: "spot",
      });
      check(response.retCode === 0, response.retMsg);
      for (const s of response.result.list) {
        if (!("basePrecision" in s.lotSizeFilter)) {
          throw new Error("Unexpected Bybit instrument: " + s.symbol);
        }
        add({
          symbol: s.symbol,
          base: s.baseCoin,
          quote: s.quoteCoin,
          active: s.status === "Trading",
          status: s.status,
          priceTick: s.priceFilter.tickSize,
          sizeStep: s.lotSizeFilter.basePrecision,
          minSize: s.lotSizeFilter.minOrderQty,
          minValue:
            "minOrderAmt" in s.lotSizeFilter
              ? s.lotSizeFilter.minOrderAmt
              : null,
        });
      }
      break;
    }
    case "okx": {
      const instruments = await new OkxClient().getInstruments({
        instType: "SPOT",
      });
      for (const s of instruments) {
        add({
          symbol: s.instId,
          base: s.baseCcy,
          quote: s.quoteCcy,
          active: s.state === "live",
          status: s.state,
          priceTick: s.tickSz,
          sizeStep: s.lotSz,
          minSize: s.minSz,
          minValue: null,
        });
      }
      break;
    }
    case "bitget": {
      const response = await new BitgetClient().getInstruments({
        category: "SPOT",
      });
      check(response.code === "00000", response.msg);
      for (const s of response.data) {
        add({
          symbol: s.symbol,
          base: s.baseCoin,
          quote: s.quoteCoin,
          active: s.status === "online",
          status: s.status,
          priceTick: step(s.pricePrecision),
          sizeStep: step(s.quantityPrecision),
          minSize: s.minOrderQty,
          minValue: s.minOrderAmount,
        });
      }
      break;
    }
    case "kucoin": {
      const response = await new KucoinClient().getSymbols();
      check(response.code === "200000", response.code);
      for (const s of response.data) {
        add({
          symbol: s.symbol,
          base: s.baseCurrency,
          quote: s.quoteCurrency,
          active: s.enableTrading,
          status: s.enableTrading ? "enabled" : "disabled",
          priceTick: s.priceIncrement,
          sizeStep: s.baseIncrement,
          minSize: s.baseMinSize,
          minValue: s.quoteMinSize,
        });
      }
      break;
    }
    case "gate": {
      const pairs = await new GateClient().getSpotCurrencyPairs();
      for (const s of pairs) {
        if (!s.id || !s.base || !s.quote)
          throw new Error("Gate.io returned an incomplete currency pair");
        add({
          symbol: s.id,
          base: s.base,
          quote: s.quote,
          active: s.trade_status === "tradable",
          status: s.trade_status ?? "unknown",
          priceTick: step(s.precision),
          sizeStep: step(s.amount_precision),
          minSize: s.min_base_amount,
          minValue: s.min_quote_amount,
        });
      }
      break;
    }
    case "coinbase": {
      const response = await new CoinbaseClient().getPublicProducts({
        product_type: "SPOT",
        get_all_products: true,
      });
      if (
        response.num_products !== undefined &&
        response.num_products > response.products.length
      ) {
        throw new Error(
          "Coinbase returned an incomplete list of Spot products",
        );
      }
      for (const s of response.products) {
        let status: string = s.status;
        if (s.trading_disabled || s.is_disabled)
          status = s.status === "online" ? "disabled" : s.status;
        else if (s.cancel_only) status = "cancel_only";
        else if (s.auction_mode) status = "auction";
        else if (s.view_only) status = "view_only";
        add({
          symbol: s.product_id,
          base: s.base_currency_id,
          quote: s.quote_currency_id,
          active: status === "online",
          status,
          priceTick: positive(s.price_increment) ?? s.quote_increment,
          sizeStep: s.base_increment,
          minSize: s.base_min_size,
          minValue: s.quote_min_size,
        });
      }
      break;
    }
    case "kraken": {
      const response = await new KrakenClient().getAssetPairs();
      check(response.error.length === 0, response.error.join(", "));
      for (const [key, s] of Object.entries(response.result)) {
        add({
          symbol: s.altname || key,
          base: krakenAsset(s.base),
          quote: krakenAsset(s.quote),
          active: s.status === "online",
          status: s.status ?? "unknown",
          priceTick: positive(s.tick_size) ?? step(s.pair_decimals),
          sizeStep: step(s.lot_decimals),
          minSize: s.ordermin,
          minValue: s.costmin,
        });
      }
      break;
    }
    case "htx": {
      const response = await new HtxClient().getTradingSymbols();
      check(response.status === "ok", "HTX returned status " + response.status);
      for (const s of response.data) {
        add({
          symbol: s.sc,
          base: s.bc,
          quote: s.qc,
          active: s.state === "online",
          status: s.state,
          priceTick: step(s.tpp),
          sizeStep: step(s.tap),
          minSize: null,
          minValue: null,
        });
      }
      break;
    }
  }
  if (!rows.length) throw new Error("The exchange returned no markets");
  const unique = new Map<string, Market>();
for (const row of rows) if (!unique.has(keyOf(row))) unique.set(keyOf(row), row);
return [...unique.values()];

}

function keyOf(m: Market): string {
  return m.exchange + ":" + m.type + ":" + m.symbol;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error("Request timed out after " + ms / 1000 + " s")),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export type TradingPair = Market;
export type TradingPairLoader = (exchange: ExchangeId, includeHip3: boolean) => Promise<TradingPair[]>;

export interface TradingPairQuery {
  base?: string;
  quote?: string;
  search?: string;
  marketType?: 'spot' | 'perpetual' | 'all';
  exchanges?: readonly ExchangeId[];
  includeInactive?: boolean;
  includeHip3?: boolean;
  commonOnly?: boolean;
  limit?: number;
  offset?: number;
}

const CACHE_MS = 60_000;
const cache = new Map<string, { at: number; value: Promise<TradingPair[]> }>();

function cachedLoad(exchange: ExchangeId, hip3: boolean): Promise<TradingPair[]> {
  const key = exchange + ':' + (exchange === 'hyperliquid' && hip3 ? 'hip3' : 'default');
  const existing = cache.get(key);
  if (existing && Date.now() - existing.at < CACHE_MS) return existing.value;
  const value = withTimeout(fetchMarkets(exchange, hip3), 15000);
  const entry = { at: Date.now(), value };
  cache.set(key, entry);
  value.catch(() => { if (cache.get(key) === entry) cache.delete(key); });
  return value;
}

function token(value: string | undefined, name: string): string | undefined {
  if (value === undefined) return undefined;
  const v = value.trim().toUpperCase();
  if (!v || v.length > 50) throw new Error(name + ' must contain between 1 and 50 characters.');
  if (v === 'XBT' || v === 'XXBT') return 'BTC';
  if (v === 'XDG' || v === 'XXDG') return 'DOGE';
  return v;
}

export async function findTradingPairs(query: TradingPairQuery = {}, loader?: TradingPairLoader) {
  const base = token(query.base, 'base');
  const quote = token(query.quote, 'quote');
  const search = token(query.search, 'search');
  const type = query.marketType ?? 'all';
  const limit = query.limit ?? 50;
  const offset = query.offset ?? 0;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error('limit must be an integer from 1 to 200.');
  if (!Number.isInteger(offset) || offset < 0 || offset > 100000) throw new Error('offset must be an integer from 0 to 100000.');
  if (query.exchanges && !query.exchanges.length) throw new Error('exchanges must not be empty.');
  const exchanges = [...new Set(query.exchanges ?? ALL_EXCHANGES)];
  for (const e of exchanges) if (!ALL_EXCHANGES.includes(e)) throw new Error('Unknown exchange: ' + e);
  const load = loader ?? cachedLoad;
  const hip3 = query.includeHip3 ?? false;
  const settled = await Promise.allSettled(exchanges.map(async e => {
    if (type === 'perpetual' && e !== 'hyperliquid') return [] as TradingPair[];
    return load(e, hip3);
  }));
  const errors: { exchange: ExchangeId; error: string }[] = [];
  const succeeded: ExchangeId[] = [];
  const unsupported: ExchangeId[] = [];
  let rows: TradingPair[] = [];
  const counts: Partial<Record<ExchangeId, number>> = {};
  settled.forEach((r, i) => {
    const e = exchanges[i]!;
    if (type === 'perpetual' && e !== 'hyperliquid') {
      unsupported.push(e);
    } else if (r.status === 'rejected') {
      errors.push({ exchange: e, error: formatExchangeError(r.reason) });
    } else {
      succeeded.push(e);
      rows.push(...r.value.filter(m =>
        (query.includeInactive || m.active) &&
        (type === 'all' || m.type === type) &&
        (!base || m.base === base) &&
        (!quote || m.quote === quote) &&
        (!search || [m.symbol, m.pair, m.base, m.quote].some(s => s.toUpperCase().includes(search)))
      ));
    }
  });
  if (query.commonOnly) {
    const venues = new Map<string, Set<ExchangeId>>();
    for (const m of rows) {
      const k = m.type + ':' + m.pair;
      let set = venues.get(k);
      if (!set) { set = new Set(); venues.set(k, set); }
      set.add(m.exchange);
    }
    rows = rows.filter(m => {
      const set = venues.get(m.type + ':' + m.pair);
      return succeeded.length > 0 && succeeded.every(e => set?.has(e));
    });
  }
  for (const m of rows) counts[m.exchange] = (counts[m.exchange] ?? 0) + 1;
  rows.sort((a, b) =>
    a.pair.localeCompare(b.pair) ||
    a.type.localeCompare(b.type) ||
    exchanges.indexOf(a.exchange) - exchanges.indexOf(b.exchange) ||
    a.symbol.localeCompare(b.symbol)
  );
  const page = rows.slice(offset, offset + limit);
  return {
    requestedExchanges: exchanges,
    succeeded: succeeded.length,
    failed: errors.length,
    unsupported,
    total: rows.length,
    offset,
    nextOffset: offset + page.length < rows.length ? offset + page.length : null,
    counts,
    pairs: page,
    errors,
  };
}
