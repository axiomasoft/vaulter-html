import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5';
import { hasUtf8Bom } from './envelope.js';

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

export interface ByteSpan {
  from: number;
  to: number;
}

export interface IndivisibleToken {
  kind: 'entity' | 'crlf';
  span: ByteSpan;
}

export interface ParseMapElement {
  sectionId: string;
  parentId: string | null;
  tag: string;
  span: ByteSpan;
  innerSpan: ByteSpan;
  openTagSpan: ByteSpan;
  closeTagSpan: ByteSpan | null;
  textSpans: ByteSpan[];
  hidden: boolean;
  hasHiddenDescendant: boolean;
  attrs: Record<string, string>;
}

export interface ParseMap {
  revision: string;
  bufferVersion: number;
  byteLength: number;
  bom: boolean;
  contentBytes: Uint8Array;
  elements: ParseMapElement[];
  elementsById: Map<string, ParseMapElement>;
  indivisible: IndivisibleToken[];
}

export interface BuildParseMapOptions {
  revision?: string;
  bufferVersion?: number;
}

export type SnippetMatchResult =
  | { status: 'unique'; span: ByteSpan }
  | { status: 'ambiguous'; candidates: ByteSpan[] }
  | { status: 'not_found'; nearest?: ByteSpan };

const HIDDEN_TAGS = new Set(['script', 'style', 'template', 'noscript']);
const FORBIDDEN_ATTR_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Build a single O(N) lookup table mapping every UTF-16 code unit index [0..text.length]
 * to its exact UTF-8 byte offset.
 */
export function buildUtf16ToByteTable(text: string): Uint32Array {
  const len = text.length;
  const table = new Uint32Array(len + 1);
  let byteOffset = 0;

  for (let i = 0; i < len; i++) {
    table[i] = byteOffset;
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      byteOffset += 1;
    } else if (code <= 0x7ff) {
      byteOffset += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        // Surrogate pair encodes to 4 UTF-8 bytes across 2 UTF-16 code units.
        table[i + 1] = byteOffset + 4;
        byteOffset += 4;
        i += 1;
        continue;
      }
      byteOffset += 3;
    } else {
      byteOffset += 3;
    }
  }
  table[len] = byteOffset;
  return table;
}

export function stripBom(input: Uint8Array | string): { bom: boolean; contentBytes: Uint8Array } {
  if (typeof input === 'string') {
    const encoded = utf8Encoder.encode(input);
    if (hasUtf8Bom(encoded)) {
      return { bom: true, contentBytes: encoded.subarray(3) };
    }
    return { bom: false, contentBytes: encoded };
  }
  const copy = new Uint8Array(input);
  if (hasUtf8Bom(copy)) {
    return { bom: true, contentBytes: copy.subarray(3) };
  }
  return { bom: false, contentBytes: copy };
}

function isHiddenByAttrs(tag: string, attrs: Record<string, string>): boolean {
  if (HIDDEN_TAGS.has(tag)) {
    return true;
  }
  if (Object.prototype.hasOwnProperty.call(attrs, 'hidden')) {
    return true;
  }
  if ((attrs['aria-hidden'] ?? '').toLowerCase() === 'true') {
    return true;
  }
  const style = (attrs['style'] ?? '').toLowerCase().replace(/\s+/g, '');
  if (style.includes('display:none') || style.includes('visibility:hidden')) {
    return true;
  }
  return false;
}

function toSafeAttrs(rawAttrs: ReadonlyArray<{ name: string; value: string }>): Record<string, string> {
  const attrs: Record<string, string> = Object.create(null);
  for (const attr of rawAttrs) {
    const name = attr.name.toLowerCase();
    if (!FORBIDDEN_ATTR_KEYS.has(name)) {
      attrs[name] = attr.value;
    }
  }
  return attrs;
}

