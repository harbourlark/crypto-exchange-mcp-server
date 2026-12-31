# Crypto Exchange MCP Server Extension

This Gemini CLI extension connects the `crypto-exchange` MCP server (`crypto-exchange-mcp-server@0.2.1`), a read-only TypeScript MCP server built on all 10 active Siebly exchange SDKs:

- `@siebly/hyperliquid-api` (Hyperliquid)
- `binance` (Binance)
- `bybit-api` (Bybit)
- `okx-api` (OKX)
- `bitget-api` (Bitget)
- `kucoin-api` (KuCoin)
- `gateio-api` (Gate.io)
- `coinbase-api` (Coinbase)
- `@siebly/kraken-api` (Kraken)
- `@siebly/htx-api` (HTX)

## Capabilities

- Cross-exchange quotes and spread dispersion (`get_cross_exchange_quotes`)
- L2 order book snapshots and depth comparison (`get_orderbook`, `compare_orderbook_depth`)
- Technical indicators across multiple timeframes (`get_technical_indicators`)
- OHLCV candles, normalised perpetual funding rates, open interest, and Hyperliquid perpetual snapshots
- Opt-in dry-run order preview with a deterministic risk gate (`preview_testnet_order`)

- Options expiries, chains and cross-exchange comparisons on Bybit, OKX and Gate.io (`get_options_expiries`, `get_options_chain`, `compare_options`)

- Trading pair discovery and order rules across all 10 exchanges (`find_trading_pairs`)

## Safety

- Strictly read-only public market data by default. No live order submission.
- If you extend an application with authenticated order endpoints using the underlying Siebly SDKs, keep API keys server-side with strict IP whitelists and minimum required permissions.

## Documentation

- Hyperliquid docs: https://docs.siebly.com/hyperliquid/
- Full Siebly SDK docs: https://docs.siebly.com/
- Siebly: https://siebly.com
