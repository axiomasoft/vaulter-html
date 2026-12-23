import { describe, expect, it } from 'vitest';
import {
  buildAssetManifest,
  detectImageMime,
  normalizeRelativeName,
  validateAssetAccess,
} from '../../packages/assets/src/manifest.js';
import {
  InMemoryAssetStore,
  prepareAssetsForSaveAs,
  reconcileOwnedAssets,
  rollbackPreparedSaveAsAssets,
} from '../../packages/assets/src/prepareCopy.js';
import { inlineImagesForSingleFile } from '../../packages/export/src/singleFile.js';
import {
  buildSemanticIrFromStaticTree,
  convertHtmlToDocxViaAdapter,
  normalizeIr,
} from '../../packages/export/src/document.js';
import { buildStaticTree } from '../../packages/source/src/staticTree.js';

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const PNG_BYTES_ALT = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 8, 7, 6]);
const SVG_BYTES = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

describe('HT03 asset manifest and normalization', () => {
  it('keeps independent references to identical bytes and rejects name collisions', () => {
    const result = buildAssetManifest(
      [
        {
          assetId: 'a1',
          relativeName: './images/logo.png',
          blobRef: 'blob-1',
          bytes: PNG_BYTES,
          workspaceId: 'ws-1',
          explicitlyAttached: true,
        },
        {
          assetId: 'a2',
          relativeName: 'images/logo-copy.png',
          blobRef: 'blob-1',
          bytes: PNG_BYTES,
          workspaceId: 'ws-1',
          explicitlyAttached: true,
        },
        {
          assetId: 'a3',
          relativeName: 'images/LOGO.png',
          blobRef: 'blob-2',
          bytes: PNG_BYTES_ALT,
          workspaceId: 'ws-1',
          explicitlyAttached: true,
        },
      ],
      { revision: 1, workspaceId: 'ws-1' },
    );

    expect(result.manifest.entries).toHaveLength(2);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0]?.code).toBe('name_collision');
  });

  it('rejects traversal, external URLs, SVG, symlinks, and cross-workspace assets', () => {
    expect(normalizeRelativeName('../secret.png').ok).toBe(false);
    expect(normalizeRelativeName('https://example.com/a.png').ok).toBe(false);
    expect(detectImageMime(SVG_BYTES)).toBe('image/svg+xml');

    const result = buildAssetManifest(
      [
        {
          assetId: 'svg-1',
          relativeName: 'icon.svg',
          blobRef: 'b-svg',
          bytes: SVG_BYTES,
          workspaceId: 'ws-1',
          explicitlyAttached: true,
        },
        {
          assetId: 'sym-1',
          relativeName: 'link.png',
          blobRef: 'b-sym',
          bytes: PNG_BYTES,
          workspaceId: 'ws-1',
          explicitlyAttached: true,
          isSymlink: true,
        },
        {
          assetId: 'ws-other',
          relativeName: 'other.png',
          blobRef: 'b-other',
          bytes: PNG_BYTES,
          workspaceId: 'ws-2',
          explicitlyAttached: true,
        },
      ],
      { revision: 1, workspaceId: 'ws-1' },
    );

    expect(result.manifest.entries).toHaveLength(0);
    expect(result.rejected.map((r) => r.code)).toEqual([
      'svg_unsupported',
      'symlink_escape',
      'cross_workspace',
    ]);
    expect(validateAssetAccess({ assetId: 'a1', workspaceId: 'ws-1' }, 'ws-1', false).allowed).toBe(
      false,
    );
  });
});

