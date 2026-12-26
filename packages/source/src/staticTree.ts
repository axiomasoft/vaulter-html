import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5';

export const DEFAULT_MAX_NODES = 50_000;
export const DEFAULT_MAX_DEPTH = 128;
export const DEFAULT_MAX_DATA_URI_BYTES = 2 * 1024 * 1024; // 2 MiB

export interface ExcludedItem {
  kind: string;
  reason: string;
  path: string;
}

export interface StaticNode {
  tag: string;
  attrs: Record<string, string>;
  children: Array<StaticNode | string>;
}

export interface StaticTreeResult {
  nodes: Array<StaticNode | string>;
  excluded: ExcludedItem[];
  exceededBudget: boolean;
  nodeCount: number;
  maxDepthSeen: number;
}

export interface StaticTreeOptions {
  maxNodes?: number;
  maxDepth?: number;
  maxDataUriBytes?: number;
}

const ALLOWED_TAGS = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'small',
  'mark',
  'ul',
  'ol',
  'li',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'caption',
  'pre',
  'code',
  'blockquote',
  'br',
  'hr',
  'img',
]);

const FORBIDDEN_REASONS: Readonly<Record<string, string>> = Object.assign(Object.create(null), {
  script: 'Active scripts are excluded from static preview',
  style: 'Custom stylesheets are excluded from static preview',
  form: 'Interactive forms are excluded from static preview',
  input: 'Form controls are excluded from static preview',
  button: 'Interactive controls are excluded from static preview',
  select: 'Form controls are excluded from static preview',
  textarea: 'Form controls are excluded from static preview',
  iframe: 'Nested frames are excluded from static preview',
  frame: 'Nested frames are excluded from static preview',
  object: 'Plugins are excluded from static preview',
  embed: 'Plugins are excluded from static preview',
  applet: 'Plugins are excluded from static preview',
  svg: 'Inline SVG is excluded from static preview',
  math: 'Inline MathML is excluded from static preview',
  base: 'Base URL overrides are excluded from static preview',
  meta: 'Document meta/redirect directives are excluded from static preview',
  link: 'External stylesheet and resource links are excluded from static preview',
  a: 'Navigation links are excluded from static preview',
});

const SKIP_DESCENDANTS_TAGS = new Set([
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

const VOID_TAGS = new Set(['br', 'hr', 'img', 'meta', 'link', 'base', 'input', 'embed']);

const ALLOWED_ATTRS: Readonly<Record<string, ReadonlySet<string>>> = Object.assign(Object.create(null), {
  img: new Set(['alt', 'src', 'width', 'height']),
  th: new Set(['colspan', 'rowspan', 'scope']),
  td: new Set(['colspan', 'rowspan']),
});

const FORBIDDEN_ATTR_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const BASE64_TABLE = new Int16Array(128).fill(-1);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    BASE64_TABLE[alphabet.charCodeAt(i)] = i;
  }
}

/**
 * Browser-safe strict base64 decoder enforcing size budget BEFORE allocation.
 */