function collectIndivisibleTokens(
  text: string,
  contentBytes: Uint8Array,
  offsetTable: Uint32Array,
): IndivisibleToken[] {
  const tokens: IndivisibleToken[] = [];

  // CRLF byte pairs
  for (let i = 0; i < contentBytes.length - 1; i++) {
    if (contentBytes[i] === 0x0d && contentBytes[i + 1] === 0x0a) {
      tokens.push({ kind: 'crlf', span: { from: i, to: i + 2 } });
      i++;
    }
  }

  // HTML entities: named, decimal, or hex (O(1) offset lookup via offsetTable)
  const entityRegex = /&(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g;
  let match: RegExpExecArray | null;
  while ((match = entityRegex.exec(text)) !== null) {
    const from = offsetTable[match.index];
    const to = offsetTable[match.index + match[0].length];
    tokens.push({ kind: 'entity', span: { from, to } });
  }

  tokens.sort((a, b) => a.span.from - b.span.from);
  return tokens;
}

/**
 * Convert a UTF-16 code-unit index in `text` to a UTF-8 byte offset.
 */
export function utf16ToByteOffset(text: string, utf16Index: number): number {
  const clamped = Math.max(0, Math.min(utf16Index, text.length));
  return utf8Encoder.encode(text.slice(0, clamped)).byteLength;
}

/**
 * Convert a UTF-8 byte offset in `text` to a UTF-16 code-unit index.
 */
export function byteToUtf16Offset(text: string, byteOffset: number): number {
  const bytes = utf8Encoder.encode(text);
  const clamped = Math.max(0, Math.min(byteOffset, bytes.byteLength));
  return utf8Decoder.decode(bytes.subarray(0, clamped)).length;
}

/**
 * Check whether `offset` is a valid UTF-8 byte boundary (not inside a multi-byte
 * character, CRLF pair, or indivisible HTML entity).
 */
export function isValidByteBoundary(map: ParseMap, offset: number): boolean {
  if (!Number.isInteger(offset) || offset < 0 || offset > map.byteLength) {
    return false;
  }
  if (offset > 0 && offset < map.byteLength) {
    const b = map.contentBytes[offset];
    if ((b & 0xc0) === 0x80) {
      return false;
    }
  }
  for (const token of map.indivisible) {
    if (offset > token.span.from && offset < token.span.to) {
      return false;
    }
  }
  return true;
}

export function validateByteSpan(
  map: ParseMap,
  from: number,
  to: number,
): { ok: true } | { ok: false; code: 'non_integer_offset' | 'out_of_bounds' | 'invalid_range' | 'invalid_boundary' } {
  if (!Number.isInteger(from) || !Number.isInteger(to)) {
    return { ok: false, code: 'non_integer_offset' };
  }
  if (from < 0 || to < 0 || from > map.byteLength || to > map.byteLength) {
    return { ok: false, code: 'out_of_bounds' };
  }
  if (from > to) {
    return { ok: false, code: 'invalid_range' };
  }
  if (!isValidByteBoundary(map, from) || !isValidByteBoundary(map, to)) {
    return { ok: false, code: 'invalid_boundary' };
  }
  return { ok: true };
}

function isElement(node: DefaultTreeAdapterTypes.ChildNode): node is DefaultTreeAdapterTypes.Element {
  return 'tagName' in node;
}

function isText(node: DefaultTreeAdapterTypes.ChildNode): node is DefaultTreeAdapterTypes.TextNode {
  return node.nodeName === '#text';
}

/**
 * Build a byte-accurate parse map of HTML elements using `parse5` `sourceCodeLocationInfo`
 * without injecting synthetic attributes into the source. Byte spans are relative to content without BOM.
 */
export function buildParseMap(
  input: Uint8Array | string,
  options: BuildParseMapOptions = {},
): ParseMap {
  const { bom, contentBytes } = stripBom(input);
  const text = utf8Decoder.decode(contentBytes);
  const offsetTable = buildUtf16ToByteTable(text);
  const indivisible = collectIndivisibleTokens(text, contentBytes, offsetTable);

  const elements: ParseMapElement[] = [];
  const elementsById = new Map<string, ParseMapElement>();
  const fragment = parseFragment(text, { sourceCodeLocationInfo: true });

  function walkChildren(
    children: DefaultTreeAdapterTypes.ChildNode[],
    parentElement: ParseMapElement | null,
    ancestors: ParseMapElement[],
  ): void {
    let siblingCounter = 0;

    for (const child of children) {
      if (isText(child)) {
        if (parentElement && child.sourceCodeLocation) {
          const from = offsetTable[child.sourceCodeLocation.startOffset];
          const to = offsetTable[child.sourceCodeLocation.endOffset];
          if (to > from) {
            parentElement.textSpans.push({ from, to });
          }
        }
        continue;
      }

      if (!isElement(child)) {
        continue;
      }

      const loc = child.sourceCodeLocation;
      // Skip synthetic elements implicitly inserted by HTML5 tree construction (e.g. implied <tbody>).
      if (!loc || !loc.startTag) {
        if (child.childNodes && child.childNodes.length > 0) {
          walkChildren(child.childNodes, parentElement, ancestors);
        }
        continue;
      }

      const tag = child.tagName.toLowerCase();
      const idx = siblingCounter++;
      const parentId = parentElement ? parentElement.sectionId : null;
      const sectionId = parentId ? `${parentId}/${tag}[${idx}]` : `/${tag}[${idx}]`;
      const attrs = toSafeAttrs(child.attrs);
      const hidden = isHiddenByAttrs(tag, attrs) || Boolean(parentElement?.hidden);

      const openTagSpan: ByteSpan = {
        from: offsetTable[loc.startTag.startOffset],
        to: offsetTable[loc.startTag.endOffset],
      };
      const closeTagSpan: ByteSpan | null = loc.endTag
        ? {
            from: offsetTable[loc.endTag.startOffset],
            to: offsetTable[loc.endTag.endOffset],
          }
        : null;
      const span: ByteSpan = {
        from: offsetTable[loc.startOffset],
        to: offsetTable[loc.endOffset],
      };
      const innerSpan: ByteSpan = closeTagSpan
        ? { from: openTagSpan.to, to: closeTagSpan.from }
        : { from: openTagSpan.to, to: span.to };

      const element: ParseMapElement = {
        sectionId,
        parentId,
        tag,
        span,
        innerSpan,
        openTagSpan,
        closeTagSpan,
        textSpans: [],
        hidden,
        hasHiddenDescendant: false,
        attrs,
      };

      elements.push(element);
      elementsById.set(sectionId, element);

      if (hidden) {
        for (const ancestor of ancestors) {
          ancestor.hasHiddenDescendant = true;
        }
      }

      if (child.childNodes && child.childNodes.length > 0) {
        ancestors.push(element);
        walkChildren(child.childNodes, element, ancestors);
        ancestors.pop();
      }
    }
  }

  walkChildren(fragment.childNodes, null, []);

  return {
    revision: options.revision ?? 'rev-0',
    bufferVersion: options.bufferVersion ?? 0,
    byteLength: contentBytes.byteLength,
    bom,
    contentBytes,
    elements,
    elementsById,
    indivisible,
  };
}

/**
 * Search for `snippet` inside `input` using exact UTF-8 byte matching.
 * Returns `unique`, `ambiguous` with all candidates, or `not_found`.
 */
export function findSnippet(input: Uint8Array | string, snippet: string): SnippetMatchResult {
  const { contentBytes } = stripBom(input);
  const needle = utf8Encoder.encode(snippet);
  if (needle.byteLength === 0) {
    return { status: 'not_found' };
  }

  const candidates: ByteSpan[] = [];
  for (let i = 0; i <= contentBytes.byteLength - needle.byteLength; i++) {
    let matched = true;
    for (let j = 0; j < needle.byteLength; j++) {
      if (contentBytes[i + j] !== needle[j]) {
        matched = false;
        break;
      }
    }
    if (matched) {
      candidates.push({ from: i, to: i + needle.byteLength });
    }
  }

  if (candidates.length === 1) {
    return { status: 'unique', span: candidates[0] };
  }
  if (candidates.length > 1) {
    return { status: 'ambiguous', candidates };
  }
  return { status: 'not_found' };
}
