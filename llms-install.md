# Installing crypto-exchange-mcp-server

This guide is written for AI coding agents (Cline, Cursor, Claude Code, Windsurf, VS Code Copilot) setting up the **Crypto Exchange MCP Server** (`crypto-exchange-mcp-server`) covering 10 exchanges.

- Repository: https://github.com/harbourlark/crypto-exchange-mcp-server
- npm package: `crypto-exchange-mcp-server` (Official MCP Registry: `io.github.harbourlark/crypto-exchange-mcp-server`)
- Powered by all 10 active [Siebly](https://siebly.io) TypeScript SDKs ([docs.siebly.com](https://docs.siebly.com/) | [siebly.com](https://siebly.com)):
  - `@siebly/hyperliquid-api` ([Hyperliquid docs](https://docs.siebly.com/hyperliquid/))
  - `binance`
  - `bybit-api`
  - `okx-api`
  - `bitget-api`
  - `kucoin-api`
  - `gateio-api`
  - `coinbase-api`
  - `@siebly/kraken-api`
  - `@siebly/htx-api`

## Prerequisites

- Node.js 20.0.0 or newer (`node -v`).
- No API keys, private keys, or secrets are required. All exchange queries use public market-data endpoints through the official Siebly SDKs.

## Recommended installation (npx, no local clone needed)

Add the following entry to the user's MCP client configuration file (for example Cline's `cline_mcp_settings.json`, Claude Desktop's `claude_desktop_config.json`, Cursor's `.cursor/mcp.json`, or Windsurf's `mcp_config.json`):

```json
{
  "mcpServers": {
    "crypto-exchange": {
      "command": "npx",
      "args": ["-y", "crypto-exchange-mcp-server"]
    }
  }
}
```

### Optional: enable dry-run risk-gate order preview

`preview_testnet_order` is disabled by default. To enable the read-only deterministic risk-gate preview (which never submits any order and holds no API keys), set `MCP_ENABLE_TESTNET_PREVIEW=true`:

```json
{
  "mcpServers": {
    "crypto-exchange": {
      "command": "npx",
      "args": ["-y", "crypto-exchange-mcp-server"],
      "env": {
        "MCP_ENABLE_TESTNET_PREVIEW": "true"
      }
    }
  }
}
```

## Alternative: local source installation

```bash
git clone https://github.com/harbourlark/crypto-exchange-mcp-server.git
cd crypto-exchange-mcp-server
npm install
npm run build
```

Then configure the MCP client with:

```json
{
  "mcpServers": {
    "crypto-exchange": {
      "command": "node",
      "args": ["/absolute/path/to/crypto-exchange-mcp-server/dist/index.js"]
    }
  }
}
```

## Available tools (13 default read-only tools + 1 opt-in preview)

1. `list_exchanges` (returns all 10 supported exchanges and their Siebly SDK packages)
2. `get_cross_exchange_quotes` (live quotes and spread dispersion across up to 10 exchanges)
3. `compare_orderbook_depth` (parallel L2 bid/ask depth comparison across exchanges)
4. `get_hyperliquid_perps` (Hyperliquid perpetual metadata, mark/oracle prices, funding, open interest, volume)
5. `get_orderbook` (single-exchange L2 order book snapshot)
6. `get_klines` (OHLCV candles for a given exchange and symbol)
7. `get_funding_rates` (normalised perpetual funding rates across venues)
8. `get_open_interest` (perpetual open interest in base units and USD)
9. `get_recent_trades` (recent public trades with normalised taker sides, volume summaries and VWAP)
10. `get_technical_indicators` (technical indicators across exchanges and up to three timeframes)
11. `preview_testnet_order` (opt-in dry-run risk gate, enabled only with `MCP_ENABLE_TESTNET_PREVIEW=true`)
12. `get_options_expiries` (options expiries, implied volatility and put/call open interest on Bybit, OKX and Gate.io)
13. `get_options_chain` (option quotes, contract sizes, implied volatility, Greeks and open interest)
14. `compare_options` (matching options compared across Bybit, OKX and Gate.io)
15. `find_trading_pairs` (trading pairs and order rules across all 10 exchanges)

## Verification

1. Call `list_exchanges` and confirm all 10 exchanges are returned.
2. Call `get_cross_exchange_quotes` with `{ "symbol": "BTC" }` to verify live public market data across venues.
3. For local clones, run `npm run typecheck && npm run smoke`.

## Security note

This server is strictly read-only and requires no credentials. If you extend it to call authenticated exchange endpoints, always use strict IP whitelists on your exchange API keys and grant only the minimum permissions needed for the required capabilities (never enable withdrawals).

## Dedicated Hyperliquid companion

For deeper Hyperliquid tooling (funding history, predicted fundings, recent trades, HIP-3 `dex` support, and public `0x` account lookups), install [`hyperliquid-api-mcp`](https://github.com/harbourlark/hyperliquid-api-mcp).
