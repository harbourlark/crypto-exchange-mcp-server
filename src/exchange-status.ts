import { RestClient as HyperliquidClient, type ExchangeStatus } from "@siebly/hyperliquid-api";
import { MainClient as BinanceClient } from 'binance';
import { RestClientV5 as BybitClient } from 'bybit-api';
import { RestClient as OkxClient } from 'okx-api';
import { RestClientV2 as BitgetClient } from 'bitget-api';
import { SpotClient as KucoinClient } from 'kucoin-api';
import { RestClient as GateClient } from 'gateio-api';
import { CBAdvancedTradeClient as CoinbaseClient } from 'coinbase-api';
import { SpotClient as KrakenClient } from '@siebly/kraken-api';
import { SpotClient as HtxClient } from '@siebly/htx-api';

import { performance } from "node:perf_hooks";
import { ALL_EXCHANGES, type ExchangeId } from "./types.js";
import { formatExchangeError } from "./exchanges.js";

type Exchange = (typeof ALL_EXCHANGES)[number];
type State = "operational" | "degraded" | "unreachable";

export interface ExchangeStatusInput {
  exchanges?: ExchangeId[];
  testnet?: boolean;
  timeoutMs?: number;
  maxLatencyMs?: number;
  maxClockOffsetMs?: number;
}

interface ServiceReport {
  degraded: boolean;
  details: string[];
}

export interface ExchangeStatusResult {
  exchange: ExchangeId;
  state: State;
  checkedAt: string;
  serverTime: string | null;
  latencyMs: number | null;
  clockOffsetMs: number | null;
  serviceStatusChecked: boolean;
  details: string[];
}

function ensure(ok: boolean, error: unknown): void {
  if (!ok) throw new Error(formatExchangeError(error));
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Request timed out after " + ms + " ms")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function bounded(value: number, min: number, max: number, name: string): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(name + " must be an integer from " + min + " to " + max);
  }
  return value;
}

export interface StatusProbe {
  readTime(exchange: ExchangeId, testnet: boolean): Promise<number>;
  readService(exchange: ExchangeId, testnet: boolean): Promise<ServiceReport | null>;
}

