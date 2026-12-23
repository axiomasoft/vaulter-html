import { describe, expect, it } from 'vitest';
import {
  parseSourceEnvelope,
  serializeSourceEnvelope,
} from '../../packages/source/src/envelope.js';
import { buildStaticTree } from '../../packages/source/src/staticTree.js';

describe('source envelope byte preservation', () => {
  it('preserves UTF-8 BOM, CRLF, and trailing newline byte-for-byte', () => {
    const encoder = new TextEncoder();
    const raw = new Uint8Array([0xef, 0xbb, 0xbf, ...encoder.encode('<p>a</p>\r\n<p>b</p>\r\n')]);
    const env = parseSourceEnvelope(raw);

    expect(env.bom).toBe(true);
    expect(env.encoding).toBe('utf-8');
    expect(env.lineEnding).toBe('crlf');
    expect(env.trailingNewline).toBe(true);
    expect(serializeSourceEnvelope(env, false)).toEqual(raw);
    expect(serializeSourceEnvelope(env, true)).toEqual(raw);
  });

  it('preserves LF without trailing newline', () => {
    const encoder = new TextEncoder();
    const raw = encoder.encode('<h1>Title</h1>\n<p>Body</p>');
    const env = parseSourceEnvelope(raw);

    expect(env.bom).toBe(false);
    expect(env.lineEnding).toBe('lf');
    expect(env.trailingNewline).toBe(false);
    expect(serializeSourceEnvelope(env, false)).toEqual(raw);
  });

  it('preserves mixed line endings without rewriting untouched lines', () => {
    const encoder = new TextEncoder();
    const raw = encoder.encode('a\nb\r\nc');
    const env = parseSourceEnvelope(raw);

    expect(env.lineEnding).toBe('mixed');
    expect(env.lines.map((l) => l.eol)).toEqual(['\n', '\r\n', '']);
    expect(serializeSourceEnvelope(env, false)).toEqual(raw);
  });

  it('marks invalid UTF-8 as unknown encoding', () => {
    const raw = new Uint8Array([0xff, 0xfe, 0x3c, 0x70, 0x3e]);
    const env = parseSourceEnvelope(raw);
    expect(env.encoding).toBe('unknown');
  });
});

describe('static tree sanitizer', () => {
  it('keeps semantic table while excluding active/external constructs with reasons and paths', () => {
    const html = [
      '<base href="https://evil.example/">',
      '<meta http-equiv="refresh" content="0;url=https://evil.example/">',
      '<link rel="stylesheet" href="https://evil.example/app.css">',
      '<style>body { color: red; }</style>',
      '<script>alert(1)</script>',
      '<form action="/steal"><input name="x"></form>',
      '<iframe src="https://evil.example/frame"></iframe>',
      '<svg><circle r="5"/></svg>',
      '<a href="https://evil.example">link</a>',
      '<table><tr><td onclick="alert(2)">Cell</td></tr></table>',
    ].join('\n');

    const tree = buildStaticTree(html);
    const kinds = tree.excluded.map((item) => item.kind);

    expect(kinds).toContain('tag:base');
    expect(kinds).toContain('tag:meta');
    expect(kinds).toContain('tag:link');
    expect(kinds).toContain('tag:style');
    expect(kinds).toContain('tag:script');
    expect(kinds).toContain('tag:form');
    expect(kinds).toContain('tag:iframe');
    expect(kinds).toContain('tag:svg');
    expect(kinds).toContain('tag:a');
    expect(kinds).toContain('attr:onclick');
    expect(tree.excluded.every((item) => item.reason.length > 0 && item.path.startsWith('/'))).toBe(true);
    expect(tree.nodes.some((n) => typeof n !== 'string' && n.tag === 'table')).toBe(true);
  });
});
