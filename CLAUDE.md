# roon-extension-bandcamp

- TypeScript, Node 20+, ESM. Strict mode on.
- All Bandcamp access goes through src/bandcamp/ — no fetch() to *.bandcamp.com anywhere else.
- All Roon access goes through src/roon/ — extension code never touches the websocket directly.
- Run `npm test` (Vitest) before declaring any task done. Integration tests (`npm run test:integration`) require env ROON_CORE_PRESENT=1 and are skipped otherwise. Contract tests (`npm run test:contract`) hit live bandcamp.com and require BANDCAMP_LIVE=1.
- Secrets/state: config/state.json (gitignored). Never log tokens or cookies; the logger redacts fields named cookie|token|session.
- Structured JSON logging via pino to stdout (journald under systemd → shipped to OpenObserve).
- The Roon API is undocumented beyond the SDK source. When behavior is unclear, read `node_modules/node-roon-api*/lib.js` directly rather than guessing. Findings go in `docs/protocol-notes.md`.
- Bandcamp has no public API — everything is scraping + private endpoints. Expect breakage; keep it isolated in src/bandcamp/ behind zod-validated schemas that fail loudly (SchemaDrift error) on drift.
- Deployment target is a Linux host running Roon Server (systemd service). Development happens cross-platform; nothing in src/ may depend on Windows- or Linux-only behavior.
