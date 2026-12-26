import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5';
import {
  normalizeRelativeName,
  type AssetManifest,
  type AssetManifestEntry,
} from '@vaulter/html-assets';
import {
  buildStaticTree,
  isSafeRasterDataUri,
  renderStaticNodesToHtml,
  type StaticNode,
} from '@vaulter/html-source';

export const DEFAULT_MAX_SINGLE_FILE_BYTES = 20 * 1024 * 1024;

export interface ExportDiagnostic {
  code:
    | 'missing_required_asset'
    | 'missing_optional_asset'
    | 'external_dependency'
    | 'unsafe_url'
    | 'size_limit';
  relativeName?: string;
  message: string;
}

export interface SingleFileExportOptions {
  maxBytes?: number;
  resolveBytes: (entry: AssetManifestEntry) => Uint8Array | undefined;
}

export interface SingleFileExportResult {
  ok: boolean;
  html: string;
  byteLength: number;
  inlinedAssets: string[];
  diagnostics: ExportDiagnostic[];
  originalRelativeSources: string[];
}

const utf8Encoder = new TextEncoder();
const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * Browser-safe pure TypeScript base64 encoder (no Node `Buffer`).
 */
function bytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  const len = bytes.byteLength;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < len;
    const has2 = i + 2 < len;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;

    const triple = (b0 << 16) | (b1 << 8) | b2;
    parts.push(
      BASE64_CHARS[(triple >>> 18) & 0x3f],
      BASE64_CHARS[(triple >>> 12) & 0x3f],
      has1 ? BASE64_CHARS[(triple >>> 6) & 0x3f] : '=',
      has2 ? BASE64_CHARS[triple & 0x3f] : '=',
    );
  }
  return parts.join('');
}

const SKIP_SUBTREE_TAGS = new Set([
  'script',
  'style',
  'iframe',
  'frame',
  'object',
  'embed',
  'applet',
  'svg',
  'math',
  'template',
  'noscript',
]);

const FORBIDDEN_SCHEMES = new Set([
  'javascript',
  'vbscript',
  'file',
  'blob',
  'data',
]);

const EXTERNAL_SCHEMES = new Set(['http', 'https', 'ftp']);

type ClassifiedImageSrc =
  | { kind: 'relative'; normalized: string; raw: string }
  | { kind: 'safe_data_uri'; uri: string }
  | { kind: 'external'; raw: string; reason: string }
  | { kind: 'unsafe'; raw: string; reason: string };

/**
 * Strict allowlist classifier for `<img src>` during single-file export:
 * blocks `javascript:`, `vbscript:`, `file:`, `blob:`, `data:text/html`,
 * `data:image/svg+xml`, network URLs, control-char obfuscation, and traversal.
 */
function classifyImageSrc(rawSrc: string): ClassifiedImageSrc {
  const trimmed = rawSrc.trim();
  const controlStripped = trimmed.replace(/[\x00-\x1f\x7f]+/g, '');

  if (controlStripped.length === 0) {
    return { kind: 'unsafe', raw: trimmed, reason: 'Empty image source is not allowed' };
  }

  if (controlStripped.startsWith('//')) {
    return {
      kind: 'external',
      raw: trimmed,
      reason: `Protocol-relative external image dependency blocked: ${trimmed}`,
    };
  }

  const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(controlStripped);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme === 'data') {
      if (isSafeRasterDataUri(controlStripped)) {
        return { kind: 'safe_data_uri', uri: controlStripped };
      }
      return {
        kind: 'unsafe',
        raw: trimmed,
        reason: `Unsafe or unverified data URI blocked in single-file export: ${trimmed.slice(0, 64)}`,
      };
    }
    if (EXTERNAL_SCHEMES.has(scheme)) {
      return {
        kind: 'external',
        raw: trimmed,
        reason: `External image dependency blocked in single-file export: ${trimmed}`,
      };
    }
    if (FORBIDDEN_SCHEMES.has(scheme)) {
      return {
        kind: 'unsafe',
        raw: trimmed,
        reason: `Forbidden URL scheme "${scheme}:" blocked in single-file export`,
      };
    }
    return {
      kind: 'unsafe',
      raw: trimmed,
      reason: `Unsupported URL scheme "${scheme}:" blocked in single-file export`,
    };
  }

  const normalized = normalizeRelativeName(trimmed);
  if (!normalized.ok) {
    return {
      kind: normalized.code === 'external_url' ? 'external' : 'unsafe',
      raw: trimmed,
      reason: normalized.reason,
    };
  }

  return { kind: 'relative', normalized: normalized.value, raw: trimmed };
}

function isElement(node: DefaultTreeAdapterTypes.ChildNode): node is DefaultTreeAdapterTypes.Element {
  return 'tagName' in node;
}