describe('HT03 save-as lifecycle and rollback', () => {
  it('cleans up only unpinned temporary blobs of the failed attempt', () => {
    const store = new InMemoryAssetStore();
    const { manifest } = buildAssetManifest(
      [
        {
          assetId: 'a1',
          relativeName: 'img/a.png',
          blobRef: 'orig-1',
          bytes: PNG_BYTES,
          workspaceId: 'ws-1',
          explicitlyAttached: true,
        },
      ],
      { revision: 1, workspaceId: 'ws-1' },
    );

    store.putTemporaryBlob({
      blobRef: 'orig-1',
      workspaceId: 'ws-1',
      digest: manifest.entries[0]!.digest,
      expiresAtMs: Date.now() + 60_000,
    });
    store.pinBlob('orig-1', 'rev-1');

    expect(() =>
      prepareAssetsForSaveAs(manifest, store, {
        attemptId: 'att-fail',
        targetWorkspaceId: 'ws-1',
        failBeforeCommit: true,
      }),
    ).toThrow(/Simulated failure/);

    const rolledBack = rollbackPreparedSaveAsAssets(store, 'att-fail');
    expect(rolledBack.removedBlobRefs).toHaveLength(1);
    expect(store.getBlob('orig-1')?.pinnedCount).toBe(1);

    const reconciled = reconcileOwnedAssets(store, [manifest]);
    expect(reconciled.unpinnedTemporaryBlobRefs).toHaveLength(0);
    expect(reconciled.retainedBlobRefs).toContain('orig-1');
  });
});

describe('HT03 single-file export and semantic DOCX IR', () => {
  it('inlines manifest assets without mutating relative source references', () => {
    const { manifest } = buildAssetManifest(
      [
        {
          assetId: 'img-1',
          relativeName: 'img/pic.png',
          blobRef: 'b1',
          bytes: PNG_BYTES,
          workspaceId: 'ws-1',
          explicitlyAttached: true,
        },
      ],
      { revision: 1, workspaceId: 'ws-1' },
    );

    const sourceHtml = '<p>Hello</p><script>alert(1)</script><img src="img/pic.png" alt="Pic">';
    const exported = inlineImagesForSingleFile(sourceHtml, manifest, {
      resolveBytes: () => PNG_BYTES,
    });

    expect(exported.ok).toBe(true);
    expect(exported.html).toContain('data:image/png;base64,');
    expect(exported.html).not.toContain('<script');
    expect(exported.originalRelativeSources).toEqual(['img/pic.png']);
  });

  it('blocks missing required asset and emits placeholder for missing optional asset', () => {
    const { manifest } = buildAssetManifest(
      [
        {
          assetId: 'opt-1',
          relativeName: 'img/opt.png',
          blobRef: 'b-opt',
          bytes: PNG_BYTES,
          workspaceId: 'ws-1',
          explicitlyAttached: true,
          required: false,
        },
      ],
      { revision: 1, workspaceId: 'ws-1' },
    );

    const optionalRes = inlineImagesForSingleFile('<img src="img/opt.png">', manifest, {
      resolveBytes: () => undefined,
    });
    expect(optionalRes.ok).toBe(true);
    expect(optionalRes.diagnostics[0]?.code).toBe('missing_optional_asset');
    expect(optionalRes.html).toContain('[Missing optional image: img/opt.png]');

    const requiredRes = inlineImagesForSingleFile('<img src="img/missing.png">', manifest, {
      resolveBytes: () => undefined,
    });
    expect(requiredRes.ok).toBe(false);
    expect(requiredRes.diagnostics[0]?.code).toBe('missing_required_asset');
  });

  it('validates semantic IR bounds before passing to DOCX adapter', () => {
    const tree = buildStaticTree('<h1>Title</h1><p>Body</p>');
    const ir = buildSemanticIrFromStaticTree(tree.nodes);
    const output = convertHtmlToDocxViaAdapter(ir, {
      renderDocx: (doc) => new TextEncoder().encode(JSON.stringify(doc)),
    });
    expect(output.byteLength).toBeGreaterThan(0);

    expect(() =>
      normalizeIr({
        type: 'document',
        children: [{ type: 'image', width: Number.NaN }],
      }),
    ).toThrow(/Invalid IR numeric field/);
  });
});
