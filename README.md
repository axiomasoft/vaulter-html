# vaulter-html

Standalone module for preserving raw HTML source bytes (BOM, LF/CRLF/mixed line endings, trailing newline) and rendering an isolated static preview (`sandbox=""`, `no-referrer`) without mutating the original file.

## Layout

- `contracts/v1/source.schema.json` — envelope and static tree JSON Schema.
- `contracts/host/v1/module.json` — host capability manifest (`vaulter/html-source`, independent from `vaulter/html` exporter).
- `packages/source/` — TypeScript envelope parser/serializer and allowlist static tree sanitizer.
- `packages/vue/` — Vue 3 component (`HtmlSource.vue`) with three states: Source, Preview, Excluded.
- `packages/html/` — PHP host integration (`HtmlModule`, `HtmlServiceProvider`, `HtmlSourceFileHandler`).
- `tests/` — Vitest, Playwright, host contract, and Pest tests.

## Checks

```bash
node tests/consumer/host-contract.mjs
npm test
npx playwright test tests/consumer/preview.spec.ts
vendor/bin/pest packages/html/tests/Feature/HtmlSourceFileHandlerTest.php
```