function createProbe(testnet: boolean, exchanges: ExchangeId[]): StatusProbe {
  let hyperliquidStatus: ExchangeStatus | undefined;
  const hyperliquid = exchanges.includes("hyperliquid") ? new HyperliquidClient({ testnet }) : undefined as never;
  const binance = exchanges.includes("binance") ? new BinanceClient() : undefined as never;
  const bybit = exchanges.includes("bybit") ? new BybitClient() : undefined as never;
  const okx = exchanges.includes("okx") ? new OkxClient() : undefined as never;
  const bitget = exchanges.includes("bitget") ? new BitgetClient() : undefined as never;
  const kucoin = exchanges.includes("kucoin") ? new KucoinClient() : undefined as never;
  const gate = exchanges.includes("gate") ? new GateClient() : undefined as never;
  const coinbase = exchanges.includes("coinbase") ? new CoinbaseClient() : undefined as never;
  const kraken = exchanges.includes("kraken") ? new KrakenClient() : undefined as never;
  const htx = exchanges.includes("htx") ? new HtxClient() : undefined as never;

async function readTime(exchange: Exchange): Promise<number> {
  let value: number;
  switch (exchange) {
    case 'hyperliquid': {
      const status: ExchangeStatus = await hyperliquid.getExchangeStatus();
      hyperliquidStatus = status;
      value = status.time;
      break;
    }
    case 'binance':
      value = await binance.getServerTime();
      break;
    case 'bybit': {
      const res = await bybit.getServerTime();
      ensure(res.retCode === 0, res.retMsg);
      value = Number(res.result.timeNano) / 1_000_000;
      break;
    }
    case 'okx':
      value = await okx.getServerTime();
      break;
    case 'bitget': {
      const res = await bitget.getServerTime();
      ensure(res.code === '00000', res.msg);
      value = Number(res.data.serverTime);
      break;
    }
    case 'kucoin': {
      const res = await kucoin.getServerTime();
      ensure(res.code === '200000', res.code);
      value = res.data;
      break;
    }
    case 'gate':
      value = (await gate.getServerTime()).server_time;
      break;
    case 'coinbase':
      value = Number((await coinbase.getServerTime()).epochMillis);
      break;
    case 'kraken': {
      const res = await kraken.getServerTime();
      ensure(!res.error?.length, res.error);
      value = res.result.unixtime * 1000;
      break;
    }
    case 'htx': {
      const res = await htx.getTimestamp();
      ensure(res.status === 'ok', res.status);
      value = res.data;
      break;
    }
  }
  if (!Number.isFinite(value) || value <= 0 || value > 8.64e15) {
    throw new Error('Exchange returned an invalid server time');
  }
  return Math.round(value);
}

async function readService(exchange: Exchange): Promise<ServiceReport | null> {
  switch (exchange) {
    case 'hyperliquid': {
      if (!hyperliquidStatus) return null;
      const special = hyperliquidStatus.specialStatuses;
      return service(!special, special || 'No special status reported');
    }
    case 'binance': {
      const res = await binance.getSystemStatus();
      return service(res.status === 0, res.msg || 'Status ' + res.status);
    }
    case 'okx': {
      const [ongoing, preOpen, scheduled] = await Promise.all([
        okx.getSystemStatus({ state: 'ongoing' }),
        okx.getSystemStatus({ state: 'pre_open' }),
        okx.getSystemStatus({ state: 'scheduled' }),
      ]);
      ensure(
        Array.isArray(ongoing) &&
          Array.isArray(preOpen) &&
          Array.isArray(scheduled),
        'OKX returned an invalid system status',
      );
      const describe = (item: unknown) =>
        [field(item, 'serviceType'), field(item, 'state'), field(item, 'title')]
          .filter(Boolean)
          .join(' ') || 'Maintenance reported';
      const details = [...ongoing, ...preOpen, ...scheduled].map(describe);
      return {
        degraded: ongoing.length + preOpen.length > 0,
        details: details.length ? details : ['No maintenance reported'],
      };
    }
    case 'kucoin': {
      const res = await kucoin.getServiceStatus();
      ensure(res.code === '200000', res.code);
      return service(
        res.data.status === 'open',
        res.data.status + (res.data.msg ? ': ' + res.data.msg : ''),
      );
    }
    case 'kraken': {
      const res = await kraken.getSystemStatus();
      ensure(!res.error?.length, res.error);
      const details = [String(res.result.status)];
      for (const event of res.result.upcoming_maintenance ?? []) {
        details.push(
          'Upcoming maintenance: ' +
            (event.title ?? String(event.event_id)) +
            ' at ' +
            event.expected_start_utc,
        );
      }
      for (const event of res.result.emergency ?? []) {
        details.push('Incident: ' + (event.title ?? String(event.event_id)));
      }
      return {
        degraded:
          res.result.status !== 'online' ||
          Boolean(res.result.emergency?.length),
        details,
      };
    }
    case 'htx': {
      const res = await htx.getMarketStatus();
      ensure(res.code === 200, res.message);
      const status = res.data.marketStatus;
      const label =
        status === 1
          ? 'normal'
          : status === 2
            ? 'halted'
            : status === 3
              ? 'cancel-only'
              : 'unknown status ' + status;
      return service(status === 1, label);
    }
    case 'bybit':
    case 'bitget':
    case 'gate':
    case 'coinbase':
      return null;
  }
}

  return {
    readTime: (exchange) => readTime(exchange),
    readService: (exchange) => readService(exchange),
  };
}

function service(normal: boolean, detail: string): ServiceReport {
  return { degraded: !normal, details: [detail] };
}

