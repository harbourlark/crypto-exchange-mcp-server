# Changelog

All notable changes to `crypto-exchange-mcp-server` are documented here.

## 0.2.1 (2026-12-21)

- Added MCP read-only `ToolAnnotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) across all 9 tools.
- Added `glama.json`, minimal Node 20 Alpine `Dockerfile`, and `.dockerignore` for Glama container inspection and deployment readiness.
- Bumped reported MCP server version to 0.2.1.

## 0.2.0 (2026-12-21)

- Added `get_orderbook`: raw L2 bids and asks for one or more of the 10 exchanges.
- Added `get_klines`: normalised OHLCV candles (1m, 5m, 15m, 1h, 4h, 1d) across all 10 exchanges, spot by default with `market: "perp"` perpetual candles on Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin and Gate.io.
- Added `get_funding_rates`: live perpetual funding across all 10 exchanges, normalised to an 8 hour rate and annualised APR, with per-symbol cross-exchange APR spreads. Reads per-contract funding intervals on Bybit, OKX and KuCoin, and Coinbase perpetual-style futures.
- Added `get_open_interest`: live perpetual open interest across all 10 exchanges in base units and USD, converting contract or lot counts with the contract multiplier where needed.
- Added `preview_testnet_order`: opt-in dry-run order preview (requires `MCP_ENABLE_TESTNET_PREVIEW=true`) with a deterministic risk gate covering symbol allowlist, max notional, max market slippage and limit price deviation. It never submits orders.
- Added unit tests (`npm test`, Node.js built-in test runner) and extended the live stdio smoke check to all 9 tools.
- Reported server version is now read as 0.2.0.

## 0.1.1 (2026-12-21)

- Added Official MCP Registry metadata (`mcpName`, validated `server.json`, and GitHub Actions OIDC publish workflow).
- Expanded `README.md` with Claude Desktop, Claude Code, Cursor, VS Code, Windsurf, and MCP Inspector setup configs, complete 4-tool parameter reference, example prompts, 10-exchange SDK matrix, security guidance, and troubleshooting.
- Added runnable live stdio MCP client demo and smoke script (`examples/mcp-client-demo.mjs`, `npm run smoke`) plus copy-paste client config templates in `examples/`.
- Added `SECURITY.md`, `CONTRIBUTING.md`, and `CHANGELOG.md`.

## 0.1.0

- Initial release supporting all 10 active Siebly exchange SDKs (Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken, HTX) with `list_exchanges`, `get_cross_exchange_quotes`, `compare_orderbook_depth`, and `get_hyperliquid_perps`.
