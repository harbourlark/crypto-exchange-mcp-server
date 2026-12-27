# crypto-exchange-mcp-server

[![npm version](https://img.shields.io/npm/v/crypto-exchange-mcp-server.svg)](https://www.npmjs.com/package/crypto-exchange-mcp-server)
[![CI](https://github.com/harbourlark/crypto-exchange-mcp-server/actions/workflows/ci.yml/badge.svg)](https://github.com/harbourlark/crypto-exchange-mcp-server/actions/workflows/ci.yml)
[![Licence: MIT](https://img.shields.io/badge/Licence-MIT-blue.svg)](https://github.com/harbourlark/crypto-exchange-mcp-server/blob/main/package.json)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org/)
[![crypto-exchange-mcp-server MCP server](https://glama.ai/mcp/servers/harbourlark/crypto-exchange-mcp-server/badges/score.svg)](https://glama.ai/mcp/servers/harbourlark/crypto-exchange-mcp-server)
[![Official MCP Registry](https://img.shields.io/badge/MCP%20Registry-io.github.harbourlark%2Fcrypto--exchange--mcp--server-1f6feb)](https://registry.modelcontextprotocol.io/v0/servers?search=harbourlark)

A lightweight, strictly read-only Model Context Protocol (MCP) server in TypeScript for live crypto market data across **10 major exchanges**: **Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken, and HTX**.

Query cross-exchange quotes, spread dispersion, L2 order books and depth, OHLCV candles, perpetual funding rates normalised across venues, open interest, and Hyperliquid perpetual snapshots from Claude Desktop, Claude Code, OpenAI Codex CLI, Gemini CLI, OpenCode, Cursor, VS Code, Windsurf, or any MCP-compatible client.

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

### 1. `list_exchanges`

Lists all 10 supported exchanges, their quote currencies, market types, and capabilities.

- **Parameters**: none

### 2. `get_cross_exchange_quotes`

Fetches live best bid, best ask, mid price, spread (bps), and cross-exchange mid dispersion in parallel across all 10 exchanges (or a chosen subset). Individual venue errors are reported in `errors` without failing the whole call.

| Parameter | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `symbol` | `string` | Yes | | Base asset symbol, e.g. `BTC`, `ETH`, `SOL` |
| `exchanges` | `ExchangeId[]` | No | All 10 | Subset of: `hyperliquid`, `binance`, `bybit`, `okx`, `bitget`, `kucoin`, `gateio`, `coinbase`, `kraken`, `htx` |

### 3. `compare_orderbook_depth`

Fetches L2 order books in parallel, aggregates bid and ask USD liquidity within `bandBps` of mid price, and estimates buy/sell execution slippage in basis points for a target `notionalUsd` order size. Results are sorted by deepest combined liquidity.

| Parameter | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `symbol` | `string` | Yes | | Base asset symbol, e.g. `BTC`, `ETH`, `SOL` |
| `notionalUsd` | `number` | No | `25000` | Target USD order size for slippage estimation (`> 0`, max `10000000`) |
| `bandBps` | `number` | No | `10` | Basis-point distance from mid price for depth aggregation (`> 0`, max `500`) |
| `exchanges` | `ExchangeId[]` | No | All 10 | Optional subset of exchanges |

### 4. `get_hyperliquid_perps`

Fetches live Hyperliquid perpetual market snapshots including mid price, mark price, oracle price, 1-hour and annualised funding rates, open interest, and 24-hour notional volume.

| Parameter | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `coins` | `string[]` | No | Top by 24h volume | Specific coin list, e.g. `["BTC", "ETH", "SOL", "HYPE"]` |
| `limit` | `number` | No | `15` | Maximum markets to return when `coins` is omitted (`1` to `100`, sorted by 24h volume) |

### 5. `get_orderbook`

Returns live L2 order book bids and asks for a base asset on one or more exchanges, keyless.

| Parameter | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `symbol` | `string` | Yes | | Base asset symbol, e.g. `BTC`, `ETH`, `SOL` |
| `depth` | `number` | No | `10` | Levels per side (`1` to `100`) |
| `exchanges` | `ExchangeId[]` | No | All 10 | Optional subset of exchanges |

### 6. `get_klines`

Returns recent OHLCV candles, oldest first, normalised to `openTimeMs`, `open`, `high`, `low`, `close` and `volume` across the 10 exchanges. Spot candles by default; `market: "perp"` returns perpetual candles on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin and Gate.io.

| Parameter | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `symbol` | `string` | Yes | | Base asset symbol, e.g. `BTC` |
| `interval` | `string` | No | `1h` | One of `1m`, `5m`, `15m`, `1h`, `4h`, `1d` (Coinbase has no `4h` granularity) |
| `limit` | `number` | No | `50` | Most recent candles to return (`1` to `500`) |
| `market` | `string` | No | `spot` (`perp` on Hyperliquid) | `spot` or `perp` |
| `exchanges` | `ExchangeId[]` | No | All 10 | Optional subset of exchanges |

### 7. `get_funding_rates`

Returns live perpetual funding rates across the 10 exchanges. Each row includes the raw interval rate, the settlement interval in hours, the rate rescaled to 8 hours, and the annualised APR, so 1 hour venues (Hyperliquid, Kraken, Coinbase) and 8 hour venues can be compared directly. Also returns the cross-exchange APR spread per symbol.

Normalisation: `fundingRate8h = fundingRate * (8 / intervalHours)` and `annualisedAprPct = fundingRate * (24 / intervalHours) * 365 * 100`.

| Parameter | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `symbols` | `string[]` | No | `["BTC", "ETH", "SOL"]` | Base asset symbols (up to 20) |
| `exchanges` | `ExchangeId[]` | No | All 10 | Optional subset of exchanges |

### 8. `get_open_interest`

Returns live perpetual open interest across the 10 exchanges in base asset units and USD where the venue data allows the conversion. Venues that report contracts or lots (Gate.io, KuCoin, Coinbase) are converted with the contract multiplier, and the row carries a `note` explaining the conversion.

| Parameter | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `symbols` | `string[]` | No | `["BTC", "ETH", "SOL"]` | Base asset symbols (up to 20) |
| `exchanges` | `ExchangeId[]` | No | All 10 | Optional subset of exchanges |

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

This server is read-only by default and uses public market-data endpoints with no credentials. It contains no order placement code: the optional `preview_testnet_order` tool is a dry run that never submits orders.

If you fork it to add authenticated account or order-routing tools:

- Keep API keys on a trusted server, never in browser bundles or public configs.
- Restrict exchange API keys with **strict IP whitelists** and grant only the **minimum permissions** needed for the required capabilities (for example, read-only or trade-only with withdrawals disabled).
- On Hyperliquid, use a dedicated approved API/agent wallet rather than your main wallet private key.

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

`npm run smoke` runs [`examples/mcp-client-demo.mjs`](./examples/mcp-client-demo.mjs), which spawns `dist/index.js` over real MCP stdio JSON-RPC and verifies all 9 tools live against mainnet public endpoints (zero API keys).

## Troubleshooting

- **One exchange appears in `errors` while others succeed**: Some exchanges geo-restrict specific cloud regions or do not list a particular altcoin pair. `get_cross_exchange_quotes` and `compare_orderbook_depth` use `Promise.allSettled` so one venue failure never blocks the remaining exchanges.
- **Node version errors**: Check `node -v`. Node.js 20 or newer is required.
- **Client cannot find `npx`**: In GUI apps like Claude Desktop on macOS or Linux, provide the full path to `npx` (for example `/usr/local/bin/npx` or your `nvm` shim) or build locally and point `command` at `node` with `dist/index.js`.

## Registry listings

[![crypto-exchange-mcp-server MCP server](https://glama.ai/mcp/servers/harbourlark/crypto-exchange-mcp-server/badges/score.svg)](https://glama.ai/mcp/servers/harbourlark/crypto-exchange-mcp-server)

- **Official MCP Registry**: [`io.github.harbourlark/crypto-exchange-mcp-server`](https://registry.modelcontextprotocol.io/v0/servers?search=harbourlark)
- **Glama listing**: [glama.ai/mcp/servers/harbourlark/crypto-exchange-mcp-server](https://glama.ai/mcp/servers/harbourlark/crypto-exchange-mcp-server) (browse tools, quality score, and test online with [MCP Inspector](https://glama.ai/mcp/inspector))

## Contributing

Issues and pull requests are welcome. See [`CONTRIBUTING.md`](./CONTRIBUTING.md) and [`CHANGELOG.md`](./CHANGELOG.md).

## Licence

MIT
