# Changelog

All notable changes to `crypto-exchange-mcp-server` are documented here.

## Unreleased

- Added the `get_adx` tool to screen multiple assets by ADX trend strength and direction across all 10 exchanges.
- Added the `get_market_structure` tool to detect BOS, CHoCH and liquidity sweeps across all 10 exchanges and multiple timeframes.

- Added the `get_liquidation_heatmap` tool for recorded long and short liquidations by time and price from Hyperliquid, Binance, Bybit, OKX, Bitget, Gate.io and HTX.

- Added the `get_liquidity_heatmap` tool for cumulative depth charts and changes in order book liquidity across all 10 exchanges.

- Added the `get_support_resistance` tool for support and resistance zones, breakouts, retests and classic pivot points across all 10 exchanges.

- Added the `get_trend_lines` tool for rising and falling trend lines, channels, breakouts and retests across all 10 exchanges.

- Added the `get_head_and_shoulders` tool for head and shoulders and inverse patterns, neckline breakouts and retests across all 10 exchanges.

- Added the `get_fair_value_gaps` tool for bullish and bearish fair value gaps, fills and inverse fair value gaps across all 10 exchanges.

- Added the `get_order_blocks` tool for bullish and bearish order blocks, retests and breaker blocks across all 10 exchanges.

- Added the `get_macd` tool for MACD crossovers, histograms and divergence across all 10 exchanges.

- Added the `get_golden_cross` tool to detect golden crosses and death crosses between moving averages across all 10 exchanges.

- Added the `get_rsi_divergence` tool to detect regular and hidden bullish and bearish RSI divergence across all 10 exchanges.

- Added the `get_vwap` tool to compare daily, weekly, monthly, anchored and rolling VWAP, bands and crossovers across all 10 exchanges.

- Added the `get_ichimoku_cloud` tool to compare Ichimoku Cloud indicators, crosses and cloud twists across all 10 exchanges.

- Added the `estimate_split_order` tool to estimate dry-run buy and sell orders split across live order books on all 10 exchanges, with limit prices and per-exchange allocation caps.

- Added the `screen_crypto_markets` tool to scan whole markets, rank gainers and losers, measure market breadth and compare scans across all 10 exchanges.

- Added the `compare_cross_exchange_history` tool to compare historical closing prices and candle completeness across all 10 exchanges.

- Added the `get_correlations` tool for correlation matrices, benchmark beta and rolling correlations across all 10 exchanges.

- Added the `get_candlestick_patterns` tool to detect candlestick patterns and support and resistance levels across all 10 exchanges.

- Added the `export_market_spreadsheet` tool to export candles, funding rates and open interest across all 10 exchanges as an Excel workbook.

- Added the `get_exchange_status` tool to check API availability, latency, clock offsets and reported maintenance across all 10 exchanges.

- Added the `get_volume_profile` tool for estimated volume profiles, point of control, value areas and VWAP across all 10 exchanges.

- Added the `compare_asset_performance` tool to compare returns, volatility, drawdowns, correlation and beta across multiple assets and all 10 exchanges.

- Added the `find_trading_pairs` tool to discover trading pairs and order rules across all 10 exchanges, including Hyperliquid HIP-3 markets.

- Added three read-only options tools: get_options_expiries, get_options_chain and compare_options, covering Bybit, OKX and Gate.io, plus examples/options.ts.
- Restored characters in README.md that had been replaced by placeholder text.

- Added the `get_technical_indicators` tool across all 10 exchanges and up to three timeframes: SMA, EMA, RSI, MACD, Bollinger Bands, ATR, volatility and price and volume summaries, plus `examples/technical-indicators.ts`.
- Added the get_recent_trades tool across all 10 exchanges, with taker side normalisation, side and minimum notional filters, volume summaries and VWAP, plus examples/recent-trades.ts.
- Hyperliquid symbols are resolved with the Siebly SDK `resolveAsset()` helper: mixed-case perpetuals such as `kPEPE`, spot pairs such as `PURR/USDC`, `HYPE/USDC` and `@107`, and HIP-3 builder DEX markets such as `xyz:TSLA`. Spot pairs previously read the perpetual book of the same name.
- `get_hyperliquid_perps`, `get_funding_rates` and `get_open_interest` include HIP-3 builder DEX markets and leave out delisted markets. `get_hyperliquid_perps` reports `spotCoins` and `unknownCoins` for requested coins.
- `get_klines` serves Hyperliquid spot candles for spot pairs.
- HIP-3 and spot index symbols sent to the other nine exchanges return a clear Hyperliquid-only message.
- Unknown Hyperliquid symbols no longer include the SDK `refreshAssetMetadata()` hint, and delisted markets with an empty book are reported as empty.
- `preview_testnet_order` prices the resolved Hyperliquid market and adds a `book_not_crossed` risk check.
- Added `examples/hyperliquid-symbols.ts`, `tsconfig.examples.json` and `npm run typecheck:examples`.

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
