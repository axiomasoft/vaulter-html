import { describe, expect, it } from 'vitest';
import {
  buildMarkdownSourceMap,
  inspectManagedConversion,
  roundTripBytes,
  spliceBlock,
  tokenizeBoundedBlock,
} from '../../packages/markdown/src/index.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

describe('markdown source map and byte-preserving splice', () => {
  const sample = [
    '\uFEFF---\r\n',
    'title: Spec\r\n',
    '---\r\n',
    '\n',
    '# Heading\r\n',
    '- outer item   \n',
    '  - nested one\r\n',
    '  - nested two\n',
    '\n',
    '| A | B |\n',
    '| --- | --- |\n',
    '| 1 | 2 |\n',
    '\n',
    '$$\n',
    'E = mc^2\n',
    '$$\n',
    '\n',
    '```mermaid\n',
    'graph TD;\n',
    '  A-->B;\n',
    '```\n',
    '\n',
    '<div class="raw">keep</div>\n',
    '\n',
    '[ref]: https://example.com\n',
    '![img](pic.png)\n',
  ].join('');

  it('round-trips untouched bytes identically including BOM, blank lines, trailing spaces, and mixed EOLs', () => {
    const bytes = encoder.encode(sample);
    const out = roundTripBytes(bytes);

    expect(out).toEqual(bytes);
    expect(decoder.decode(out)).toBe(sample);
  });

  it('maps YAML frontmatter (aiAllowed: false), nested list, table, math, diagram, raw HTML, and link definition', () => {
    const bytes = encoder.encode(sample);
    const map = buildMarkdownSourceMap(bytes);

    expect(map.hasBom).toBe(true);
    expect(map.bomBytes).toBe(3);

    const kinds = map.blocks.map((b) => b.kind);
    expect(kinds).toContain('frontmatter');
    expect(kinds).toContain('heading');
    expect(kinds).toContain('list-item');
    expect(kinds).toContain('table');
    expect(kinds).toContain('math-block');
    expect(kinds).toContain('code-fence');
    expect(kinds).toContain('raw-html');
    expect(kinds).toContain('link-definition');

    const frontmatter = map.blocks.find((b) => b.kind === 'frontmatter');
    expect(frontmatter?.aiAllowed).toBe(false);
    expect(frontmatter?.opaque).toBe(true);

    const diagram = map.blocks.find((b) => b.kind === 'code-fence' && b.language === 'mermaid');
    expect(diagram?.opaque).toBe(true);
  });

  it('splices one nested list item while keeping all untouched bytes identical', () => {
    const bytes = encoder.encode(sample);
    const map = buildMarkdownSourceMap(bytes);
    const nestedIndex = map.blocks.findIndex(
      (b) => b.kind === 'list-item' && b.indent === 2 && decoder.decode(bytes.subarray(b.startByte, b.endByte)).includes('nested one'),
    );
    expect(nestedIndex).toBeGreaterThan(-1);

    const target = map.blocks[nestedIndex];
    const result = spliceBlock(bytes, map, nestedIndex, '  - nested UPDATED\r\n');

    expect(result.ok).toBe(true);
    expect(result.fallback).toBe('none');
    expect(result.bytes.subarray(0, target.startByte)).toEqual(bytes.subarray(0, target.startByte));
    expect(result.bytes.subarray(result.changedRange!.endByte)).toEqual(bytes.subarray(target.endByte));
  });

  it('falls back to text-only when source map is stale', () => {
    const bytes = encoder.encode(sample);
    const map = buildMarkdownSourceMap(bytes);
    const mutated = encoder.encode(sample + '\n');

    const result = spliceBlock(mutated, map, 1, 'x');
    expect(result.ok).toBe(false);
    expect(result.fallback).toBe('text-only');
    expect(result.bytes).toBe(mutated);
  });

  it('bounds tokenizer to current block budget', () => {
    expect(tokenizeBoundedBlock('short line', 64).withinBudget).toBe(true);
    expect(tokenizeBoundedBlock('a'.repeat(128), 64).withinBudget).toBe(false);
  });

  it('reports losses and keeps managed document count unchanged until confirmed', () => {
    const bytes = encoder.encode(sample);
    const map = buildMarkdownSourceMap(bytes);

    const pending = inspectManagedConversion(map, {
      confirmed: false,
      sourceRevision: 'rev-1',
      existingManagedCount: 3,
      sourceText: sample,
    });
    expect(pending.status).toBe('confirmation-required');
    expect(pending.managedDocumentCreated).toBe(false);
    expect(pending.managedDocumentCount).toBe(3);
    expect(pending.hubProjection).toBeNull();
    const lossKinds = pending.losses.map((l) => l.kind);
    expect(lossKinds).toContain('table');
    expect(lossKinds).toContain('math-block');
    expect(lossKinds).toContain('diagram');
    expect(lossKinds).toContain('raw-html');
    expect(lossKinds).toContain('frontmatter');
    expect(lossKinds).toContain('image');

    const confirmed = inspectManagedConversion(map, {
      confirmed: true,
      sourceRevision: 'rev-1',
      existingManagedCount: 3,
      sourceText: sample,
    });
    expect(confirmed.status).toBe('ready');
    expect(confirmed.managedDocumentCreated).toBe(true);
    expect(confirmed.managedDocumentCount).toBe(4);
    expect(confirmed.hubProjection?.schema).toBe('vaulter/tiptap');
    expect(confirmed.hubProjection?.sourceRevision).toBe('rev-1');
  });
});
