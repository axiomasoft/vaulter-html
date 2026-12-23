import { describe, expect, it } from 'vitest';
import {
  buildParseMap,
  compileOps,
  resolveSelection,
} from '../../packages/source/src/index.js';

describe('selection and redact guard (HT02)', () => {
  it('returns html_section with intersected visible text', () => {
    const source = '<p>Hello world</p>';
    const map = buildParseMap(source, { revision: 'rev-10', bufferVersion: 3 });

    const res = resolveSelection(source, map, {
      sectionId: '/p[0]',
      revision: 'rev-10',
      bufferVersion: 3,
      range: { from: 0, to: 8 },
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.kind).toBe('html_section');
    expect(res.sectionId).toBe('/p[0]');
    expect(res.text).toBe('Hello');
  });

  it('rejects stale revision or bufferVersion after tree rebuild', () => {
    const source = '<p>Text</p>';
    const map = buildParseMap(source, { revision: 'rev-2', bufferVersion: 5 });

    const staleRev = resolveSelection(source, map, {
      sectionId: '/p[0]',
      revision: 'rev-1',
      bufferVersion: 5,
    });
    expect(staleRev.ok).toBe(false);
    if (!staleRev.ok) expect(staleRev.code).toBe('stale_revision');

    const staleBuf = resolveSelection(source, map, {
      sectionId: '/p[0]',
      revision: 'rev-2',
      bufferVersion: 4,
    });
    expect(staleBuf.ok).toBe(false);
    if (!staleBuf.ok) expect(staleBuf.code).toBe('stale_buffer');
  });

  it('blocks reading and editing hidden nodes or parent blocks with hidden children', () => {
    const source = '<div><p>Visible</p><span hidden>Secret</span></div>';
    const map = buildParseMap(source, { revision: 'rev-1', bufferVersion: 0 });

    const hiddenRead = resolveSelection(source, map, {
      sectionId: '/div[0]/span[1]',
      revision: 'rev-1',
      bufferVersion: 0,
    });
    expect(hiddenRead.ok).toBe(false);
    if (!hiddenRead.ok) expect(hiddenRead.code).toBe('hidden_node');

    const parentRead = resolveSelection(source, map, {
      sectionId: '/div[0]',
      revision: 'rev-1',
      bufferVersion: 0,
    });
    expect(parentRead.ok).toBe(false);
    if (!parentRead.ok) expect(parentRead.code).toBe('hidden_descendant');

    const parentEdit = compileOps(
      source,
      map,
      [{ type: 'deleteBlock', sectionId: '/div[0]' }],
      {
        workspaceId: 'ws-1',
        resourceId: 'r-1',
        baseRevision: 'rev-1',
        operationId: 'op-redact',
        bufferVersion: 0,
      },
    );
    expect(parentEdit.ok).toBe(false);
    if (!parentEdit.ok) expect(parentEdit.code).toBe('hidden_descendant');
  });
});