export function decodeStrictBase64(encoded: string, maxDecodedBytes: number): Uint8Array | null {
  const cleaned = encoded.replace(/[\t\n\r ]+/g, '');
  if (cleaned.length === 0 || cleaned.length % 4 !== 0) {
    return null;
  }

  let padding = 0;
  if (cleaned.endsWith('==')) {
    padding = 2;
  } else if (cleaned.endsWith('=')) {
    padding = 1;
  }

  const decodedLen = (cleaned.length / 4) * 3 - padding;
  if (decodedLen <= 0 || decodedLen > maxDecodedBytes) {
    return null;
  }

  const out = new Uint8Array(decodedLen);
  let outPos = 0;
  const limit = cleaned.length - (padding > 0 ? 4 : 0);

  for (let i = 0; i < limit; i += 4) {
    const c0 = cleaned.charCodeAt(i);
    const c1 = cleaned.charCodeAt(i + 1);
    const c2 = cleaned.charCodeAt(i + 2);
    const c3 = cleaned.charCodeAt(i + 3);
    if (c0 >= 128 || c1 >= 128 || c2 >= 128 || c3 >= 128) return null;
    const v0 = BASE64_TABLE[c0];
    const v1 = BASE64_TABLE[c1];
    const v2 = BASE64_TABLE[c2];
    const v3 = BASE64_TABLE[c3];
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) return null;

    out[outPos++] = (v0 << 2) | (v1 >> 4);
    out[outPos++] = ((v1 & 0x0f) << 4) | (v2 >> 2);
    out[outPos++] = ((v2 & 0x03) << 6) | v3;
  }

  if (padding > 0) {
    const i = limit;
    const c0 = cleaned.charCodeAt(i);
    const c1 = cleaned.charCodeAt(i + 1);
    if (c0 >= 128 || c1 >= 128) return null;
    const v0 = BASE64_TABLE[c0];
    const v1 = BASE64_TABLE[c1];
    if (v0 < 0 || v1 < 0) return null;

    out[outPos++] = (v0 << 2) | (v1 >> 4);
    if (padding === 1) {
      const c2 = cleaned.charCodeAt(i + 2);
      if (c2 >= 128) return null;
      const v2 = BASE64_TABLE[c2];
      if (v2 < 0) return null;
      out[outPos++] = ((v1 & 0x0f) << 4) | (v2 >> 2);
    }
  }

  return out;
}

