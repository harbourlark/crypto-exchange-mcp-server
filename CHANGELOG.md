# Changelog

All notable changes to `crypto-exchange-mcp-server` are documented here.

## 0.1.1 (2026-12-21)

- Added Official MCP Registry metadata (`mcpName`, validated `server.json`, and GitHub Actions OIDC publish workflow).
- Expanded `README.md` with Claude Desktop, Claude Code, Cursor, VS Code, Windsurf, and MCP Inspector setup configs, complete 4-tool parameter reference, example prompts, 10-exchange SDK matrix, security guidance, and troubleshooting.
- Added runnable live stdio MCP client demo and smoke script (`examples/mcp-client-demo.mjs`, `npm run smoke`) plus copy-paste client config templates in `examples/`.
- Added `SECURITY.md`, `CONTRIBUTING.md`, and `CHANGELOG.md`.

## 0.1.0

- Initial release supporting all 10 active Siebly exchange SDKs (Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken, HTX) with `list_exchanges`, `get_cross_exchange_quotes`, `compare_orderbook_depth`, and `get_hyperliquid_perps`.
