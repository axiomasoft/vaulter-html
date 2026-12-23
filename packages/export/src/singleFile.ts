import {
  buildStaticTree,
  renderStaticNodesToHtml,
  type StaticNode,
} from '../../source/src/staticTree.js';
import type { AssetManifest, AssetManifestEntry } from '../../assets/src/manifest.js';

export const DEFAULT_MAX_SINGLE_FILE_BYTES = 20 * 1024 * 1024;

export interface ExportDiagnostic {
  code: 'missing_required_asset' | 'missing_optional_asset' | 'external_dependency' | 'size_limit';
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

function bytesToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

function isExternalUrl(value: string): boolean {
  return /^(?:https?:|\/\/|ftp:)/i.test(value.trim());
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

  // Extract relative <img src="..."> references from source without executing code.
  const imgSrcRegex = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))[^>]*>/gi;
  let match: RegExpExecArray | null;
  const orderedSources: string[] = [];
  while ((match = imgSrcRegex.exec(sourceHtml)) !== null) {
    const src = (match[1] ?? match[2] ?? match[3] ?? '').trim();
    if (isExternalUrl(src)) {
      diagnostics.push({
        code: 'external_dependency',
        relativeName: src,
        message: `External image dependency blocked in single-file export: ${src}`,
      });
      continue;
    }
    originalRelativeSources.push(src);
    orderedSources.push(src);
  }

  // Rebuild static tree (scripts, styles, event handlers, forms, links stripped).
  const tree = buildStaticTree(sourceHtml);
  let imgIndex = 0;

  function transformNode(node: StaticNode | string): StaticNode | string {
    if (typeof node === 'string') {
      return node;
    }
    if (node.tag === 'img') {
      const relativeSrc = orderedSources[imgIndex++] ?? '';
      const entry = byName.get(relativeSrc.replace(/^\.\//, '').toLowerCase());
      if (!entry) {
        diagnostics.push({
          code: 'missing_required_asset',
          relativeName: relativeSrc,
          message: `Required image asset missing from manifest: ${relativeSrc}`,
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
            attrs: {},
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
  const byteLength = Buffer.byteLength(html, 'utf8');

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