function matchesImageMagicBytes(mime: 'image/png' | 'image/jpeg' | 'image/webp', bytes: Uint8Array): boolean {
  if (mime === 'image/png') {
    return (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    );
  }
  if (mime === 'image/jpeg') {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  // RIFF....WEBP
  return (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  );
}

/**
 * Strictly validate an inline `data:image/(png|jpeg|webp);base64,...` URI:
 * checks structure, decoded size budget, and actual decoded magic bytes.
 */
export function isSafeRasterDataUri(
  value: string,
  maxBytes: number = DEFAULT_MAX_DATA_URI_BYTES,
): boolean {
  const trimmed = value.trim();
  const match = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/i.exec(trimmed);
  if (!match) {
    return false;
  }
  const mime = match[1].toLowerCase() as 'image/png' | 'image/jpeg' | 'image/webp';
  const payload = match[2];
  const bytes = decodeStrictBase64(payload, maxBytes);
  if (!bytes) {
    return false;
  }
  return matchesImageMagicBytes(mime, bytes);
}

function filterElementAttributes(
  rawAttrs: ReadonlyArray<{ name: string; value: string }>,
  tag: string,
  path: string,
  excluded: ExcludedItem[],
  maxDataUriBytes: number,
): Record<string, string> {
  const attrs: Record<string, string> = Object.create(null);

  for (const attr of rawAttrs) {
    const name = attr.name.toLowerCase();
    const value = attr.value;

    if (FORBIDDEN_ATTR_KEYS.has(name)) {
      continue;
    }

    if (name.startsWith('on')) {
      excluded.push({
        kind: `attr:${name}`,
        reason: 'Event handler attributes are excluded from static preview',
        path: `${path}@${name}`,
      });
      continue;
    }

    if (name === 'style') {
      excluded.push({
        kind: 'attr:style',
        reason: 'Inline custom styles are excluded from static preview',
        path: `${path}@style`,
      });
      continue;
    }

    if (name === 'href' || name === 'action' || name === 'formaction') {
      excluded.push({
        kind: `attr:${name}`,
        reason: 'Navigation and submission attributes are excluded from static preview',
        path: `${path}@${name}`,
      });
      continue;
    }

    const allowedForTag = ALLOWED_ATTRS[tag];
    if (allowedForTag && allowedForTag.has(name)) {
      if (tag === 'img' && name === 'src') {
        if (!isSafeRasterDataUri(value, maxDataUriBytes)) {
          excluded.push({
            kind: 'attr:src',
            reason: 'External, oversized, or non-verified image source excluded from static preview',
            path: `${path}@src`,
          });
          continue;
        }
      }
      attrs[name] = value;
    }
  }

  return attrs;
}

function isElementNode(node: DefaultTreeAdapterTypes.ChildNode): node is DefaultTreeAdapterTypes.Element {
  return 'tagName' in node;
}

function isTextNode(node: DefaultTreeAdapterTypes.ChildNode): node is DefaultTreeAdapterTypes.TextNode {
  return node.nodeName === '#text';
}

/**
 * Build an allowlisted static preview tree from raw HTML using the spec-compliant
 * `parse5` HTML5 parser without executing scripts or performing network requests.
 */
export function buildStaticTree(
  html: string,
  options: StaticTreeOptions = {},
): StaticTreeResult {
  const maxNodes = options.maxNodes ?? DEFAULT_MAX_NODES;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxDataUriBytes = options.maxDataUriBytes ?? DEFAULT_MAX_DATA_URI_BYTES;

  const excluded: ExcludedItem[] = [];
  const rootChildren: Array<StaticNode | string> = [];
  let nodeCount = 0;
  let maxDepthSeen = 0;
  let exceededBudget = false;

  const fragment = parseFragment(html);

  function visitChildren(
    children: DefaultTreeAdapterTypes.ChildNode[],
    parentOut: Array<StaticNode | string>,
    parentPath: string,
    depth: number,
  ): void {
    for (const child of children) {
      if (exceededBudget) {
        return;
      }
      if (nodeCount >= maxNodes) {
        exceededBudget = true;
        return;
      }

      if (isTextNode(child)) {
        if (child.value.length > 0) {
          parentOut.push(child.value);
          nodeCount++;
        }
        continue;
      }

      if (!isElementNode(child)) {
        // Comments / doctypes are dropped silently.
        continue;
      }

      if (depth > maxDepth) {
        exceededBudget = true;
        return;
      }
      if (depth > maxDepthSeen) {
        maxDepthSeen = depth;
      }

      const tag = child.tagName.toLowerCase();
      const path = `${parentPath}${tag}[${parentOut.length}]`;
      const isAllowed = ALLOWED_TAGS.has(tag);

      if (!isAllowed) {
        const reason =
          FORBIDDEN_REASONS[tag] ??
          `Unsupported element <${tag}> excluded from static preview`;
        excluded.push({
          kind: `tag:${tag}`,
          reason,
          path,
        });

        if (!SKIP_DESCENDANTS_TAGS.has(tag) && child.childNodes && child.childNodes.length > 0) {
          visitChildren(child.childNodes, parentOut, `${path}/`, depth + 1);
        }
        continue;
      }

      const attrs = filterElementAttributes(child.attrs, tag, path, excluded, maxDataUriBytes);
      const staticNode: StaticNode = {
        tag,
        attrs,
        children: [],
      };
      parentOut.push(staticNode);
      nodeCount++;

      if (!VOID_TAGS.has(tag) && child.childNodes && child.childNodes.length > 0) {
        visitChildren(child.childNodes, staticNode.children, `${path}/`, depth + 1);
      }
    }
  }

  visitChildren(fragment.childNodes, rootChildren, '/', 1);

  return {
    nodes: rootChildren,
    excluded,
    exceededBudget,
    nodeCount,
    maxDepthSeen,
  };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderStaticNodesToHtml(nodes: Array<StaticNode | string>): string {
  const parts: string[] = [];
  for (const node of nodes) {
    if (typeof node === 'string') {
      parts.push(escapeHtml(node));
      continue;
    }
    const attrStr = Object.entries(node.attrs)
      .map(([k, v]) => ` ${k}="${escapeHtml(v)}"`)
      .join('');
    if (VOID_TAGS.has(node.tag)) {
      parts.push(`<${node.tag}${attrStr}>`);
    } else {
      parts.push(`<${node.tag}${attrStr}>${renderStaticNodesToHtml(node.children)}</${node.tag}>`);
    }
  }
  return parts.join('');
}
