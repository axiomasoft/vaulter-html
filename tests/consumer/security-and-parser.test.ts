import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildAssetManifest, sha256Hex } from '@vaulter/html-assets';
import { inlineImagesForSingleFile } from '@vaulter/html-export';
import {
  buildParseMap,
  buildStaticTree,
  detectHtmlStructuralConflicts,
  isSafeRasterDataUri,
  renderStaticNodesToHtml,
  validateWitness,
} from '@vaulter/html-source';
import { markdownToTipTapDocument } from '@vaulter/markdown-source';

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const WEBP_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x12, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);

function b64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

describe('parse5 AST parsing, nested tags, quoted >, and raw-text hardening', () => {
  it('handles nested same-tag elements and quoted > inside attributes in buildParseMap and semanticUnits', () => {
    const html = '<div id="outer" title="1 > 0"><div><p title="a > b">Привет</p></div></div>';
    const map = buildParseMap(html, { revision: 'rev-1', bufferVersion: 1 });

    const outer = map.elementsById.get('/div[0]');
    expect(outer).toBeDefined();
    expect(outer?.attrs.title).toBe('1 > 0');

    const innerP = map.elementsById.get('/div[0]/div[0]/p[0]');
    expect(innerP).toBeDefined();
    expect(innerP?.attrs.title).toBe('a > b');
    const innerText = new TextDecoder().decode(
      map.contentBytes.subarray(innerP!.innerSpan.from, innerP!.innerSpan.to),
    );
    expect(innerText).toBe('Привет');

    // Move vs edit on nested elements with id works with parse5 (broken under regex).
    const base = '<div id="a"><div class="nested">One</div></div><div id="b"><div>Two</div></div>';
    const local = '<div id="b"><div>Two</div></div><div id="a"><div class="nested">One</div></div>';
    const remote = '<div id="a"><div class="nested">Changed</div></div><div id="b"><div>Two</div></div>';
    const conflicts = detectHtmlStructuralConflicts(base, local, remote);
    expect(conflicts).toEqual([{ code: 'structure', path: '/elements/a' }]);
  });

  it('excludes raw-text <script> containing < and > without leaking payload text', () => {
    const html = '<p>Safe</p><script>if (a < b && c > d) { alert("</p><b>xss</b>"); }</script><p>After</p>';
    const tree = buildStaticTree(html);
    const rendered = renderStaticNodesToHtml(tree.nodes);

    expect(rendered).toBe('<p>Safe</p><p>After</p>');
    expect(tree.excluded.some((e) => e.kind === 'tag:script')).toBe(true);
  });

  it('protects against prototype pollution via malicious HTML attribute names', () => {
    const html = '<p __proto__="polluted" constructor="bad" prototype="bad">Safe</p>';
    const tree = buildStaticTree(html);
    const pNode = tree.nodes[0];
    expect(typeof pNode).toBe('object');
    if (typeof pNode === 'object') {
      expect(Object.getPrototypeOf(pNode.attrs)).toBeNull();
      expect('__proto__' in pNode.attrs).toBe(false);
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('raster data-URI and single-file URL security hardening', () => {
  it('validates raster data URI structure, magic bytes, and size budget', () => {
    expect(isSafeRasterDataUri(`data:image/png;base64,${b64(PNG_BYTES)}`)).toBe(true);
    expect(isSafeRasterDataUri(`data:image/jpeg;base64,${b64(JPEG_BYTES)}`)).toBe(true);
    expect(isSafeRasterDataUri(`data:image/webp;base64,${b64(WEBP_BYTES)}`)).toBe(true);

    // Spoofed SVG/HTML disguised as PNG data URI must be rejected!
    const fakeSvg = new TextEncoder().encode('<svg onload="alert(1)"></svg>');
    expect(isSafeRasterDataUri(`data:image/png;base64,${b64(fakeSvg)}`)).toBe(false);

    // Invalid base64 and size budget enforcement.
    expect(isSafeRasterDataUri('data:image/png;base64,!!!not-base64!!!')).toBe(false);
    expect(isSafeRasterDataUri(`data:image/png;base64,${b64(PNG_BYTES)}`, 4)).toBe(false);

    // Static tree excludes spoofed data URI.
    const tree = buildStaticTree(`<img src="data:image/png;base64,${b64(fakeSvg)}" alt="evil">`);
    expect(tree.excluded.some((e) => e.kind === 'attr:src')).toBe(true);
    expect(renderStaticNodesToHtml(tree.nodes)).not.toContain('data:image/png');
  });

  it('blocks javascript:, vbscript:, file:, blob:, data:text/html, and data:image/svg+xml in singleFile export', () => {
    const { manifest } = buildAssetManifest([], { revision: 1, workspaceId: 'ws-1' });
    const dangerousUrls = [
      'javascript:alert(1)',
      'java\tscript:alert(1)',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'blob:https://example.com/1234',
      'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
      'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9ImFsZXJ0KDEpIi8+',
      '../secret.png',
    ];

    for (const url of dangerousUrls) {
      const res = inlineImagesForSingleFile(`<p>Doc</p><img src="${url}" alt="bad">`, manifest, {
        resolveBytes: () => undefined,
      });
      expect(res.ok, `Expected ${url} to be blocked`).toBe(false);
      expect(res.diagnostics.some((d) => d.code === 'unsafe_url')).toBe(true);
      expect(res.html).not.toContain(url);
    }
  });
});

describe('isomorphic SHA-256 and browser-safety invariants', () => {
  it('matches node:crypto SHA-256 bit-for-bit across edge cases', () => {
    const samples = [
      new Uint8Array(0),
      new TextEncoder().encode('abc'),
      new TextEncoder().encode('Цена договора: 100 ₽ 🚀'),
      new TextEncoder().encode('a'.repeat(55)),
      new TextEncoder().encode('a'.repeat(56)),
      new TextEncoder().encode('a'.repeat(64)),
      new TextEncoder().encode('a'.repeat(512)),
      PNG_BYTES,
    ];

    for (const sample of samples) {
      const expected = createHash('sha256').update(sample).digest('hex');
      expect(sha256Hex(sample)).toBe(expected);
    }
  });

  it('contains zero Node built-in imports or Buffer usage in browser-imported entrypoints', () => {
    const pkgRoots = ['assets', 'source', 'markdown', 'export', 'vue'];
    const forbidden = [/\bnode:(?:crypto|fs|zlib|path|stream)\b/, /\bBuffer\.(?:from|byteLength|alloc)\b/];

    function walk(dir: string): string[] {
      const files: string[] = [];
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) {
          files.push(...walk(full));
        } else if (full.endsWith('.ts') || full.endsWith('.vue')) {
          files.push(full);
        }
      }
      return files;
    }

    for (const pkg of pkgRoots) {
      const srcDir = resolve(process.cwd(), 'packages', pkg, 'src');
      for (const file of walk(srcDir)) {
        const content = readFileSync(file, 'utf8');
        for (const pattern of forbidden) {
          expect(pattern.test(content), `Forbidden Node API ${pattern} found in ${file}`).toBe(false);
        }
      }
    }
  });
});

describe('O(N) baseRanges performance', () => {
  it('validates witness boundaries in linear time on entity-dense documents', () => {
    const doc = '<p>' + 'A &amp; B &lt; C &gt; D '.repeat(1000) + '</p>';
    const start = performance.now();
    const valid = validateWitness(doc, [
      { from: 3, to: 4, expected: 'A', text: 'Z' },
    ]);
    const elapsedMs = performance.now() - start;

    expect(valid.ok).toBe(true);
    expect(elapsedMs).toBeLessThan(250);
  });
});

describe('Markdown -> TipTap ProseMirror JSON converter', () => {
  it('converts headings, paragraphs, lists, code blocks, blockquotes, links, marks, and reports losses', () => {
    const md = [
      '---',
      'title: Spec',
      '---',
      '',
      '# Title **Bold**',
      '',
      'Hello *world* with `code`, ~~old~~, [safe](https://example.com), [xss](javascript:alert(1)), and [[WikiNote|Alias]].',
      '',
      '> Quoted text',
      '',
      '- item one',
      '- item two',
      '',
      '1. first',
      '2. second',
      '',
      '```ts',
      'const x = 1;',
      '```',
      '',
      '| A | B |',
      '| --- | --- |',
      '| 1 | 2 |',
      '',
      '---',
    ].join('\n');

    const mdSchema = markdownToTipTapDocument(md, { allowTables: false });
    expect(mdSchema.document.type).toBe('doc');
    const types = mdSchema.document.content.map((n) => n.type);
    expect(types).toEqual([
      'heading',
      'paragraph',
      'blockquote',
      'bulletList',
      'orderedList',
      'codeBlock',
      'horizontalRule',
    ]);

    // Check safe link has link mark, javascript: link downgraded to plain text without link mark!
    const para = mdSchema.document.content[1];
    const safeLink = para.content?.find((n) => n.text === 'safe');
    const xssLink = para.content?.find((n) => n.text === 'xss');
    expect(safeLink?.marks?.[0]?.type).toBe('link');
    expect(safeLink?.marks?.[0]?.attrs?.href).toBe('https://example.com');
    expect(xssLink?.marks).toBeUndefined();

    // Loss report includes frontmatter, wiki-link, and table.
    const lossKinds = mdSchema.losses.map((l) => l.kind);
    expect(lossKinds).toContain('frontmatter');
    expect(lossKinds).toContain('wiki-link');
    expect(lossKinds).toContain('table');

    // With allowTables: true, emits real TipTap table node!
    const richSchema = markdownToTipTapDocument(md, { allowTables: true });
    expect(richSchema.document.content.some((n) => n.type === 'table')).toBe(true);
    expect(richSchema.losses.some((l) => l.kind === 'table')).toBe(false);
  });
});
