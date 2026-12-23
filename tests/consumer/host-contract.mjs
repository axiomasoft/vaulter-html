import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');

const manifestPath = path.join(root, 'contracts/host/v1/module.json');
const schemaPath = path.join(root, 'contracts/v1/source.schema.json');

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));

// 1. Separate module key from Documents exporter `vaulter/html`.
assert.equal(manifest.id, 'vaulter/html-source');
assert.equal(manifest.separateFrom, 'vaulter/html');
assert.equal(manifest.exporterKeyCollision, false);
assert.deepEqual(manifest.mimeTypes, ['text/html']);

// 2. Minimal required ports and no inline MIME expansion in Drive.
assert.equal(manifest.capabilities.inlineMimeExpansion, false);
assert.deepEqual(manifest.ports.required, ['byteReader', 'authorization']);
assert.ok(Array.isArray(manifest.ports.optional));

// 3. Isolation guarantees.
assert.equal(manifest.isolation.sandbox, '');
assert.equal(manifest.isolation.referrerPolicy, 'no-referrer');
assert.equal(manifest.isolation.allowScripts, false);
assert.equal(manifest.isolation.allowForms, false);
assert.equal(manifest.isolation.allowNetwork, false);
assert.equal(manifest.isolation.allowIpc, false);
assert.equal(manifest.isolation.fallbackMode, 'text-only');

// 4. Budget parity between manifest and schema.
assert.equal(manifest.budgets.maxBytes, schema.properties.budgets.properties.maxBytes.default);
assert.equal(manifest.budgets.maxNodes, schema.properties.budgets.properties.maxNodes.default);
assert.equal(manifest.budgets.maxDepth, schema.properties.budgets.properties.maxDepth.default);

console.log('host-contract: OK');
