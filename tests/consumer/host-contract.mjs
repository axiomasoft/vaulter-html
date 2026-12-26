import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');

const manifestPath = path.join(root, 'contracts/host/v1/module.json');
const capabilitiesPath = path.join(root, 'contracts/v1/capabilities.json');
const schemaPath = path.join(root, 'contracts/v1/source.schema.json');
const openapiPath = path.join(root, 'contracts/http-v1.yaml');

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const capabilities = JSON.parse(fs.readFileSync(capabilitiesPath, 'utf8'));
const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
const openapi = fs.readFileSync(openapiPath, 'utf8');

// 1. Strict @vaulter/host validateModuleManifest rules (exact key set, no unknown/forbidden keys).
const ALLOWED_MANIFEST_KEYS = new Set([
  'id',
  'version',
  'hostProtocolMajor',
  'dependencies',
  'handlers',
  'capabilities',
  'title',
]);
const FORBIDDEN_CODE_KEYS = new Set([
  'script',
  'code',
  'eval',
  'moduleUrl',
  'remoteEntry',
  'cdnUrl',
  'importUrl',
  'loaderUrl',
  'function',
  'html',
]);
const MODULE_ID_RE = /^[a-z0-9][a-z0-9._/-]*$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

for (const key of Object.keys(manifest)) {
  assert.ok(!FORBIDDEN_CODE_KEYS.has(key), `Forbidden key "${key}" in host module.json`);
  assert.ok(ALLOWED_MANIFEST_KEYS.has(key), `Unknown key "${key}" in host module.json`);
}
assert.match(manifest.id, MODULE_ID_RE);
assert.equal(manifest.id, 'vaulter/html-source');
assert.match(manifest.version, SEMVER_RE);
assert.equal(manifest.hostProtocolMajor, 1);
assert.ok(Array.isArray(manifest.dependencies) && manifest.dependencies.length >= 4);
assert.deepEqual(manifest.handlers, ['vaulter/html-source', 'vaulter/markdown-source']);
assert.ok(Array.isArray(manifest.capabilities) && manifest.capabilities.every((c) => typeof c === 'string' && c.length > 0));
assert.equal(typeof manifest.title, 'string');

// Verify directly against sibling vaulter/packages/host/src/manifest.ts when present.
const siblingHostManifest = path.resolve(root, '../vaulter/packages/host/src/manifest.ts');
if (fs.existsSync(siblingHostManifest)) {
  const hostMod = await import(pathToFileURL(siblingHostManifest).href);
  const result = hostMod.validateModuleManifest(manifest);
  assert.equal(
    result.valid,
    true,
    `Sibling @vaulter/host validateModuleManifest failed: ${JSON.stringify(result.errors)}`,
  );
}

// 2. Extended capabilities & isolation metadata parity.
assert.equal(capabilities.moduleId, 'vaulter/html-source');
assert.equal(capabilities.markdownModuleId, 'vaulter/markdown-source');
assert.equal(capabilities.separateFrom.html, 'vaulter/html');
assert.equal(capabilities.separateFrom.markdown, 'vaulter/markdown');
assert.equal(capabilities.exporterKeyCollision, false);
assert.deepEqual(capabilities.mimeTypes.html, ['text/html']);
assert.deepEqual(capabilities.mimeTypes.markdown, ['text/markdown']);
assert.equal(capabilities.capabilities.inlineMimeExpansion, false);
assert.deepEqual(capabilities.ports.required, ['byteReader', 'authorization']);
assert.ok(Array.isArray(capabilities.ports.optional));

// 3. Isolation guarantees.
assert.equal(capabilities.isolation.sandbox, '');
assert.equal(capabilities.isolation.referrerPolicy, 'no-referrer');
assert.equal(capabilities.isolation.allowScripts, false);
assert.equal(capabilities.isolation.allowForms, false);
assert.equal(capabilities.isolation.allowNetwork, false);
assert.equal(capabilities.isolation.allowIpc, false);
assert.equal(capabilities.isolation.fallbackMode, 'text-only');

// 4. Budget parity between capabilities and source schema.
assert.equal(capabilities.budgets.maxBytes, schema.properties.budgets.properties.maxBytes.default);
assert.equal(capabilities.budgets.maxNodes, schema.properties.budgets.properties.maxNodes.default);
assert.equal(capabilities.budgets.maxDepth, schema.properties.budgets.properties.maxDepth.default);

// 5. OpenAPI HTTP v1 contract covers all required endpoints.
for (const endpoint of [
  '/documents/{node}/source:',
  '/documents/{node}/patches:',
  '/documents/{node}/merge:',
  '/documents/{node}/assets/manifest:',
  '/documents/{node}/backlinks:',
  '/documents/{node}/convert-managed:',
  'application/problem+json',
  'X-Vaulter-If-Match',
]) {
  assert.ok(openapi.includes(endpoint), `contracts/http-v1.yaml missing "${endpoint}"`);
}

console.log('host-contract: OK');
