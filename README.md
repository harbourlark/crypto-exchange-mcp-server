# crypto-exchange-mcp-server

A read-only Model Context Protocol (MCP) server in TypeScript for live crypto market data across 10 major exchanges: **Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken, and HTX**.

No API keys are required. All requests go through typed exchange SDKs with zero hardcoded API URLs.

## Tools

| Tool | Description |
| --- | --- |
| `list_exchanges` | Returns all 10 supported exchanges, market formats, and capabilities. |
| `get_cross_exchange_quotes` | Fetches live best bid, best ask, mid price, spread (bps), and cross-exchange dispersion in parallel. |
| `compare_orderbook_depth` | Measures L2 order book liquidity within a configurable bps band and estimates USD notional slippage across exchanges. |
| `get_hyperliquid_perps` | Returns live Hyperliquid perp mark/oracle/mid prices, 1h and annualised funding rates, open interest, and 24h volume. |

## Install from npm

Requires Node.js 20+. No clone needed: MCP clients can start the server with `npx`.

```bash
npx -y crypto-exchange-mcp-server
```

Paste this into Claude Desktop (`claude_desktop_config.json`) or Cursor (`.cursor/mcp.json`):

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

Or install it globally and point your client at the `crypto-exchange-mcp-server` command:

```bash
npm install -g crypto-exchange-mcp-server
```

## Quick start

```bash
npm install
npm run build
```

### Claude Desktop / Cursor MCP config

```json
{
  "mcpServers": {
    "crypto-exchange-mcp-server": {
      "command": "node",
      "args": ["/absolute/path/to/crypto-exchange-mcp-server/dist/index.js"]
    }
  }
}
```

## Security note

This server is strictly read-only and uses public market-data endpoints with no credentials. If you fork it to add authenticated account or order-routing tools, restrict your exchange API keys with strict IP whitelists and grant only the minimum permissions required for the capabilities you need.

## Exchange SDKs used

All 10 exchange SDKs are MIT-licensed TypeScript packages from [Siebly](https://siebly.com) ([docs](https://docs.siebly.com/)).

- Hyperliquid: [`@siebly/hyperliquid-api`](https://github.com/sieblyio/hyperliquid-api) ([docs](https://docs.siebly.com/hyperliquid/))
- Binance: [`binance`](https://github.com/sieblyio/binance)
- Bybit: [`bybit-api`](https://github.com/sieblyio/bybit-api)
- OKX: [`okx-api`](https://github.com/sieblyio/okx-api)
- Bitget: [`bitget-api`](https://github.com/sieblyio/bitget-api)
- KuCoin: [`kucoin-api`](https://github.com/sieblyio/kucoin-api)
- Gate.io: [`gateio-api`](https://github.com/sieblyio/gateio-api)
- Coinbase: [`coinbase-api`](https://github.com/sieblyio/coinbase-api)
- Kraken: [`@siebly/kraken-api`](https://github.com/sieblyio/kraken-api)
- HTX: [`@siebly/htx-api`](https://github.com/sieblyio/htx-api)

## Licence

MIT