function field(record: unknown, key: string): string {
  if (typeof record !== 'object' || record === null) return '';
  const value: unknown = Object.entries(record).find(
    ([name]) => name === key,
  )?.[1];
  return typeof value === 'string' || typeof value === 'number'
    ? String(value)
    : '';
}

function boundedDefaults(input: ExchangeStatusInput) {
  return {
    timeoutMs: bounded(input.timeoutMs ?? 8000, 100, 30000, "timeoutMs"),
    maxLatencyMs: bounded(input.maxLatencyMs ?? 2000, 1, 60000, "maxLatencyMs"),
    maxClockOffsetMs: bounded(input.maxClockOffsetMs ?? 2000, 1, 3600000, "maxClockOffsetMs"),
  };
}

export async function getExchangeStatus(
  input: ExchangeStatusInput = {},
  injectedProbe?: StatusProbe,
) {
  const testnet = input.testnet ?? false;
  const exchanges = [...new Set(input.exchanges ?? (testnet ? ["hyperliquid" as const] : ALL_EXCHANGES))];
  if (!exchanges.length || exchanges.some(e => !ALL_EXCHANGES.includes(e))) {
    throw new Error("Select at least one supported exchange");
  }
  if (testnet && (exchanges.length !== 1 || exchanges[0] !== "hyperliquid")) {
    throw new Error("Testnet mode supports only the hyperliquid exchange");
  }
  const { timeoutMs, maxLatencyMs, maxClockOffsetMs } = boundedDefaults(input);
  const probe = injectedProbe ?? createProbe(testnet, exchanges);

  const results = await Promise.all(exchanges.map(async (exchange): Promise<ExchangeStatusResult> => {
    const checkedAt = new Date().toISOString();
    const start = performance.now();
    const wallStart = Date.now();
    let serverTime: number;
    try {
      serverTime = await withTimeout(probe.readTime(exchange, testnet), timeoutMs);
      if (!Number.isFinite(serverTime) || serverTime <= 0 || serverTime > 8.64e15) {
        throw new Error("Exchange returned an invalid server time");
      }
    } catch (error) {
      return {
        exchange,
        state: "unreachable",
        checkedAt,
        serverTime: null,
        latencyMs: null,
        clockOffsetMs: null,
        serviceStatusChecked: false,
        details: ["Server time: " + formatExchangeError(error)],
      };
    }
    const latencyMs = Math.round((performance.now() - start) * 10) / 10;
    const clockOffsetMs = Math.round(serverTime - (wallStart + Date.now()) / 2);
    let degraded = false;
    let serviceStatusChecked = false;
    const details: string[] = [];
    try {
      const serviceReport = await withTimeout(probe.readService(exchange, testnet), timeoutMs);
      if (serviceReport) {
        serviceStatusChecked = true;
        degraded = serviceReport.degraded;
        details.push(...serviceReport.details);
      } else {
        details.push("Public server time checked");
      }
    } catch (error) {
      degraded = true;
      details.push("Service status: " + formatExchangeError(error));
    }
    if (latencyMs > maxLatencyMs) {
      degraded = true;
      details.push("Latency exceeds " + maxLatencyMs + " ms");
    }
    if (Math.abs(clockOffsetMs) > maxClockOffsetMs) {
      degraded = true;
      details.push("Clock offset exceeds " + maxClockOffsetMs + " ms");
    }
    return {
      exchange,
      state: degraded ? "degraded" : "operational",
      checkedAt,
      serverTime: new Date(serverTime).toISOString(),
      latencyMs,
      clockOffsetMs,
      serviceStatusChecked,
      details,
    };
  }));
  return {
    generatedAt: new Date().toISOString(),
    environment: testnet ? "testnet" as const : "mainnet" as const,
    succeeded: results.filter(r => r.state !== "unreachable").length,
    operational: results.filter(r => r.state === "operational").length,
    exchanges: results,
  };
}
