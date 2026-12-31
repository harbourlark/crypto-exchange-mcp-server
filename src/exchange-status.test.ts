import { test } from "node:test";
import assert from "node:assert/strict";
import { getExchangeStatus, type StatusProbe } from "./exchange-status.js";

test("exchange status checks all 10 exchanges and isolates failures", async () => {
  const probe: StatusProbe = {
    async readTime(exchange) {
      if (exchange === "okx") throw new Error("connection failed");
      if (exchange === "kraken") return Date.now() + 10000;
      return Date.now();
    },
    async readService(exchange) {
      if (exchange === "binance") return { degraded: true, details: ["system maintenance"] };
      return null;
    },
  };
  const result = await getExchangeStatus({}, probe);
  assert.equal(result.exchanges.length, 10);
  assert.equal(result.succeeded, 9);
  assert.equal(result.operational, 7);
  assert.equal(result.exchanges.find(e => e.exchange === "okx")?.state, "unreachable");
  assert.equal(result.exchanges.find(e => e.exchange === "binance")?.state, "degraded");
  assert.equal(result.exchanges.find(e => e.exchange === "kraken")?.state, "degraded");
});

test("exchange status supports Hyperliquid Testnet and rejects invalid requests", async () => {
  const probe: StatusProbe = {
    async readTime(exchange, testnet) {
      assert.equal(exchange, "hyperliquid");
      assert.equal(testnet, true);
      return Date.now();
    },
    async readService() {
      return { degraded: false, details: ["No special status reported"] };
    },
  };
  const result = await getExchangeStatus({ testnet: true }, probe);
  assert.equal(result.environment, "testnet");
  assert.equal(result.operational, 1);
  await assert.rejects(getExchangeStatus({ testnet: true, exchanges: ["binance"] }, probe), /Testnet/);
  await assert.rejects(getExchangeStatus({ exchanges: [] }, probe), /supported exchange/);
});

test("exchange status marks timed out requests as unreachable", async () => {
  const probe: StatusProbe = {
    readTime: () => new Promise<number>(() => {}),
    async readService() { return null; },
  };
  const result = await getExchangeStatus({ exchanges: ["hyperliquid"], timeoutMs: 100 }, probe);
  assert.equal(result.exchanges[0]?.state, "unreachable");
  assert.equal(result.succeeded, 0);
});
