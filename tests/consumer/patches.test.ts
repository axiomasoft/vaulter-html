import { describe, expect, it } from 'vitest';
import {
  applyPatches,
  buildParseMap,
  byteToUtf16Offset,
  compileOps,
  findSnippet,
  invertPatches,
  utf16ToByteOffset,
  validatePatchSet,
  type PatchSet,
} from '../../packages/source/src/index.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

describe('patches and byte boundaries (HT02)', () => {
  it('replaces Cyrillic word using exact UTF-8 byte offsets and inverts back', () => {
    const source = '<p>Цена</p>';
    const patchSet: PatchSet = {
      workspaceId: 'ws-1',
      resourceId: 'r-17',
      baseRevision: 'rev-42',
      operationId: 'op-15',
      bufferVersion: 4,
      patches: [{ from: 3, to: 11, expected: 'Цена', text: 'Сумма' }],
    };

    const applied = applyPatches(source, patchSet, { baseRevision: 'rev-42', bufferVersion: 4 });
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;

    expect(decoder.decode(applied.bytes)).toBe('<p>Сумма</p>');

    const undoSet = invertPatches(patchSet, applied.inversePatches, applied.nextBufferVersion);
    const undone = applyPatches(applied.bytes, undoSet, {
      baseRevision: 'rev-42',
      bufferVersion: applied.nextBufferVersion,
    });
    expect(undone.ok).toBe(true);
    if (!undone.ok) return;

    expect(undone.bytes).toEqual(encoder.encode(source));
  });

  it('restores file with emoji at line start and CRLF after multi-patch edit', () => {
    const source = '🚀<p>Цена</p>\r\n<p>Итого</p>\r\n';
    const firstFrom = utf16ToByteOffset(source, source.indexOf('Цена'));
    const firstTo = firstFrom + encoder.encode('Цена').byteLength;
    const secondFrom = utf16ToByteOffset(source, source.indexOf('Итого'));
    const secondTo = secondFrom + encoder.encode('Итого').byteLength;

    const patchSet: PatchSet = {
      workspaceId: 'ws-1',
      resourceId: 'r-1',
      baseRevision: 'rev-1',
      operationId: 'op-emoji',
      bufferVersion: 1,
      patches: [
        { from: firstFrom, to: firstTo, expected: 'Цена', text: 'Стоимость' },
        { from: secondFrom, to: secondTo, expected: 'Итого', text: 'Всего' },
      ],
    };

    const applied = applyPatches(source, patchSet, { baseRevision: 'rev-1', bufferVersion: 1 });
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(decoder.decode(applied.bytes)).toBe('🚀<p>Стоимость</p>\r\n<p>Всего</p>\r\n');

    const undoSet = invertPatches(patchSet, applied.inversePatches, applied.nextBufferVersion);
    const undone = applyPatches(applied.bytes, undoSet, {
      baseRevision: 'rev-1',
      bufferVersion: applied.nextBufferVersion,
    });
    expect(undone.ok).toBe(true);
    if (!undone.ok) return;
    expect(undone.bytes).toEqual(encoder.encode(source));

    expect(byteToUtf16Offset(source, firstFrom)).toBe(source.indexOf('Цена'));
  });

  it('rejects splitting UTF-8 characters, HTML entities, and CRLF pairs', () => {
    const source = '<p>A &amp; B</p>\r\n<p>Цена</p>';
    const ampByte = utf16ToByteOffset(source, source.indexOf('&amp;'));
    const crByte = utf16ToByteOffset(source, source.indexOf('\r\n'));
    const cyrByte = utf16ToByteOffset(source, source.indexOf('Цена'));

    const entityRes = validatePatchSet(
      source,
      {
        workspaceId: 'ws-1',
        resourceId: 'r-1',
        baseRevision: 'rev-1',
        operationId: 'op-bad-entity',
        bufferVersion: 0,
        patches: [{ from: ampByte + 1, to: ampByte + 4, expected: 'amp', text: 'lt' }],
      },
      { baseRevision: 'rev-1', bufferVersion: 0 },
    );
    expect(entityRes.ok).toBe(false);
    if (!entityRes.ok) {
      expect(entityRes.error.code).toBe('invalid_boundary');
      expect(entityRes.error.commandIndex).toBe(0);
    }

    const crlfRes = validatePatchSet(
      source,
      {
        workspaceId: 'ws-1',
        resourceId: 'r-1',
        baseRevision: 'rev-1',
        operationId: 'op-bad-crlf',
        bufferVersion: 0,
        patches: [{ from: crByte, to: crByte + 1, expected: '\r', text: '' }],
      },
      { baseRevision: 'rev-1', bufferVersion: 0 },
    );
    expect(crlfRes.ok).toBe(false);
    if (!crlfRes.ok) {
      expect(crlfRes.error.code).toBe('invalid_boundary');
    }

    const utf8Res = validatePatchSet(
      source,
      {
        workspaceId: 'ws-1',
        resourceId: 'r-1',
        baseRevision: 'rev-1',
        operationId: 'op-bad-utf8',
        bufferVersion: 0,
        patches: [{ from: cyrByte + 1, to: cyrByte + 2, expected: '', text: '' }],
      },
      { baseRevision: 'rev-1', bufferVersion: 0 },
    );
    expect(utf8Res.ok).toBe(false);
    if (!utf8Res.ok) {
      expect(utf8Res.error.code).toBe('invalid_boundary');
    }
  });

  it('checks baseRevision and bufferVersion before selecting targets', () => {
    const source = '<p>Цена</p>';
    const staleRev = validatePatchSet(
      source,
      {
        workspaceId: 'ws-1',
        resourceId: 'r-1',
        baseRevision: 'rev-old',
        operationId: 'op-stale',
        bufferVersion: 1,
        patches: [{ from: 999, to: 1000, expected: 'x', text: 'y' }],
      },
      { baseRevision: 'rev-new', bufferVersion: 1 },
    );
    expect(staleRev.ok).toBe(false);
    if (!staleRev.ok) expect(staleRev.error.code).toBe('stale_revision');

    const staleBuf = validatePatchSet(
      source,
      {
        workspaceId: 'ws-1',
        resourceId: 'r-1',
        baseRevision: 'rev-new',
        operationId: 'op-stale-buf',
        bufferVersion: 1,
        patches: [{ from: 999, to: 1000, expected: 'x', text: 'y' }],
      },
      { baseRevision: 'rev-new', bufferVersion: 2 },
    );
    expect(staleBuf.ok).toBe(false);
    if (!staleBuf.ok) expect(staleBuf.error.code).toBe('stale_buffer');
  });

  it('applies zero partial edits when the last patch conflicts', () => {
    const source = '<p>Один</p><p>Два</p>';
    const oneFrom = utf16ToByteOffset(source, source.indexOf('Один'));
    const oneTo = oneFrom + encoder.encode('Один').byteLength;
    const twoFrom = utf16ToByteOffset(source, source.indexOf('Два'));
    const twoTo = twoFrom + encoder.encode('Два').byteLength;

    const result = applyPatches(
      source,
      {
        workspaceId: 'ws-1',
        resourceId: 'r-1',
        baseRevision: 'rev-1',
        operationId: 'op-conflict',
        bufferVersion: 0,
        patches: [
          { from: oneFrom, to: oneTo, expected: 'Один', text: 'Три' },
          { from: twoFrom, to: twoTo, expected: 'НЕВЕРНО', text: 'Четыре' },
        ],
      },
      { baseRevision: 'rev-1', bufferVersion: 0 },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('expected_mismatch');
      expect(result.error.commandIndex).toBe(1);
    }
    expect(decoder.decode(result.bytes)).toBe(source);
  });

  it('rejects overlapping patches and ambiguous inserts at same point', () => {
    const source = '<p>abcdef</p>';
    const overlap = validatePatchSet(
      source,
      {
        workspaceId: 'ws-1',
        resourceId: 'r-1',
        baseRevision: 'rev-1',
        operationId: 'op-overlap',
        bufferVersion: 0,
        patches: [
          { from: 3, to: 6, expected: 'abc', text: 'x' },
          { from: 5, to: 8, expected: 'cde', text: 'y' },
        ],
      },
      { baseRevision: 'rev-1', bufferVersion: 0 },
    );
    expect(overlap.ok).toBe(false);
    if (!overlap.ok) expect(overlap.error.code).toBe('overlapping_patches');

    const ambigInsert = validatePatchSet(
      source,
      {
        workspaceId: 'ws-1',
        resourceId: 'r-1',
        baseRevision: 'rev-1',
        operationId: 'op-insert',
        bufferVersion: 0,
        patches: [
          { from: 3, to: 3, expected: '', text: '1' },
          { from: 3, to: 3, expected: '', text: '2' },
        ],
      },
      { baseRevision: 'rev-1', bufferVersion: 0 },
    );
    expect(ambigInsert.ok).toBe(false);
    if (!ambigInsert.ok) expect(ambigInsert.error.code).toBe('ambiguous_insert');
  });

  it('reports ambiguous candidates for duplicate paragraphs', () => {
    const source = '<p>Повтор</p>\n<p>Повтор</p>';
    const res = findSnippet(source, '<p>Повтор</p>');
    expect(res.status).toBe('ambiguous');
    if (res.status === 'ambiguous') {
      expect(res.candidates).toHaveLength(2);
    }
  });

  it('compiles ops with escaping and rejects moving block into itself', () => {
    const source = '<div><p>Old</p></div>';
    const map = buildParseMap(source, { revision: 'rev-1', bufferVersion: 2 });

    const compiled = compileOps(
      source,
      map,
      [{ type: 'setText', sectionId: '/div[0]/p[0]', text: '<b>hi</b>' }],
      {
        workspaceId: 'ws-1',
        resourceId: 'r-1',
        baseRevision: 'rev-1',
        operationId: 'op-escape',
        bufferVersion: 2,
      },
    );
    expect(compiled.ok).toBe(true);
    if (compiled.ok) {
      const applied = applyPatches(source, compiled.patchSet, { baseRevision: 'rev-1', bufferVersion: 2 });
      expect(applied.ok).toBe(true);
      if (applied.ok) {
        expect(decoder.decode(applied.bytes)).toBe('<div><p>&lt;b&gt;hi&lt;/b&gt;</p></div>');
      }
    }

    const badMove = compileOps(
      source,
      map,
      [{ type: 'moveBlock', sectionId: '/div[0]', targetParentId: '/div[0]/p[0]' }],
      {
        workspaceId: 'ws-1',
        resourceId: 'r-1',
        baseRevision: 'rev-1',
        operationId: 'op-bad-move',
        bufferVersion: 2,
      },
    );
    expect(badMove.ok).toBe(false);
    if (!badMove.ok) expect(badMove.code).toBe('invalid_move_target');
  });
});
