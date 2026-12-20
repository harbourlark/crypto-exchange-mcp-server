# Security Policy

## Scope

`crypto-exchange-mcp-server` is a strictly read-only MCP server that queries public market-data endpoints across 10 crypto exchanges via official MIT-licensed Siebly TypeScript SDKs. It does not accept, store, or transmit exchange API keys, wallet private keys, or user credentials.

## If you extend this server with authenticated endpoints

- Store API keys strictly on the server side (never in client bundles or public config files).
- Configure **strict IP whitelists** on every exchange API key.
- Grant only the **minimum permissions** needed for your use case and leave withdrawal permissions disabled.
- On Hyperliquid, use a dedicated approved API/agent wallet rather than your main wallet private key.

## Reporting a vulnerability

If you discover a security issue in this repository, please open a private security advisory on GitHub or open an issue without disclosing exploit details publicly.
