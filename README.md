# crypto-exchange-mcp-server

[![npm version](https://img.shields.io/npm/v/crypto-exchange-mcp-server.svg)](https://www.npmjs.com/package/crypto-exchange-mcp-server)
[![CI](https://github.com/harbourlark/crypto-exchange-mcp-server/actions/workflows/ci.yml/badge.svg)](https://github.com/harbourlark/crypto-exchange-mcp-server/actions/workflows/ci.yml)
[![Licence: MIT](https://img.shields.io/badge/Licence-MIT-blue.svg)](https://github.com/harbourlark/crypto-exchange-mcp-server/blob/main/package.json)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org/)
[![crypto-exchange-mcp-server MCP server](https://glama.ai/mcp/servers/harbourlark/crypto-exchange-mcp-server/badges/score.svg)](https://glama.ai/mcp/servers/harbourlark/crypto-exchange-mcp-server)
[![Official MCP Registry](https://img.shields.io/badge/MCP%20Registry-io.github.harbourlark%2Fcrypto--exchange--mcp--server-1f6feb)](https://registry.modelcontextprotocol.io/v0/servers?search=harbourlark)

A lightweight, strictly read-only Model Context Protocol (MCP) server in TypeScript for live crypto market data across **10 major exchanges**: **Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken, and HTX**.

Query cross-exchange quotes, spread dispersion, L2 order books and depth, recent trades, OHLCV candles, technical indicators, perpetual funding rates normalised across venues, open interest, and Hyperliquid perpetual snapshots from Claude Desktop, Claude Code, OpenAI Codex CLI, Gemini CLI, OpenCode, Cursor, VS Code, Windsurf, or any MCP-compatible client.

Built in TypeScript on top of all 10 active [Siebly](https://siebly.io) exchange SDKs ([docs.siebly.com](https://docs.siebly.com/), [siebly.com](https://siebly.com)) and `@modelcontextprotocol/sdk`.

Looking for a dedicated Hyperliquid server with candles, funding history, predicted fundings, recent trades, HIP-3 `dex` support, and public `0x` account state? See the companion server [`hyperliquid-api-mcp`](https://github.com/harbourlark/hyperliquid-api-mcp) ([Hyperliquid docs](https://docs.siebly.com/hyperliquid/)).

## Why use this server

- **Zero API keys required**: connects to public market-data endpoints with no credentials or wallet private keys.
- **Read-only by default**: no order placement. The optional dry-run order preview is off unless you set `MCP_ENABLE_TESTNET_PREVIEW=true`, and it only evaluates a deterministic risk gate.
- **10 exchanges in parallel**: compares live quotes and L2 order book depth across Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken, and HTX in a single tool call.
- **Zero hardcoded API URLs**: every exchange request goes through the leading community maintained open-source Siebly SDK for that exchange, so base URLs, symbol formats, and response types stay maintained upstream.
- **Single-command install**: runs directly via `npx -y crypto-exchange-mcp-server` on Node.js 20+ with no clone or build step.

## Quick start (npx)

Requires Node.js 20+.

```bash
npx -y crypto-exchange-mcp-server
```

### Claude Desktop

Add to `claude_desktop_config.json` (also saved in [`examples/claude_desktop_config.json`](./examples/claude_desktop_config.json)):

```json
{
  "mcpServers": {
    "crypto-exchanges": {
      "command": "npx",
      "args": ["-y", "crypto-exchange-mcp-server"]
    }
  }
}
```

### Claude Code

```bash
claude mcp add crypto-exchanges -- npx -y crypto-exchange-mcp-server
```

### OpenAI Codex CLI

```bash
codex mcp add crypto-exchanges -- npx -y crypto-exchange-mcp-server
```

### Gemini CLI

Install directly as a Gemini CLI extension:

```bash
gemini extensions install https://github.com/harbourlark/crypto-exchange-mcp-server
```

Or add manually to `~/.gemini/settings.json`:

```json
{
  "mcpServers": {
    "crypto-exchanges": {
      "command": "npx",
      "args": ["-y", "crypto-exchange-mcp-server"]
    }
  }
}
```

### OpenCode

Add to `opencode.json`:

```json
{
  "mcp": {
    "crypto-exchanges": {
      "type": "local",
      "command": ["npx", "-y", "crypto-exchange-mcp-server"]
    }
  }
}
```

### Cursor

Add to `.cursor/mcp.json` (also saved in [`examples/cursor-mcp.json`](./examples/cursor-mcp.json)):

```json
{
  "mcpServers": {
    "crypto-exchanges": {
      "command": "npx",
      "args": ["-y", "crypto-exchange-mcp-server"]
    }
  }
}
```

### VS Code (GitHub Copilot MCP)

Add to `.vscode/mcp.json` (also saved in [`examples/vscode-mcp.json`](./examples/vscode-mcp.json)):

```json
{
  "servers": {
    "crypto-exchanges": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "crypto-exchange-mcp-server"]
    }
  }
}
```

### Windsurf

Add the same `mcpServers` block as Claude Desktop to your Windsurf config at `~/.codeium/windsurf/mcp_config.json`.

### Zed

Add the server under `context_servers` in your Zed `settings.json` (or via **Settings > AI > MCP Servers > Add Local Server**):

```json
{
  "context_servers": {
    "crypto-exchanges": {
      "command": "npx",
      "args": ["-y", "crypto-exchange-mcp-server"],
      "env": {}
    }
  }
}
```

### Inspect interactively with MCP Inspector

```bash
npx -y @modelcontextprotocol/inspector npx -y crypto-exchange-mcp-server
```

### Global install

```bash
npm install -g crypto-exchange-mcp-server
```

## Tool reference

All tool inputs are validated with Zod and return structured JSON text payloads.

Symbols are base assets such as `BTC`, `ETH` or `SOL`. Pair forms such as `BTCUSDT`, `ETH-USD` or `SOL/USDT` are accepted and reduced to the base asset. Hyperliquid spot pairs such as `PURR/USDC` or `HYPE/USDC` and HIP-3 names such as `xyz:TSLA` keep their Hyperliquid meaning (see below). The `exchanges` filter uses these ids: `hyperliquid`, `binance`, `bybit`, `okx`, `bitget`, `kucoin`, `gate` (Gate.io), `coinbase`, `kraken` and `htx`.

### Hyperliquid symbols: mixed-case perpetuals, spot pairs and HIP-3 markets

Hyperliquid coin names are case-sensitive, and Hyperliquid also lists spot pairs and HIP-3 builder DEX perpetuals. Every tool resolves Hyperliquid symbols with the Siebly SDK `resolveAsset()` helper (`@siebly/hyperliquid-api`), so the symbol is matched to the canonical coin before any request:

| Symbol as typed | Hyperliquid market | Notes |
| --- | --- | --- |
| `BTC`, `BTCUSDT`, `BTC-PERP` | `BTC` perpetual | Pair and `-PERP` forms still resolve to the perpetual |
| `kPEPE`, `KPEPE` | `kPEPE` perpetual | Mixed-case coins keep their canonical case in responses |
| `PURR/USDC` | `PURR/USDC` spot | Previously read the PURR perpetual book |
| `HYPE/USDC`, `@107` | `@107` spot (HYPE/USDC) | Spot index names |
| `xyz:TSLA`, `XYZ:NVDA` | `xyz:TSLA`, `xyz:NVDA` (HIP-3) | Builder DEX perpetuals, with funding and open interest |
| `#10` | rejected | Outcome markets are not covered |

On Hyperliquid, `get_orderbook`, `get_cross_exchange_quotes` and `compare_orderbook_depth` read the resolved perpetual, spot or HIP-3 book, and `get_klines` returns spot candles for spot pairs and perpetual candles otherwise. `get_hyperliquid_perps`, `get_funding_rates` and `get_open_interest` cover the default perpetual DEX and every HIP-3 builder DEX (391 active markets, 214 of them HIP-3, on 28 Dec 2026), and leave out delisted markets. `get_hyperliquid_perps` reports requested spot pairs in `spotCoins` and unresolved coins in `unknownCoins`.

For the other nine exchanges, a spot pair such as `HYPE/USDC` is reduced to its base asset as before. HIP-3 names (`xyz:TSLA`) and spot index names (`@107`) only exist on Hyperliquid, so those nine return `xyz:TSLA is a Hyperliquid market name (HIP-3 builder DEX or spot index). Query it with exchanges: ["hyperliquid"].` instead of an invalid-symbol error. Unknown Hyperliquid symbols return a message that lists the accepted forms, without the SDK `refreshAssetMetadata()` hint.

The dry-run `preview_testnet_order` prices the resolved Hyperliquid market, checks the allowlist against that market name, and adds a `book_not_crossed` rule that rejects a book whose best bid is not below its best ask.

Runnable example: [`examples/hyperliquid-symbols.ts`](./examples/hyperliquid-symbols.ts) (`npm run example:hyperliquid-symbols`, type-checked with `npm run typecheck:examples`). Output captured from public mainnet data on 28 Dec 2026 at 00:19 UK:

```text
Order books on Hyperliquid (symbol as typed -> market)
  KPEPE      -> kPEPE-PERP  bid 0.00375  ask 0.003751
  PURR/USDC  -> PURR/USDC (spot)  bid 0.076093  ask 0.076211
  HYPE/USDC  -> HYPE/USDC (spot @107)  bid 69.52  ask 69.523
  xyz:TSLA   -> xyz:TSLA (HIP-3)  bid 392.91  ask 392.92
  XYZ:NVDA   -> xyz:NVDA (HIP-3)  bid 142.06  ask 142.07

Same symbols across all 10 exchanges
  HYPE/USDC: 10 of 10 exchanges quoted
  xyz:TSLA: 1 of 10 exchanges quoted
    binance: xyz:TSLA is a Hyperliquid market name (HIP-3 builder DEX or spot index). Query it with exchanges: ["hyperliquid"].
    bybit: xyz:TSLA is a Hyperliquid market name (HIP-3 builder DEX or spot index). Query it with exchanges: ["hyperliquid"].
    ... 7 more with the same reason

Candles (1h, last close)
  KPEPE      -> kPEPE (perp) close 0.003751
  HYPE/USDC  -> @107 (spot) close 69.524
  xyz:TSLA   -> xyz:TSLA (perp) close 392.9

get_hyperliquid_perps top 100 by 24h volume: 100 markets, 52 of them HIP-3
  HIP-3 in the top 100: xyz:XYZ100, xyz:SP500, xyz:NVDA, xyz:ANT, xyz:SKHX, xyz:CL
  coins [KPEPE, XYZ:NVDA, PURR/USDC, NOPE] -> xyz:NVDA mid 142.085, kPEPE mid 0.003751; spotCoins ["PURR/USDC"]; unknownCoins ["NOPE"]

Funding for KPEPE and xyz:TSLA:
  hyperliquid kPEPE     -20.439% APR
  hyperliquid xyz:TSLA  5.475% APR

Unknown symbol NOTACOIN on each exchange:
  hyperliquid Unknown Hyperliquid asset "NOTACOIN". Use a perpetual such as BTC or kPEPE, a spot pair such as PURR/USDC, HYPE/USDC or @107, or a HIP-3 market such as xyz:TSLA.
  binance     Invalid symbol. (code -1121)
  bybit       No order book returned for NOTACOINUSDT on Bybit: Not supported symbols (code 10001)
  okx         Instrument ID does not exist. (code 51001)
  bitget      Bad Request: Parameter NOTACOINUSDT does not exist (code 40034)
  kucoin      No order book returned for NOTACOIN-USDT on KuCoin
  gate        Bad Request: Invalid currency NOTACOIN (code 400)
  coinbase    Not Found: valid product_id is required (code 404)
  kraken      EQuery:Unknown asset pair (code 200)
  htx         invalid symbol (code invalid-parameter)

Dry-run order previews (MCP_ENABLE_TESTNET_PREVIEW=true, nothing is submitted)
  KPEPE      -> kPEPE-PERP priced at 0.003752: PASS
  PURR/USDC  -> PURR/USDC (spot) priced at 0.076211: PASS
  xyz:NVDA   -> xyz:NVDA (HIP-3) priced at 142.03: PASS
```

Market sources: order book tools (`get_cross_exchange_quotes`, `compare_orderbook_depth`, `get_orderbook`) read the Hyperliquid perpetual book (or the resolved spot or HIP-3 book, see above) and the spot books of the other nine exchanges. Those nine use USDT pairs, except Coinbase and Kraken, which use USD pairs. `get_klines` defaults to spot except on Hyperliquid, which serves perpetual candles.

### 1. `list_exchanges`

Lists all 10 supported exchanges, their market symbol format, the Siebly SDK used, and capabilities.

- **Parameters**: none
- **Output**: `count` and `exchanges[]`, each with `id` (the value to pass in `exchanges` or `exchange`), `name`, `marketFormat` (how the venue writes a BTC market), `sdk` (npm package name) and `capabilities`.

### 2. `get_cross_exchange_quotes`

Fetches live best bid, best ask, mid price, spread (bps), and cross-exchange mid dispersion in parallel across all 10 exchanges (or a chosen subset). Individual venue errors are reported in `errors` without failing the whole call.

| Parameter | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `symbol` | `string` | Yes | | Base asset symbol, e.g. `BTC`, `ETH`, `SOL` |
| `exchanges` | `ExchangeId[]` | No | All 10 | Subset of: `hyperliquid`, `binance`, `bybit`, `okx`, `bitget`, `kucoin`, `gate`, `coinbase`, `kraken`, `htx` (Gate.io is `gate`) |

**Output**: `symbol` (normalised base asset), `requestedExchanges`, `succeeded`, `crossExchangeSpreadBps` (highest mid minus lowest mid, in bps of the lowest mid, or `null` if nothing succeeded), `quotes[]` sorted by `midPrice` ascending, and `errors[]` of `{ exchange, error }`. Each quote has `exchange`, `market`, `bestBid`, `bestAsk`, `midPrice`, `spreadBps` and `latencyMs`.

Example call: `{ "symbol": "BTC", "exchanges": ["hyperliquid", "binance", "okx", "coinbase", "kraken"] }`

```json
{
  "symbol": "BTC",
  "requestedExchanges": 5,
  "succeeded": 5,
  "crossExchangeSpreadBps": 6.76,
  "quotes": [
    {
      "exchange": "kraken",
      "market": "XXBTZUSD",
      "bestBid": 49694.3,
      "bestAsk": 49694.4,
      "midPrice": 49694.35,
      "spreadBps": 0.02,
      "latencyMs": 57
    },
    {
      "exchange": "coinbase",
      "market": "BTC-USD",
      "bestBid": 49695.7,
      "bestAsk": 49695.71,
      "midPrice": 49695.705,
      "spreadBps": 0,
      "latencyMs": 115
    },
    {
      "exchange": "hyperliquid",
      "market": "BTC-PERP",
      "bestBid": 49699,
      "bestAsk": 49700,
      "midPrice": 49699.5,
      "spreadBps": 0.2,
      "latencyMs": 1399
    },
    {
      "exchange": "binance",
      "market": "BTCUSDT",
      "bestBid": 49725.76,
      "bestAsk": 49725.77,
      "midPrice": 49725.765,
      "spreadBps": 0,
      "latencyMs": 423
    },
    {
      "exchange": "okx",
      "market": "BTC-USDT",
      "bestBid": 49727.9,
      "bestAsk": 49728,
      "midPrice": 49727.95,
      "spreadBps": 0.02,
      "latencyMs": 244
    }
  ],
  "errors": []
}
```

### 3. `compare_orderbook_depth`

Fetches L2 order books in parallel, aggregates bid and ask USD liquidity within `bandBps` of mid price, and estimates buy/sell execution slippage in basis points for a target `notionalUsd` order size. Results are sorted by deepest combined liquidity.

| Parameter | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `symbol` | `string` | Yes | | Base asset symbol, e.g. `BTC`, `ETH`, `SOL` |
| `notionalUsd` | `number` | No | `25000` | Target USD order size for slippage estimation (`> 0`, max `10000000`) |
| `bandBps` | `number` | No | `10` | Basis-point distance from mid price for depth aggregation (`> 0`, max `500`) |
| `exchanges` | `ExchangeId[]` | No | All 10 | Optional subset of exchanges |

**Output**: `symbol`, `bandBps`, `notionalUsd`, `succeeded`, `summaries[]` sorted by combined bid and ask depth within the band (deepest first), and `errors[]`. Each summary has `exchange`, `market`, `bestBid`, `bestAsk`, `midPrice`, `spreadBps`, `bidDepthWithinBpsUsd`, `askDepthWithinBpsUsd`, `buySlippageBps` and `sellSlippageBps` (estimated average fill price against mid for `notionalUsd`, or `null` if the loaded book cannot fill it), `levelsLoaded` and `latencyMs`.

Example call: `{ "symbol": "ETH", "notionalUsd": 50000, "bandBps": 10, "exchanges": ["hyperliquid", "binance", "coinbase"] }`

```json
{
  "symbol": "ETH",
  "bandBps": 10,
  "notionalUsd": 50000,
  "succeeded": 3,
  "summaries": [
    {
      "exchange": "hyperliquid",
      "market": "ETH-PERP",
      "bestBid": 1590.8,
      "bestAsk": 1590.9,
      "midPrice": 1590.85,
      "spreadBps": 0.63,
      "bidDepthWithinBpsUsd": 6701732,
      "askDepthWithinBpsUsd": 8880793,
      "buySlippageBps": 0.31,
      "sellSlippageBps": 0.31,
      "levelsLoaded": {
        "bids": 20,
        "asks": 20
      },
      "latencyMs": 1430
    },
    {
      "exchange": "binance",
      "market": "ETHUSDT",
      "bestBid": 1591.61,
      "bestAsk": 1591.62,
      "midPrice": 1591.615,
      "spreadBps": 0.06,
      "bidDepthWithinBpsUsd": 1134380,
      "askDepthWithinBpsUsd": 837903,
      "buySlippageBps": 0.55,
      "sellSlippageBps": 0.23,
      "levelsLoaded": {
        "bids": 100,
        "asks": 100
      },
      "latencyMs": 224
    },
    {
      "exchange": "coinbase",
      "market": "ETH-USD",
      "bestBid": 1590.31,
      "bestAsk": 1590.32,
      "midPrice": 1590.315,
      "spreadBps": 0.06,
      "bidDepthWithinBpsUsd": 625401,
      "askDepthWithinBpsUsd": 683382,
      "buySlippageBps": 1.99,
      "sellSlippageBps": 0.77,
      "levelsLoaded": {
        "bids": 100,
        "asks": 100
      },
      "latencyMs": 59
    }
  ],
  "errors": []
}
```

### 4. `get_hyperliquid_perps`

Fetches live Hyperliquid perpetual market snapshots including mid price, mark price, oracle price, 1-hour and annualised funding rates, open interest, and 24-hour notional volume.

| Parameter | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `coins` | `string[]` | No | Top by 24h volume | Specific coin list, e.g. `["BTC", "ETH", "SOL", "HYPE"]` |
| `limit` | `number` | No | `15` | Maximum markets to return when `coins` is omitted (`1` to `100`, sorted by 24h volume) |

**Output**: `exchange`, `count` and `markets[]` sorted by `dayNotionalVolumeUsd` descending. Each market has `coin`, `midPrice` (or `null`), `markPrice`, `oraclePrice`, `fundingRate1h`, `fundingRateAnnualisedPct`, `openInterest` (base asset units) and `dayNotionalVolumeUsd`. Coins that are not listed are simply left out, so an unknown coin gives `count: 0`.

Example call: `{ "coins": ["BTC", "HYPE"] }`

```json
{
  "exchange": "hyperliquid",
  "count": 2,
  "markets": [
    {
      "coin": "BTC",
      "midPrice": 49699.5,
      "markPrice": 49700,
      "oraclePrice": 49724.7,
      "fundingRate1h": 0.0000085902,
      "fundingRateAnnualisedPct": 7.53,
      "openInterest": 50449.55648,
      "dayNotionalVolumeUsd": 1403081414
    },
    {
      "coin": "HYPE",
      "midPrice": 68.8875,
      "markPrice": 68.887,
      "oraclePrice": 68.8675,
      "fundingRate1h": 0.0000125,
      "fundingRateAnnualisedPct": 10.95,
      "openInterest": 19041321.92,
      "dayNotionalVolumeUsd": 82380696
    }
  ]
}
```

### 5. `get_orderbook`

Returns live L2 order book bids and asks for a base asset on one or more exchanges, keyless.

| Parameter | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `symbol` | `string` | Yes | | Base asset symbol, e.g. `BTC`, `ETH`, `SOL` |
| `depth` | `number` | No | `10` | Levels per side (`1` to `100`) |
| `exchanges` | `ExchangeId[]` | No | All 10 | Optional subset of exchanges |

**Output**: `symbol`, `depth`, `succeeded`, `books[]` and `errors[]`. Each book has `exchange`, `market`, `bestBid`, `bestAsk`, `bids[]` and `asks[]` of `{ price, size }` (size in base asset units, best level first) and `latencyMs`. HTX returns at most 20 levels per side.

Example call: `{ "symbol": "SOL", "depth": 2, "exchanges": ["binance", "hyperliquid"] }`

```json
{
  "symbol": "SOL",
  "depth": 2,
  "succeeded": 2,
  "books": [
    {
      "exchange": "binance",
      "market": "SOLUSDT",
      "bestBid": 60.33,
      "bestAsk": 60.34,
      "bids": [
        {
          "price": 60.33,
          "size": 929.275
        },
        {
          "price": 60.32,
          "size": 1897.02
        }
      ],
      "asks": [
        {
          "price": 60.34,
          "size": 1546.526
        },
        {
          "price": 60.35,
          "size": 991.953
        }
      ],
      "latencyMs": 226
    },
    {
      "exchange": "hyperliquid",
      "market": "SOL-PERP",
      "bestBid": 60.305,
      "bestAsk": 60.306,
      "bids": [
        {
          "price": 60.305,
          "size": 714.41
        },
        {
          "price": 60.303,
          "size": 16.98
        }
      ],
      "asks": [
        {
          "price": 60.306,
          "size": 200.28
        },
        {
          "price": 60.307,
          "size": 67.85
        }
      ],
      "latencyMs": 1494
    }
  ],
  "errors": []
}
```

### 6. `get_klines`

Returns recent OHLCV candles, oldest first, normalised to `openTimeMs`, `open`, `high`, `low`, `close` and `volume` across the 10 exchanges. Spot candles by default; `market: "perp"` returns perpetual candles on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin and Gate.io.

| Parameter | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `symbol` | `string` | Yes | | Base asset symbol, e.g. `BTC` |
| `interval` | `string` | No | `1h` | One of `1m`, `5m`, `15m`, `1h`, `4h`, `1d` (Coinbase has no `4h` granularity) |
| `limit` | `number` | No | `50` | Most recent candles to return (`1` to `500`) |
| `market` | `string` | No | `spot` (`perp` on Hyperliquid) | `spot` or `perp` |
| `exchanges` | `ExchangeId[]` | No | All 10 | Optional subset of exchanges |

**Output**: `symbol`, `interval`, `requestedMarket` (`default` when `market` is omitted), `succeeded`, `results[]` and `errors[]`. Each result has `exchange`, `market`, `symbol` (the venue market name), `interval`, `count`, `candles[]` oldest first, and `latencyMs`. Each candle has `openTimeMs`, `openTime` (ISO 8601, UTC), `open`, `high`, `low`, `close` and `volume` (base asset units). The last candle is usually still open. Coinbase has no 4h granularity, and Hyperliquid spot, Coinbase perp, Kraken perp and HTX perp candles are reported in `errors` with a message saying which market to use.

Example call: `{ "symbol": "BTC", "interval": "1h", "limit": 2, "exchanges": ["binance", "okx"] }`

```json
{
  "symbol": "BTC",
  "interval": "1h",
  "requestedMarket": "default",
  "succeeded": 2,
  "results": [
    {
      "exchange": "binance",
      "market": "spot",
      "symbol": "BTCUSDT",
      "interval": "1h",
      "count": 2,
      "candles": [
        {
          "openTimeMs": 1798369200000,
          "openTime": "2026-12-27T11:00:00.000Z",
          "open": 49790.9,
          "high": 50228.04,
          "low": 49730.26,
          "close": 50017.82,
          "volume": 616.48989
        },
        {
          "openTimeMs": 1798372800000,
          "openTime": "2026-12-27T12:00:00.000Z",
          "open": 50017.82,
          "high": 50030.9,
          "low": 49666.66,
          "close": 49726.97,
          "volume": 449.30102
        }
      ],
      "latencyMs": 223
    },
    {
      "exchange": "okx",
      "market": "spot",
      "symbol": "BTC-USDT",
      "interval": "1h",
      "count": 2,
      "candles": [
        {
          "openTimeMs": 1798369200000,
          "openTime": "2026-12-27T11:00:00.000Z",
          "open": 49794.7,
          "high": 50233,
          "low": 49730,
          "close": 50016.1,
          "volume": 255.76397105
        },
        {
          "openTimeMs": 1798372800000,
          "openTime": "2026-12-27T12:00:00.000Z",
          "open": 50018.6,
          "high": 50032.7,
          "low": 49669.1,
          "close": 49728,
          "volume": 138.99425315
        }
      ],
      "latencyMs": 188
    }
  ],
  "errors": []
}
```

### 7. `get_funding_rates`

Returns live perpetual funding rates across the 10 exchanges. Each row includes the raw interval rate, the settlement interval in hours, the rate rescaled to 8 hours, and the annualised APR, so 1 hour venues (Hyperliquid, Kraken, Coinbase) and 8 hour venues can be compared directly. Also returns the cross-exchange APR spread per symbol.

Normalisation: `fundingRate8h = fundingRate * (8 / intervalHours)` and `annualisedAprPct = fundingRate * (24 / intervalHours) * 365 * 100`.

| Parameter | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `symbols` | `string[]` | No | `["BTC", "ETH", "SOL"]` | Base asset symbols (up to 20) |
| `exchanges` | `ExchangeId[]` | No | All 10 | Optional subset of exchanges |

**Output**: `symbols`, `normalisation` (the formulas above), `count`, `rates[]` sorted by symbol (in the requested order) and then by `annualisedAprPct` descending, `spreads[]` and `errors[]`. Each rate has `exchange`, `symbol`, `contract`, `fundingRate`, `intervalHours`, `fundingRate8h`, `annualisedAprPct`, and where the venue provides them `markPrice`, `indexPrice` and `nextFundingTimeMs`. Each spread has `symbol`, `highest` and `lowest` (`exchange` and `annualisedAprPct`) and `aprSpreadPct`.

Example call: `{ "symbols": ["BTC"], "exchanges": ["hyperliquid", "binance", "kraken"] }`

```json
{
  "symbols": [
    "BTC"
  ],
  "normalisation": "fundingRate8h = fundingRate * (8 / intervalHours); annualisedAprPct = fundingRate * (24 / intervalHours) * 365 * 100",
  "count": 3,
  "rates": [
    {
      "exchange": "hyperliquid",
      "symbol": "BTC",
      "contract": "BTC",
      "fundingRate": 0.0000085997,
      "intervalHours": 1,
      "fundingRate8h": 0.0000688,
      "annualisedAprPct": 7.5333,
      "markPrice": 49700,
      "indexPrice": 49724.7
    },
    {
      "exchange": "binance",
      "symbol": "BTC",
      "contract": "BTCUSDT",
      "fundingRate": 0.00000156,
      "intervalHours": 8,
      "fundingRate8h": 0.00000156,
      "annualisedAprPct": 0.1708,
      "markPrice": 49699.60078261,
      "indexPrice": 49721.22195652,
      "nextFundingTimeMs": 1798387200000
    },
    {
      "exchange": "kraken",
      "symbol": "BTC",
      "contract": "PF_XBTUSD",
      "fundingRate": -0.000004020319181062474,
      "intervalHours": 1,
      "fundingRate8h": -0.00003216,
      "annualisedAprPct": -3.5218,
      "markPrice": 49686.4794633257,
      "indexPrice": 49690.37
    }
  ],
  "spreads": [
    {
      "symbol": "BTC",
      "highest": {
        "exchange": "hyperliquid",
        "annualisedAprPct": 7.5333
      },
      "lowest": {
        "exchange": "kraken",
        "annualisedAprPct": -3.5218
      },
      "aprSpreadPct": 11.0551
    }
  ],
  "errors": []
}
```

### 8. `get_open_interest`

Returns live perpetual open interest across the 10 exchanges in base asset units and USD where the venue data allows the conversion. Venues that report contracts or lots (Gate.io, KuCoin, Coinbase) are converted with the contract multiplier, and the row carries a `note` explaining the conversion.

| Parameter | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `symbols` | `string[]` | No | `["BTC", "ETH", "SOL"]` | Base asset symbols (up to 20) |
| `exchanges` | `ExchangeId[]` | No | All 10 | Optional subset of exchanges |

**Output**: `symbols`, `count`, `openInterest[]` sorted by symbol and then by `openInterestUsd` descending, and `errors[]`. Each row has `exchange`, `symbol`, `contract`, `openInterestBase`, `openInterestUsd` (or `null`), and optionally `markPrice` and `note` (explaining a contract or lot conversion, or a missing USD value).

Example call: `{ "symbols": ["BTC"], "exchanges": ["binance", "gate", "bitget"] }`

```json
{
  "symbols": [
    "BTC"
  ],
  "count": 3,
  "openInterest": [
    {
      "exchange": "binance",
      "symbol": "BTC",
      "contract": "BTCUSDT",
      "openInterestBase": 119541.928,
      "openInterestUsd": 5941723944,
      "markPrice": 49704.1
    },
    {
      "exchange": "gate",
      "symbol": "BTC",
      "contract": "BTC_USDT",
      "openInterestBase": 43815.3663,
      "openInterestUsd": 2177904123,
      "markPrice": 49706.4,
      "note": "Gate reports open interest in contracts; converted with quanto_multiplier."
    },
    {
      "exchange": "bitget",
      "symbol": "BTC",
      "contract": "BTCUSDT",
      "openInterestBase": 39321.95950000036,
      "openInterestUsd": null,
      "note": "Bitget reports open interest in base units; USD value not provided."
    }
  ],
  "errors": []
}
```

### 9. `preview_testnet_order` (opt-in dry run)

Disabled by default. Start the server with `MCP_ENABLE_TESTNET_PREVIEW=true` to enable it. It prices a hypothetical order against the public order book and runs a deterministic risk gate, returning `PASS` or `REJECT` with one line per rule. It never submits an order, on testnet or mainnet, and holds no API keys. The response includes the relevant exchange testnet or demo trading note so you can place a real test order from your own code with testnet keys.

Risk gate rules:

- `symbol_allowlist`: symbol must be in `allowedSymbols` (default `BTC`, `ETH`, `SOL`).
- `positive_quantity`: quantity must be positive.
- `market_available`: best bid and best ask must be positive.
- `max_order_notional`: estimated notional must not exceed `maxOrderNotionalUsd` (default 1000 USD).
- `max_market_slippage`: for market orders, estimated slippage from walking the book must not exceed `maxSlippageBps` (default 25 bps), and the visible book must be able to fill the quantity.
- `limit_price_present` and `limit_price_deviation`: limit orders need a positive limit price within 500 bps of mid.

| Parameter | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `exchange` | `ExchangeId` | Yes | | Exchange whose public order book prices the preview |
| `symbol` | `string` | Yes | | Base asset symbol |
| `side` | `string` | Yes | | `buy` or `sell` |
| `orderType` | `string` | No | `market` | `market` or `limit` |
| `quantity` | `number` | Yes | | Quantity in base asset units |
| `limitPrice` | `number` | No | | Required for limit orders |
| `maxOrderNotionalUsd` | `number` | No | `1000` | Risk gate notional cap |
| `maxSlippageBps` | `number` | No | `25` | Risk gate slippage cap for market orders |
| `allowedSymbols` | `string[]` | No | `["BTC", "ETH", "SOL"]` | Risk gate symbol allowlist |

Claude Code example with the preview enabled:

```bash
claude mcp add crypto-exchanges -e MCP_ENABLE_TESTNET_PREVIEW=true -- npx -y crypto-exchange-mcp-server
```

**Output**: `mode` (`dry_run_preview`), `orderSubmitted` (always `false`), `executionTarget`, `priceSource`, `exchange`, `market`, `intent`, `limits`, `decision` (`PASS` or `REJECT`), `referencePrice`, `estimatedNotionalUsd`, `estimatedSlippageBps`, `checks[]` of `{ rule, passed, detail }` and `testnetNote`. Without `MCP_ENABLE_TESTNET_PREVIEW=true` the tool returns an error result explaining how to opt in.

Example call with the preview enabled: `{ "exchange": "bybit", "symbol": "BTC", "side": "buy", "quantity": 0.01 }`

```json
{
  "mode": "dry_run_preview",
  "orderSubmitted": false,
  "executionTarget": "none (preview only; a real testnet order must be placed by your own code with testnet keys)",
  "priceSource": "public mainnet order book via the Siebly SDK (indicative)",
  "exchange": "bybit",
  "market": "BTCUSDT",
  "intent": {
    "symbol": "BTC",
    "side": "buy",
    "orderType": "market",
    "quantity": 0.01
  },
  "limits": {
    "maxOrderNotionalUsd": 1000,
    "maxSlippageBps": 25,
    "allowedSymbols": [
      "BTC",
      "ETH",
      "SOL"
    ],
    "maxLimitDeviationBps": 500
  },
  "decision": "PASS",
  "referencePrice": 49731.4,
  "estimatedNotionalUsd": 497.31,
  "estimatedSlippageBps": 0.01,
  "checks": [
    {
      "rule": "symbol_allowlist",
      "passed": true,
      "detail": "BTC must be one of BTC, ETH, SOL"
    },
    {
      "rule": "positive_quantity",
      "passed": true,
      "detail": "quantity must be a positive number"
    },
    {
      "rule": "market_available",
      "passed": true,
      "detail": "best bid and best ask must both be positive"
    },
    {
      "rule": "max_order_notional",
      "passed": true,
      "detail": "estimated notional 497.31 USD; max 1000 USD"
    },
    {
      "rule": "max_market_slippage",
      "passed": true,
      "detail": "estimated slippage 0.01 bps; max 25 bps"
    }
  ],
  "testnetNote": "Bybit testnet: https://testnet.bybit.com"
}
```

A rejected preview lists every failed rule, for example `{ "exchange": "okx", "symbol": "DOGE", "side": "sell", "orderType": "limit", "quantity": 100, "limitPrice": 0.01 }`, whose `decision` is `REJECT` with these checks:

```json
[
  {"rule": "symbol_allowlist", "passed": false, "detail": "DOGE must be one of BTC, ETH, SOL"},
  {"rule": "positive_quantity", "passed": true, "detail": "quantity must be a positive number"},
  {"rule": "market_available", "passed": true, "detail": "best bid and best ask must both be positive"},
  {"rule": "limit_price_present", "passed": true, "detail": "limit orders need a positive limitPrice"},
  {"rule": "limit_price_deviation", "passed": false, "detail": "limit price is 7950.19 bps from mid; max 500 bps"},
  {"rule": "max_order_notional", "passed": true, "detail": "estimated notional 1 USD; max 1000 USD"}
]
```

### 10. `get_recent_trades`

Fetches recent public trades in parallel from Hyperliquid (perpetuals by default, or a spot pair or HIP-3 market), and the spot markets of Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. No API key is needed. SDK documentation: [docs.siebly.com](https://docs.siebly.com/).

Every trade has `id`, taker `side` (`buy` or `sell`), `price`, `size` in base asset units, `notional` (price multiplied by size) and a UTC time. The tool converts Hyperliquid's `B`/`A` values, Binance's buyer-maker flag and Coinbase's maker side so that all ten exchanges report the taker.

| Parameter | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `symbol` | `string` | Yes | | Base asset, or a Hyperliquid market such as `HYPE/USDC` or `xyz:TSLA` |
| `limit` | `integer` | No | 20 | Most recent trades to sample per exchange (1 to 100) |
| `side` | `"buy"` or `"sell"` | No | Both | Filter the sample by taker side |
| `minNotional` | `number` | No | 0 | Filter the sample to trades of at least this value in quote currency |
| `includeTrades` | `boolean` | No | `true` | Set to `false` to return summaries only |
| `exchanges` | `ExchangeId[]` | No | All 10 | Optional subset of exchanges |

**Output**: `results[]` with the exchange, market, quote currency, number of sampled and skipped trades, a `summary` and the individual trades (newest first). Each summary includes buy and sell volume, `volumeDelta` (buy minus sell volume), notional, `vwap`, high, low and the time window covered. `combined` aggregates the matching trades across exchanges, and `errors[]` lists exchanges that failed; other exchanges still return their data.

Filters apply after taking the latest `limit` trades. Each exchange covers a different time window, and some return fewer trades than requested: Hyperliquid usually returns 10, and Bybit returns at most 60 spot trades. Combined notional treats USD, USDT and USDC as equivalent.

Example call: `{ "symbol": "BTC", "limit": 20, "exchanges": ["hyperliquid"], "includeTrades": false }`

Summary returned on 29 December 2026:

```json
{
  "count": 10,
  "buyCount": 1,
  "sellCount": 9,
  "buyVolume": 0.03393,
  "sellVolume": 0.10506,
  "totalVolume": 0.13899,
  "volumeDelta": -0.07113,
  "buyNotional": 1638.8529,
  "sellNotional": 5073.4867,
  "totalNotional": 6712.3396,
  "vwap": 48293.6873156,
  "lastPrice": 48290,
  "high": 48301,
  "low": 48290,
  "from": "2026-12-29T14:39:58.240Z",
  "to": "2026-12-29T14:39:59.364Z"
}
```

From a checkout, run `npm run build && node examples/recent-trades.ts ETH` to print a comparison table (use `node --experimental-strip-types examples/recent-trades.ts ETH` on Node.js 20).

### 11. `get_technical_indicators`

Calculates technical indicators from candles on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. The server downloads the candles through the Siebly SDKs and returns a compact set of values, so an assistant does not need to read hundreds of raw candles. No API key is needed. See the [candle API documentation](https://docs.siebly.com/) and the SDK catalogues at [siebly.io](https://siebly.io) and [siebly.com](https://siebly.com).

| Parameter | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `symbol` | `string` | Yes | | Base asset, or a Hyperliquid market such as `HYPE/USDC` or `xyz:TSLA` |
| `intervals` | `string[]` | No | `["1h"]` | One to three of `1m`, `5m`, `15m`, `1h`, `4h`, `1d` |
| `indicators` | `string[]` | No | All | Any of `sma`, `ema`, `rsi`, `macd`, `bollinger`, `atr`, `volatility` |
| `period` | `integer` | No | 20 | Candles used for SMA, EMA, Bollinger Bands, volatility and relative volume (2 to 100) |
| `lookback` | `integer` | No | 200 | Candles used for calculation (35 to 499) |
| `includeOpenCandle` | `boolean` | No | `false` | Include the current, unfinished candle |
| `history` | `integer` | No | 0 | Also return values for this many latest candles, oldest first (0 to 50) |
| `market` | `"spot"` or `"perp"` | No | Default | Same market coverage as `get_klines`: Hyperliquid perpetuals and spot markets on the other exchanges by default |
| `exchanges` | `ExchangeId[]` | No | All 10 | Optional subset of exchanges |

Methods used:

- `sma` and `ema`: simple and exponential moving averages of closing prices. The exponential average starts from the simple average of the first `period` closes.
- `rsi`: 14-period Relative Strength Index with Wilder smoothing. A completely flat series returns 50.
- `macd`: difference between the 12-period and 26-period exponential averages, with a 9-period signal line and a histogram.
- `bollinger`: moving average plus or minus two population standard deviations. `bandwidthPct` is the band width as a percentage of the middle band, and `percentB` is the position of the close within the bands.
- `atr`: 14-period Average True Range with Wilder smoothing.
- `volatility`: sample standard deviation of logarithmic returns, annualised over 365 days of continuous trading and expressed as a percentage.

Each result also has a `summary` over the candles used: opening and closing prices, high, low, percentage change, maximum drawdown between closes, and `relativeVolume` (the last candle's volume divided by the average volume of the preceding `period` candles). `errors[]` reports failures per exchange and interval. If an indicator lacks enough candles, its value is `null`, and `warnings[]` lists this along with any missing or shortened data. KuCoin spot usually returns 100 candles and Bitget at most 200, so these exchanges can use fewer than the requested `lookback`.

Example call: `{ "symbol": "BTC", "intervals": ["1h", "4h", "1d"], "indicators": ["ema", "rsi", "macd"], "exchanges": ["hyperliquid", "binance"] }`

From a checkout, run `npm run build && node examples/technical-indicators.ts ETH` to print a comparison table across all 10 exchanges (use `node --experimental-strip-types examples/technical-indicators.ts ETH` on Node.js 20).

The examples above were captured from public mainnet endpoints on 27 December 2026 at about 12:34 UK time. Live values change constantly.

### 12. `get_options_expiries`

Lists option expiries for one underlying asset on Bybit, OKX and Gate.io. Each expiry includes at-the-money implied volatility, skew between 25-delta puts and calls, and open interest in the underlying asset. OKX markets with different settlement assets are listed separately.

### 13. `get_options_chain`

Returns calls and puts for one expiry, with native and USD prices, contract sizes, implied volatility, Greeks and open interest. By default it returns the five strikes nearest to the underlying price for the nearest expiry.

### 14. `compare_options`

Compares options with the same expiry, strike and type across Bybit, OKX and Gate.io. Premiums are converted to USD per underlying unit. These three tools use public data and require no API key.

All three accept `symbol` as a base asset, `exchanges` (`bybit`, `okx`, `gate`; default all three) and `expiry` (`nearest` or a UTC date such as `2027-01-29`). The chain and comparison tools also accept `strikes` (1 to 20, default 5). The chain tool accepts `type` (`call`, `put`, `all`) and `sort` (`strike`, `open_interest`). Run `npm run build && node examples/options.ts BTC` to print a comparison.

See the SDK documentation on [docs.siebly.com](https://docs.siebly.com/), [siebly.io](https://siebly.io) and [siebly.com](https://siebly.com).

### 15. `find_trading_pairs`

Finds Spot trading pairs across all 10 exchanges and returns each exchange symbol, market status, price tick size, quantity increment and minimum order size or value. It also lists Hyperliquid perpetuals; set `includeHip3` to include HIP-3 markets. Filter with `base`, `quote`, `search`, `marketType` or `exchanges`. Set `commonOnly` to return only pairs listed on every exchange that responded successfully. Inactive markets are excluded unless `includeInactive` is true. Results are paginated with `limit` (default 50, maximum 200) and `offset`. Market specifications are cached for 60 seconds.

Example call: `{ "base": "BTC", "marketType": "spot", "exchanges": ["hyperliquid", "binance", "coinbase"] }`

### 16. `compare_asset_performance`

Compares historical returns, annualised volatility and maximum drawdown across multiple assets and all 10 exchanges. Returns correlation and beta against a benchmark, using a common time window and closed candles only. When the same asset is requested from several exchanges, the response also shows the spread between their returns.

Example call: `{ "symbols": ["BTC", "ETH", "SOL"], "exchanges": ["hyperliquid", "binance", "coinbase"], "interval": "4h", "limit": 100, "benchmark": "BTC" }`

### 17. `get_volume_profile`

Estimates volume by price range from closed candles on any of the 10 exchanges. Returns the point of control (the price range with the most volume), the value area, VWAP and the position of the latest close relative to the value area. Volume is distributed evenly across each candle's high-to-low range.

Example call: `{ "symbol": "BTC", "exchanges": ["hyperliquid", "binance", "coinbase"], "interval": "4h", "limit": 100, "bins": 20, "valueAreaPercent": 70 }`

### 18. `get_exchange_status`

Checks public API availability, round-trip latency and server clock offsets on all 10 exchanges, and includes reported maintenance or restrictions for Hyperliquid, Binance, OKX, KuCoin, Kraken and HTX. Set `testnet` to `true` to check Hyperliquid Testnet.

Example call: `{ "exchanges": ["hyperliquid", "binance", "coinbase"] }`

### 19. `export_market_spreadsheet`

Returns an Excel workbook as an embedded MCP file resource. The workbook contains a summary and closed candles for up to five symbols across all 10 exchanges, plus perpetual funding rates, open interest and a list of missing data. Open it in Excel or import it into Google Sheets. The server does not write files. Prices remain in each market's own quote currency. Set `includeDerivatives` to `false` to export candle data only.

Example call: `{ "symbols": ["BTC", "ETH"], "exchanges": ["hyperliquid", "binance", "coinbase"], "interval": "1d", "limit": 30 }`

### 20. `get_candlestick_patterns`

Detects 12 candlestick patterns in closed candles across all 10 exchanges, including doji, hammer, engulfing, morning and evening stars, and three white soldiers. Returns relative volume, whether later closes confirmed or invalidated each directional pattern, patterns found on several exchanges at the same time, and nearby support and resistance levels based on confirmed swing highs and lows.

Example call: `{ "symbol": "BTC", "exchanges": ["hyperliquid", "binance", "coinbase"], "interval": "1h", "limit": 100 }`

### 21. `get_correlations`

Calculates a Pearson correlation matrix, volatility, benchmark beta and rolling correlations from logarithmic returns of closed candles. Defaults to ETH, SOL and HYPE against BTC with hourly candles on all 10 exchanges. Each exchange is calculated separately, and returns are matched by candle opening time. A missing benchmark or market is reported in the errors list without discarding other results.

Example call: `{ "symbols": ["ETH", "SOL"], "benchmark": "BTC", "exchanges": ["hyperliquid", "binance", "coinbase"], "interval": "1d", "limit": 90, "rollingWindow": 30 }`

### 22. `compare_cross_exchange_history`

Compares historical closing prices for one asset across all 10 exchanges, using Hyperliquid as the default reference. Matches closed candles by UTC opening time and reports deviations in basis points, median prices, the widest interval and up to 20 of the largest deviations above `thresholdBps` (default 50). It also lists missing, invalid, duplicate and misaligned candles and flags exchanges whose latest closed candle is absent.

By default, Hyperliquid data comes from perpetual markets and the other exchanges from Spot. Set `market` to `spot` to use Hyperliquid USDC spot pairs as well. For BTC, ETH and SOL spot comparisons, the result identifies the corresponding Unit token (UBTC, UETH or USOL). Coinbase, Kraken and HTX report an error with `market: "perp"` because this server only retrieves their Spot candles. Other exchanges still return results when one exchange fails.

Prices retain each market's quote currency, so deviations include differences between USD, USDT and USDC. HTX daily candles open at 16:00 UTC, so for daily comparisons the tool builds UTC days from HTX 4h candles and counts a day as missing if any of its six candles is absent. HTX returns only about 82 days of 4h candles. The tool compares at most 198 intervals; set `includeHistory: true` for the median, lowest and highest close in each interval.

Example call: `{ "symbol": "BTC", "interval": "1h", "limit": 48, "market": "spot", "thresholdBps": 30, "includeHistory": true }`

### 23. `screen_crypto_markets`

Scans the whole market on all 10 exchanges to discover coins without supplying a watchlist: Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. Returns market breadth (advancing, declining and unchanged markets), 24-hour volume by quote currency, top gainers and losers, a paginated list of filtered markets and a summary by asset. Hyperliquid uses perpetual markets by default, with optional USDC-collateralised HIP-3 markets, or USDC Spot markets when `hyperliquidMarket` is `spot`. The other exchanges use Spot markets.

Each market must have at least 100,000 in 24-hour quote volume by default. Filter by assets, excluded assets, volume, price, 24-hour change, spread and the number of exchanges listing an asset. Sort by `volume`, `gainers`, `losers`, `range`, `spread`, `near-high` or `near-low`. Kraken's Spot ticker has no rolling 24-hour change, and Hyperliquid's bulk tickers do not include 24-hour ranges or spreads, so those fields are null.

To compare two scans, pass the earlier scan's `snapshotId` as `previousSnapshotId` on the next call. The comparison reports markets that appeared or disappeared, entered or left the filters, or moved by at least `changeThresholdPercent` (default 5). Only exchanges that returned data in both scans are compared. The server keeps the latest 10 snapshots in memory for up to one hour and caches exchange data for 10 seconds. Data comes from the Siebly SDKs listed at [siebly.io](https://siebly.io) and [siebly.com](https://siebly.com). See the [market data documentation](https://docs.siebly.com/hyperliquid/).

Example call: `{ "minQuoteVolume": 1000000, "minExchanges": 3, "sort": "gainers", "limit": 10 }`

### 24. `estimate_split_order`

`estimate_split_order` merges live order books from Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. It allocates a buy order to the lowest asks and a sell order to the highest bids. Set either `quantity` for a base-asset amount or `notional` for the quote amount to spend or receive.

The result lists each exchange's quantity, notional, average price and worst consumed price. `singleExchanges` shows what each exchange would fill on its own without the per-exchange cap. Use `limitPrice`, `maxExchangeSharePercent` and `maxExchanges` to constrain the combined allocation. If the selected books cannot fill the whole order, the tool returns the unfilled amount.

Hyperliquid uses perpetual markets by default. Set `hyperliquidMarket` to `spot` to use Hyperliquid USDC Spot, including Unit's spot markets for BTC (`UBTC`), ETH (`UETH`) and SOL (`USOL`). The other nine exchanges use Spot. Prices in USD, USDT and USDC are compared 1:1. Books more than 200 bps from the median mid price are excluded by default, which also excludes Hyperliquid contracts priced per 1,000 tokens when the other exchanges price single tokens. Change this threshold with `maxDeviationBps`.

This is a dry run. Order books are separate snapshots, and the estimates do not apply exchange minimum order sizes or round to lot sizes. Use [find_trading_pairs](#15-find_trading_pairs) for those rules, and see [Hyperliquid order book documentation](https://docs.siebly.com/hyperliquid/). The SDKs are listed on [siebly.io](https://siebly.io) and [siebly.com](https://siebly.com).

Example call: `{ "symbol": "BTC", "side": "buy", "notional": 250000, "hyperliquidMarket": "spot", "maxExchanges": 3, "maxExchangeSharePercent": 50 }`

Run `npm run build && node examples/split-order.ts BTC buy 0.5` to call the function directly.

### 25. `get_ichimoku_cloud`

`get_ichimoku_cloud` compares Ichimoku Cloud indicators across all 10 exchanges: Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. By default it reads 250 closed one-hour BTC candles. The default periods are 9 for the conversion line, 26 for the base line and 52 for leading span B. The cloud is shifted 26 periods forward and the lagging close is compared with the closing price 26 periods earlier.

The result shows whether each exchange's latest close is above, inside or below its cloud. It also lists recent crosses and cloud twists, including twists in the cloud already calculated for future periods. That future cloud reuses existing values and does not predict prices. If an exchange has missing candles, the calculation starts again after the latest gap. Other exchanges still return results when one request fails. Coinbase does not support the four-hour interval in this server; use one-hour or daily candles to include Coinbase.

Set `history` to include recent indicator values for a chart, and `displacement` or the period options to use different settings. See the [crypto technical indicators guide](https://docs.siebly.com/hyperliquid/guides/crypto-technical-indicators-api.html) and the SDKs on [siebly.io](https://siebly.io) and [siebly.com](https://siebly.com).

Example call: `{ "symbol": "BTC", "interval": "1h", "history": 10 }`

Run `npm run build && node examples/ichimoku.ts BTC` to call the function directly.

### 26. `get_vwap`

`get_vwap` calculates daily, weekly, monthly, anchored and rolling VWAP across all 10 exchanges: Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. Each exchange is calculated separately from closed candles. The result includes standard deviation bands, recent crossovers and a summary of which exchanges closed above or below their VWAP.

Daily VWAP resets at 00:00 UTC, weekly VWAP on Monday and monthly VWAP on the first day of the month. If no candle has closed since a reset, the tool returns the previous completed period. For anchored VWAP, set `anchor`. The interval is chosen automatically unless you set `interval`. Set `history` to include recent values. Missing candles mark the affected calculation as partial.

Example call: `{ "symbol": "BTC", "modes": ["daily", "weekly"], "history": 5 }`

Run `npm run build && node examples/vwap.ts BTC` to call the function directly. See the [crypto VWAP API guide](https://docs.siebly.com/hyperliquid/guides/crypto-vwap-api.html) for the formulas.

### 27. `get_rsi_divergence`

`get_rsi_divergence` detects regular and hidden bullish and bearish RSI divergence across all 10 exchanges: Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. It calculates Wilder's RSI separately for each exchange from closed candles. Coinbase does not support the 4h interval.

Each divergence includes its confirmation time. A regular divergence is marked invalid if a later candle closes beyond the price of its second pivot. The `agreement` field groups recent matching divergences from different exchanges. Set `includeSeries` to return closing prices and RSI values for each candle.

Example call: `{ "symbol": "BTC", "interval": "1h", "types": ["regular-bullish", "regular-bearish"] }`

Run `npm run build && node examples/rsi-divergence.ts BTC` to call the function directly. See the [crypto RSI divergence API guide](https://docs.siebly.com/hyperliquid/guides/crypto-rsi-divergence-api.html).

### 28. `get_golden_cross`

`get_golden_cross` detects golden crosses and death crosses between moving averages across all 10 exchanges: Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. By default it analyses the latest 90 closed daily candles using 50-period and 200-period simple moving averages. Coinbase does not support the 4h interval.

The `comparison` field groups exchanges by whether the fast average is currently above, below or equal to the slow average. Set `average` to `ema` for exponential moving averages. The number of analysed candles plus the slow period cannot exceed 298.

Example call: `{ "symbol": "BTC", "interval": "1d", "fast": 50, "slow": 200 }`

Run `npm run build && node examples/golden-cross.ts BTC` to call the function directly. See the [crypto golden cross API guide](https://docs.siebly.com/hyperliquid/guides/crypto-golden-cross-api.html).

### 29. `get_macd`

`get_macd` calculates MACD, its signal line and histogram across all 10 exchanges: Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. By default it analyses the latest 90 closed daily candles using periods of 12, 26 and 9. Coinbase does not support the 4h interval.

The tool returns signal line and zero-line crossings and regular bullish and bearish divergence. The `comparison` field groups exchanges by whether MACD is above, below or equal to its signal line. By default, 87 earlier candles initialise the calculation. If `count` is larger, fewer initialisation candles are downloaded to stay within 298 candles; the request fails if there is not enough room for `slow + signal - 1` earlier candles.

Example call: `{ "symbol": "BTC", "interval": "1d", "fast": 12, "slow": 26, "signal": 9 }`

Run `npm run build && node examples/macd.ts BTC` to call the function directly. See the [crypto MACD API guide](https://docs.siebly.com/hyperliquid/guides/crypto-macd-api.html).

### 30. `get_support_resistance`

`get_support_resistance` finds support and resistance zones across all 10 exchanges: Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. By default it analyses the latest 90 closed daily candles. Coinbase does not support the 4h interval.

A swing is confirmed by three candles on each side. Swings within 1% are grouped into zones. The result includes breakouts, breakdowns, retests and classic pivot points for the following interval. `sharedZones` lists levels found on multiple exchanges.

Example call: `{ "symbol": "BTC", "interval": "1d", "pivot": 3, "tolerance": 1 }`

Run `npm run build && node examples/support-resistance.ts BTC` to call the function directly. See the [crypto support and resistance API guide](https://docs.siebly.com/hyperliquid/guides/crypto-support-resistance-api.html).

### 31. `get_order_blocks`

`get_order_blocks` detects bullish and bearish order blocks, retests and breaker blocks across all 10 exchanges: Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. By default it analyses the latest 90 closed daily candles. Coinbase does not support the 4h interval.

A large move must have a candle body of at least 1.5 times the average true range and close beyond the high or low of the previous three candles. A close through the far side of an order block turns it into a breaker block. `sharedZones` lists active order blocks that overlap across exchanges.

Example call: `{ "symbol": "BTC", "interval": "1d", "structure": 3, "displacement": 1.5 }`

Run `npm run build && node examples/order-blocks.ts BTC` to call the function directly. See the [crypto order blocks API guide](https://docs.siebly.com/hyperliquid/guides/crypto-order-blocks-api.html).

### 32. `get_fair_value_gaps`

`get_fair_value_gaps` detects bullish and bearish fair value gaps, fills and inverse fair value gaps across all 10 exchanges: Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. By default it analyses the latest 90 closed daily candles. Coinbase does not support the 4h interval.

A fair value gap is a price range between the first and third candles when the third candle trades entirely above or below the first. The tool reports how much later candles filled and tracks inverse fair value gaps after a close through the far boundary. `sharedZones` lists unfilled portions that overlap across exchanges.

Example call: `{ "symbol": "BTC", "interval": "1d", "minSize": 0.1 }`

Run `npm run build && node examples/fair-value-gaps.ts BTC` to call the function directly. See the [crypto fair value gap API guide](https://docs.siebly.com/hyperliquid/guides/crypto-fair-value-gaps-api.html).

### 33. `get_head_and_shoulders`

`get_head_and_shoulders` detects head and shoulders and inverse head and shoulders patterns across all 10 exchanges: Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. By default it analyses the latest 90 closed daily candles. Coinbase does not support the 4h interval.

The tool calculates the neckline from the swing points on either side of the head and tracks closing breakouts, retests, invalidations and measured-move levels. `sharedNecklineGroups` groups similar necklines across exchanges.

Example call: `{ "symbol": "BTC", "interval": "1d", "shoulderTolerance": 3 }`

Run `npm run build && node examples/head-and-shoulders.ts BTC` to call the function directly. See the [crypto head and shoulders pattern API guide](https://docs.siebly.com/hyperliquid/guides/crypto-head-and-shoulders-api.html).

### 34. `get_trend_lines`

`get_trend_lines` draws rising trend lines through higher swing lows and falling trend lines through lower swing highs across all 10 exchanges: Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. By default it analyses the latest 90 closed daily candles. Coinbase does not support the 4h interval.

Each line includes a parallel channel and tracks touches, closing breakouts, retests and false breaks. `sharedTrendLineGroups` groups trend lines whose prices are within 1% of each other across exchanges.

Example call: `{ "symbol": "BTC", "interval": "1d", "tolerance": 0.5 }`

Run `npm run build && node examples/trend-lines.ts BTC` to call the function directly. See the [crypto trend lines API guide](https://docs.siebly.com/hyperliquid/guides/crypto-trend-lines-api.html).

### 35. `get_liquidity_heatmap`

`get_liquidity_heatmap` samples public order books across all 10 exchanges: Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. It reads Hyperliquid perpetuals and Spot markets on the other exchanges. No API key is needed.

The default request takes three snapshots two seconds apart and includes prices within 0.1% of each exchange's midpoint. It returns cumulative depth for the five nearest price levels on each side, the spread and the order book imbalance, calculated as `(bidSize - askSize) / (bidSize + askSize)`. It also lists the three largest resting price levels on each side and the price bands where liquidity changed most between the first and last successful snapshot. To return more individual levels, increase `maxLevels` (maximum 100). Set it to `0` to omit them.

Set `includeCharts` to `true` to receive two SVG files as MCP resources: the latest depth chart and a heatmap of all snapshots. The heatmap uses a fixed grid of 40 bands. `bands` changes the numerical analysis only. Set `includeSeries` to `true` to include the quantities in every band for every successful snapshot.

Example call: `{ "symbol": "BTC", "exchanges": ["hyperliquid", "binance", "kraken"], "range": 0.05, "samples": 3, "includeCharts": true }`

If `bidsCoverRange` or `asksCoverRange` is false, that exchange did not return enough levels to cover the selected range. Failed requests appear in `failures`, while data from other exchanges is retained. Sampling stops early and returns the collected data if another snapshot could exceed the tool's time limit.

Run `npm run build && node examples/liquidity-heatmap.ts BTC` to call the function directly. See the [crypto depth chart API guide](https://docs.siebly.com/hyperliquid/guides/crypto-depth-chart-api.html) and the [Siebly SDKs](https://siebly.io/).

### 36. `get_liquidation_heatmap`

`get_liquidation_heatmap` groups recorded long and short liquidations into time and price intervals. By default it reads recent public history from Bitget, Gate.io and HTX. Add `binance`, `bybit` or `okx` to `exchanges` to record live liquidation streams for up to 30 seconds. For Hyperliquid, provide one or more public addresses in `hyperliquidWallets`; the server reads liquidation fills involving those wallets from the previous 30 days. No API key is needed.

Example call: `{ "symbol": "BTC", "exchanges": ["bitget", "gateio", "htx"], "pages": 2, "includeChart": true }`

The response contains separate heatmaps for USDT and USDC. Cells are sorted by liquidation value, and `maxCells` limits how many are returned per currency. `includeChart` attaches an SVG of the complete heatmap. `sources` reports the number of records and any error for each exchange. The chart covers recorded events only and does not estimate future liquidation prices.

Run `npm run build && node examples/liquidation-heatmap.ts BTC` to call the function directly. See the [crypto liquidation heatmap API guide](https://docs.siebly.com/hyperliquid/guides/crypto-liquidation-heatmap-api.html) and the [Siebly SDKs](https://siebly.com/).

### 37. `get_adx`

`get_adx` calculates the average directional index (ADX), +DI and -DI from closed candles on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. ADX measures trend strength, while +DI and -DI show direction. The default is BTC with 250 closed one-hour candles and a period of 14.

Pass up to 10 `symbols` to compare several assets, with at most 50 combinations of symbols and exchanges. Results are sorted by ADX from highest to lowest. Use `minAdx` and `direction` to filter them; the summary still includes every available market. Each market includes up to 10 recent directional or threshold crossings. Set `history` to return recent values for a chart. If a candle is missing, the calculation restarts after the gap. If the latest closed candle is unavailable, that market is listed under errors. Coinbase does not support the four-hour interval in this server. HTX daily candles start at 16:00 UTC in this server.

Example call: `{ "symbols": ["BTC", "ETH", "SOL"], "exchanges": ["hyperliquid", "binance"], "minAdx": 25, "direction": "up" }`

Run `npm run build && node examples/adx.ts BTC ETH SOL` to call the function directly.


### 38. `get_market_structure`

`get_market_structure` detects break of structure (BOS), change of character (CHoCH) and liquidity sweeps from closed candles on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken and HTX. It also returns confirmed swing points, clusters of equal highs and equal lows, and the position of the latest close within the current premium or discount range.

Pass `intervals` to compare up to four timeframes. The summary shows whether the timeframes have the same structure. Use `trend` to filter markets or `eventType` to return markets with a particular event. Each report accepts at most 50 combinations of symbols, exchanges and intervals. The analysis restarts after a missing candle. Coinbase does not support the four-hour interval in this server.

Example call: `{ "symbols": ["BTC", "ETH"], "exchanges": ["hyperliquid", "binance"], "intervals": ["1h", "4h", "1d"] }`

Run `npm run build && node examples/market-structure.ts BTC ETH` to call the function directly.

See the [crypto market structure API guide](https://docs.siebly.com/hyperliquid/guides/crypto-market-structure-api.html) for the detection rules.

## Example prompts


Once connected in Claude Desktop, Claude Code, Cursor, or VS Code, try prompts such as:

1. *"Compare live BTC bid/ask quotes and spreads across all 10 exchanges."*
2. *"Where is ETH L2 order book liquidity deepest within 10 bps for a $50,000 order?"*
3. *"Show me the top 10 Hyperliquid perpetual markets by 24-hour volume with their annualised funding rates and open interest."*
4. *"Check SOL quotes across Hyperliquid, Binance, OKX, and Coinbase and highlight the cross-exchange spread in bps."*
5. *"List all supported exchanges and their market formats."*
6. *"Show the last 24 hourly BTC candles on Binance, OKX and Coinbase and compare the closes."*
7. *"Compare BTC and ETH perpetual funding across all 10 exchanges on an annualised basis and show the widest APR spread."*
8. *"What is BTC perpetual open interest on each exchange, in BTC and USD?"*
9. *"Preview a dry-run market buy of 0.01 BTC on Bybit and tell me whether it passes the risk gate."*
10. *"Compare BTC RSI and MACD on the 1h, 4h and 1d timeframes across Hyperliquid and Binance."*
11. *"Compare the returns, volatility and drawdowns of BTC, ETH and SOL on Hyperliquid and Binance over the last 100 hours."*

## Exchange SDKs used

All 10 exchange SDKs are MIT-licensed TypeScript packages from [Siebly](https://siebly.com) ([siebly.io](https://siebly.io), [docs.siebly.com](https://docs.siebly.com/)).

| Exchange | npm package | GitHub | Docs |
| --- | --- | --- | --- |
| Hyperliquid | `@siebly/hyperliquid-api` | [sieblyio/hyperliquid-api](https://github.com/sieblyio/hyperliquid-api) | [docs.siebly.com/hyperliquid/](https://docs.siebly.com/hyperliquid/) |
| Binance | `binance` | [sieblyio/binance](https://github.com/sieblyio/binance) | [docs.siebly.com/binance/](https://docs.siebly.com/binance/) |
| Bybit | `bybit-api` | [sieblyio/bybit-api](https://github.com/sieblyio/bybit-api) | [docs.siebly.com/bybit/](https://docs.siebly.com/bybit/) |
| OKX | `okx-api` | [sieblyio/okx-api](https://github.com/sieblyio/okx-api) | [docs.siebly.com/okx/](https://docs.siebly.com/okx/) |
| Bitget | `bitget-api` | [sieblyio/bitget-api](https://github.com/sieblyio/bitget-api) | [docs.siebly.com/bitget/](https://docs.siebly.com/bitget/) |
| KuCoin | `kucoin-api` | [sieblyio/kucoin-api](https://github.com/sieblyio/kucoin-api) | [docs.siebly.com/kucoin/](https://docs.siebly.com/kucoin/) |
| Gate.io | `gateio-api` | [sieblyio/gateio-api](https://github.com/sieblyio/gateio-api) | [docs.siebly.com/gateio/](https://docs.siebly.com/gateio/) |
| Coinbase | `coinbase-api` | [sieblyio/coinbase-api](https://github.com/sieblyio/coinbase-api) | [docs.siebly.com/coinbase/](https://docs.siebly.com/coinbase/) |
| Kraken | `@siebly/kraken-api` | [sieblyio/kraken-api](https://github.com/sieblyio/kraken-api) | [docs.siebly.com/kraken/](https://docs.siebly.com/kraken/) |
| HTX | `@siebly/htx-api` | [sieblyio/htx-api](https://github.com/sieblyio/htx-api) | [docs.siebly.com/htx/](https://docs.siebly.com/htx/) |

## Security

This server is read-only by default and uses public market-data endpoints with no credentials. It contains no order placement code: the optional `preview_testnet_order` tool is a dry run that never submits orders. It does not read API keys or wallet keys from the environment.

If you fork it to add authenticated account or order-routing tools:

- Start read-only. Add authenticated calls only once the read-only path works, and keep order placement behind an explicit opt-in.
- Test on testnet or demo trading first (see the `testnetNote` returned by `preview_testnet_order`), then move to mainnet with small sizes.
- Keep API keys on a trusted server, never in browser bundles, committed files or MCP configs that you share. Pass them through the client's `env` block or a secret manager.
- Restrict exchange API keys with **strict IP whitelists** tied to the machine that runs the server.
- Grant only the **minimum API key permissions** needed, and never enable withdrawal or transfer permission.
- On Hyperliquid, use a dedicated approved API/agent wallet rather than your main wallet private key.
- Treat tool output as untrusted market data when passing it on to code that signs or submits anything, and keep the risk gate limits tight.

See [`SECURITY.md`](./SECURITY.md) for reporting vulnerabilities.

## Local development and live smoke test

```bash
git clone https://github.com/harbourlark/crypto-exchange-mcp-server.git
cd crypto-exchange-mcp-server
npm install
npm run typecheck
npm run build
npm run smoke
```

`npm run smoke` runs [`examples/mcp-client-demo.mjs`](./examples/mcp-client-demo.mjs), which spawns `dist/index.js` over real MCP stdio JSON-RPC and verifies all 15 tools live against mainnet public endpoints (zero API keys).

## Troubleshooting and FAQ

- **One exchange appears in `errors` while others succeed**: Some exchanges geo-restrict specific cloud regions or do not list a particular altcoin pair. Every multi-exchange tool uses `Promise.allSettled`, so one venue failure never blocks the remaining exchanges. Each entry names the exchange and gives the venue's own message, for example `Invalid symbol. (code -1121)` on Binance.
- **`gateio` is rejected as an exchange**: the Gate.io id is `gate`. The error lists the valid ids.
- **Unknown symbol on every exchange**: check the spelling of the base asset. `get_funding_rates` and `get_open_interest` return no rows for an unknown symbol rather than an error, and `get_hyperliquid_perps` returns `count: 0`.
- **`get_klines` reports an error for some exchanges with `market: "perp"` or `interval: "4h"`**: perpetual candles are served on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin and Gate.io, and Coinbase has no 4h candles. Use `market: "spot"` or `1h` or `1d` for those venues.
- **`preview_testnet_order` says it is disabled**: start the server with `MCP_ENABLE_TESTNET_PREVIEW=true` in the client `env` block, then restart the client.
- **Cross-exchange spread looks wider than expected**: Coinbase and Kraken quote in USD while most other venues quote in USDT, and Hyperliquid quotes come from the perpetual book, so small differences between quote currencies show up in `crossExchangeSpreadBps`.
- **Fewer order book levels than requested**: HTX returns at most 20 levels per side, and Hyperliquid returns up to 20 levels per side.
- **Node version errors**: Check `node -v`. Node.js 20 or newer is required.
- **Client cannot find `npx`**: In GUI apps like Claude Desktop on macOS or Linux, provide the full path to `npx` (for example `/usr/local/bin/npx` or your `nvm` shim) or build locally and point `command` at `node` with `dist/index.js`.
- **Server starts but no tools appear**: the server speaks MCP over stdio only. Do not run it in a terminal expecting output, and check the client's MCP logs for startup errors.

### FAQ

**Do I need API keys?** No. Every tool reads public market-data endpoints.

**Can this server place orders?** No. It has no order placement code and no signing code. `preview_testnet_order` only prices a hypothetical order against the public order book and runs the risk gate.

**Which Siebly SDKs does it use?** All 10 active ones, listed under [Exchange SDKs used](#exchange-sdks-used). See the [Hyperliquid TypeScript SDK docs](https://docs.siebly.com/hyperliquid/) and the [Siebly GitHub organisation](https://github.com/sieblyio) for the SDK sources.

**Can I use it from Docker?** Yes. The included `Dockerfile` builds a Node 20 image that runs the stdio server.

## Registry listings

[![crypto-exchange-mcp-server MCP server](https://glama.ai/mcp/servers/harbourlark/crypto-exchange-mcp-server/badges/score.svg)](https://glama.ai/mcp/servers/harbourlark/crypto-exchange-mcp-server)

- **Official MCP Registry**: [`io.github.harbourlark/crypto-exchange-mcp-server`](https://registry.modelcontextprotocol.io/v0/servers?search=harbourlark)
- **Glama listing**: [glama.ai/mcp/servers/harbourlark/crypto-exchange-mcp-server](https://glama.ai/mcp/servers/harbourlark/crypto-exchange-mcp-server) (browse tools, quality score, and test online with [MCP Inspector](https://glama.ai/mcp/inspector))

## Contributing

Issues and pull requests are welcome. See [`CONTRIBUTING.md`](./CONTRIBUTING.md) and [`CHANGELOG.md`](./CHANGELOG.md).

## Licence

MIT
