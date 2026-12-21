# crypto-exchange-mcp-server

[![npm version](https://img.shields.io/npm/v/crypto-exchange-mcp-server.svg)](https://www.npmjs.com/package/crypto-exchange-mcp-server)
[![CI](https://github.com/harbourlark/crypto-exchange-mcp-server/actions/workflows/ci.yml/badge.svg)](https://github.com/harbourlark/crypto-exchange-mcp-server/actions/workflows/ci.yml)
[![Licence: MIT](https://img.shields.io/badge/Licence-MIT-blue.svg)](https://github.com/harbourlark/crypto-exchange-mcp-server/blob/main/package.json)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org/)
[![crypto-exchange-mcp-server MCP server](https://glama.ai/mcp/servers/harbourlark/crypto-exchange-mcp-server/badges/score.svg)](https://glama.ai/mcp/servers/harbourlark/crypto-exchange-mcp-server)
[![Official MCP Registry](https://img.shields.io/badge/MCP%20Registry-io.github.harbourlark%2Fcrypto--exchange--mcp--server-1f6feb)](https://registry.modelcontextprotocol.io/v0/servers?search=harbourlark)

A lightweight, strictly read-only Model Context Protocol (MCP) server in TypeScript for live crypto market data across **10 major exchanges**: **Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken, and HTX**.

Query cross-exchange quotes, spread dispersion, L2 order book liquidity, estimated USD execution slippage, and Hyperliquid perpetual funding rates from Claude Desktop, Claude Code, Cursor, VS Code, Windsurf, or any MCP-compatible client.

Built in TypeScript on top of all 10 active [Siebly](https://siebly.io) exchange SDKs ([docs.siebly.com](https://docs.siebly.com/), [siebly.com](https://siebly.com)) and `@modelcontextprotocol/sdk`.

Looking for a dedicated Hyperliquid server with candles, funding history, predicted fundings, recent trades, HIP-3 `dex` support, and public `0x` account state? See the companion server [`hyperliquid-api-mcp`](https://github.com/harbourlark/hyperliquid-api-mcp) ([Hyperliquid docs](https://docs.siebly.com/hyperliquid/)).

## Why use this server

- **Zero API keys required**: connects strictly to public market-data endpoints with no credentials or wallet private keys.
- **10 exchanges in parallel**: compares live quotes and L2 order book depth across Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken, and HTX in a single tool call.
- **Zero hardcoded API URLs**: every exchange request goes through its official typed Siebly SDK so base URLs, symbol formats, and response types stay maintained upstream.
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

Add the same `mcpServers` block as Claude Desktop to `~/.codeium/windsurf/mcp_config.json`.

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

## Example prompts

Once connected in Claude Desktop, Claude Code, Cursor, or VS Code, try prompts such as:

1. *"Compare live BTC bid/ask quotes and spreads across all 10 exchanges."*
2. *"Where is ETH L2 order book liquidity deepest within 10 bps for a $50,000 order?"*
3. *"Show me the top 10 Hyperliquid perpetual markets by 24-hour volume with their annualised funding rates and open interest."*
4. *"Check SOL quotes across Hyperliquid, Binance, OKX, and Coinbase and highlight the cross-exchange spread in bps."*
5. *"List all supported exchanges and their market formats."*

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

This server is strictly read-only and uses public market-data endpoints with no credentials.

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

`npm run smoke` runs [`examples/mcp-client-demo.mjs`](./examples/mcp-client-demo.mjs), which spawns `dist/index.js` over real MCP stdio JSON-RPC and verifies all 4 tools live against mainnet public endpoints (zero API keys).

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
