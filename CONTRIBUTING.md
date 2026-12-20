# Contributing

Contributions are welcome.

## Guidelines

1. Keep the server read-only and free of hardcoded exchange REST or WebSocket URLs. Always call the underlying Siebly TypeScript SDK methods directly.
2. Keep TypeScript strict and idiomatic, reusing exported SDK types without `as unknown as` casts.
3. Verify changes locally before opening a pull request:

```bash
npm install
npm run typecheck
npm run build
npm run smoke
```
