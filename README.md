# vaulter-html

Canonical Vaulter Office module for lossless HTML & Markdown source editing, sandboxed static preview (`sandbox=""`, `no-referrer`), atomic UTF-8 byte patching, conditional three-way merge, content-addressed asset manifest pinning, workspace-isolated Markdown backlinks, AI section/citation reading, and managed TipTap conversion.

## Architecture

- `packages/html/` — Canonical Laravel 13 / Packman PHP 8.5 package (`axiomasoft/vaulter-html`):
  - `VaulterHtmlServiceProvider`, `HtmlModule`, `HtmlBindings`
  - Document types: `vaulter/html` (`HtmlDocumentType`), `vaulter/markdown-source` (`MarkdownSourceDocumentType`)
  - Drive file handlers: `vaulter/html-source` (`HtmlSourceFileHandler`), `vaulter/markdown-source` (`MarkdownSourceFileHandler`)
  - Transactional operations (`VaulterDatabase::transaction()`): `PinManifest` (with `vaulter-media` `BlobPins`), `ApplySourceMerge`, `HtmlSourceOperations`, `MarkdownLinks`, `HtmlSectionSourceProvider` (`vaulter-ai-html` contract), `MarkdownToManagedConverter`
  - Authenticated HTTP v1 API (`/api/vaulter-html/v1/documents/{node}/*`) with strong ETag (`If-Match` / `X-Vaulter-If-Match`), SHA-256 payload-digest idempotency, post-read ACL re-checks, and RFC 9457 `application/problem+json`
  - Schema (`v_html_document_heads`, `v_html_asset_manifests`, `v_html_asset_pins`, `v_html_merge_operations`, `v_markdown_links`, `v_markdown_link_cursors`) for PostgreSQL 18+ and SQLite with zero unindexed foreign keys
- `packages/source/` (`@vaulter/html-source`) — Browser-safe `parse5` HTML5 static sanitizer, O(N) byte parse map, atomic patcher, selection guard, and MG06 3-way merge engine.
- `packages/markdown/` (`@vaulter/markdown-source`) — Lossless Markdown source map, block splicer, wiki-link/tag extractor, and Markdown-to-TipTap ProseMirror JSON converter.
- `packages/assets/` (`@vaulter/html-assets`) — Browser-safe pure-TS SHA-256 asset manifest validator, 3-way manifest merge, and save-as rollback/reconciliation lifecycle.
- `packages/export/` (`@vaulter/html-export`) — `parse5`-based single-file HTML exporter with strict URL scheme allowlist and semantic DOCX IR builder.
- `packages/vue/` (`@vaulter/html-vue`) — Interactive Vue 3 components (`HtmlSource.vue`, `MarkdownSource.vue`, `SourceDiff.vue`, `Backlinks.vue`), `./style.css`, and typed `createHtmlClient`.
- `contracts/` — `@vaulter/host` module manifest (`contracts/host/v1/module.json`), capabilities (`contracts/v1/capabilities.json`), source & patch schemas, MG06 merge vectors, and OpenAPI 3.1 HTTP v1 spec (`contracts/http-v1.yaml`).

## Local Verification

```bash
# PHP quality & tests (SQLite + PostgreSQL 18.7)
composer validate --no-check-publish --no-check-version --strict --no-interaction
composer lint:check
composer analyse
composer refactor:check
composer test
composer test:types

# PostgreSQL migrations, FK index audit, and tests
DB_CONNECTION=pgsql DB_HOST=127.0.0.1 DB_PORT=5432 DB_DATABASE=vaulter_html_test DB_USERNAME=vaulter DB_PASSWORD=vaulter php scripts/ci/migrate.php
PGHOST=127.0.0.1 PGPORT=5432 PGUSER=vaulter PGPASSWORD=vaulter PGDATABASE=vaulter_html_test psql -v ON_ERROR_STOP=1 -f scripts/ci/unindexed-fks.sql
DB_CONNECTION=pgsql DB_HOST=127.0.0.1 DB_PORT=5432 DB_DATABASE=vaulter_html_test DB_USERNAME=vaulter DB_PASSWORD=vaulter composer test

# Node 26 workspaces
npm run typecheck
npm test
npm run test:contract
npm run build

# Stop-cranes
python3 scripts/ci/engineering-rails.py --root . && python3 scripts/ci/engineering-rails.py --self-test
```