function collectImgSourcesWithParse5(sourceHtml: string): string[] {
  const fragment = parseFragment(sourceHtml);
  const sources: string[] = [];

  function walk(nodes: DefaultTreeAdapterTypes.ChildNode[]): void {
    for (const node of nodes) {
      if (!isElement(node)) {
        continue;
      }
      const tag = node.tagName.toLowerCase();
      if (SKIP_SUBTREE_TAGS.has(tag)) {
        continue;
      }
      if (tag === 'img') {
        const srcAttr = node.attrs.find((a) => a.name.toLowerCase() === 'src');
        sources.push(srcAttr ? srcAttr.value : '');
        continue;
      }
      if (node.childNodes && node.childNodes.length > 0) {
        walk(node.childNodes);
      }
    }
  }

  walk(fragment.childNodes);
  return sources;
}

/**
 * Rebuild a portable single-file HTML copy from the HT01 static tree and
 * inline only manifest-verified PNG/JPEG images. Source markup retains
 * relative paths and is never mutated.
 */
export function inlineImagesForSingleFile(
  sourceHtml: string,
  manifest: AssetManifest,
  options: SingleFileExportOptions,
): SingleFileExportResult {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_SINGLE_FILE_BYTES;
  const byName = new Map<string, AssetManifestEntry>();
  for (const entry of manifest.entries) {
    byName.set(entry.relativeName.toLowerCase(), entry);
  }

  const diagnostics: ExportDiagnostic[] = [];
  const inlinedAssets: string[] = [];
  const originalRelativeSources: string[] = [];

  // Extract <img> sources using parse5 (exact HTML5 DOM parity with buildStaticTree).
  const orderedRawSources = collectImgSourcesWithParse5(sourceHtml);
  const classifiedSources = orderedRawSources.map((raw) => classifyImageSrc(raw));

  for (const item of classifiedSources) {
    if (item.kind === 'external') {
      diagnostics.push({
        code: 'external_dependency',
        relativeName: item.raw,
        message: item.reason,
      });
    } else if (item.kind === 'unsafe') {
      diagnostics.push({
        code: 'unsafe_url',
        relativeName: item.raw,
        message: item.reason,
      });
    } else if (item.kind === 'relative') {
      originalRelativeSources.push(item.raw);
    }
  }

  // Rebuild static tree (scripts, styles, event handlers, forms, links stripped).
  const tree = buildStaticTree(sourceHtml);
  let imgIndex = 0;

  function transformNode(node: StaticNode | string): StaticNode | string {
    if (typeof node === 'string') {
      return node;
    }
    if (node.tag === 'img') {
      const classified = classifiedSources[imgIndex++];
      if (!classified || classified.kind === 'external' || classified.kind === 'unsafe') {
        const sanitizedAttrs: Record<string, string> = Object.create(null);
        for (const [k, v] of Object.entries(node.attrs)) {
          if (k !== 'src') {
            sanitizedAttrs[k] = v;
          }
        }
        return {
          tag: 'img',
          attrs: sanitizedAttrs,
          children: [],
        };
      }

      if (classified.kind === 'safe_data_uri') {
        return {
          tag: 'img',
          attrs: {
            ...node.attrs,
            src: classified.uri,
          },
          children: [],
        };
      }

      const entry = byName.get(classified.normalized.toLowerCase());
      if (!entry) {
        diagnostics.push({
          code: 'missing_required_asset',
          relativeName: classified.raw,
          message: `Required image asset missing from manifest: ${classified.raw}`,
        });
        return node;
      }

      const bytes = options.resolveBytes(entry);
      if (!bytes) {
        if (entry.required === false) {
          diagnostics.push({
            code: 'missing_optional_asset',
            relativeName: entry.relativeName,
            message: `Optional image asset unavailable; placeholder emitted: ${entry.relativeName}`,
          });
          return {
            tag: 'p',
            attrs: Object.create(null) as Record<string, string>,
            children: [`[Missing optional image: ${entry.relativeName}]`],
          };
        }
        diagnostics.push({
          code: 'missing_required_asset',
          relativeName: entry.relativeName,
          message: `Required image bytes missing: ${entry.relativeName}`,
        });
        return node;
      }

      const dataUri = `data:${entry.mime};base64,${bytesToBase64(bytes)}`;
      inlinedAssets.push(entry.relativeName);
      return {
        tag: 'img',
        attrs: {
          ...node.attrs,
          src: dataUri,
          alt: node.attrs.alt ?? entry.relativeName,
        },
        children: [],
      };
    }

    return {
      tag: node.tag,
      attrs: { ...node.attrs },
      children: node.children.map(transformNode),
    };
  }

  const transformedNodes = tree.nodes.map(transformNode);
  const bodyHtml = renderStaticNodesToHtml(transformedNodes);
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Export</title></head><body>${bodyHtml}</body></html>`;
  const byteLength = utf8Encoder.encode(html).byteLength;

  if (byteLength > maxBytes) {
    diagnostics.push({
      code: 'size_limit',
      message: `Single-file export exceeds limit (${byteLength} > ${maxBytes})`,
    });
  }

  const hasBlockingError = diagnostics.some(
    (d) =>
      d.code === 'missing_required_asset' ||
      d.code === 'external_dependency' ||
      d.code === 'unsafe_url' ||
      d.code === 'size_limit',
  );

  return {
    ok: !hasBlockingError,
    html,
    byteLength,
    inlinedAssets,
    diagnostics,
    originalRelativeSources,
  };
}
