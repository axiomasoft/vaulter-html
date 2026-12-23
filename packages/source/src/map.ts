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

const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const HIDDEN_TAGS = new Set(['script', 'style', 'template', 'noscript']);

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
  if ('hidden' in attrs) {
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

function parseRawAttrs(rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex =
    /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(rawAttrs)) !== null) {
    const name = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[name] = value;
  }
  return attrs;
}

function collectIndivisibleTokens(text: string, contentBytes: Uint8Array): IndivisibleToken[] {
  const tokens: IndivisibleToken[] = [];

  // CRLF byte pairs
  for (let i = 0; i < contentBytes.length - 1; i++) {
    if (contentBytes[i] === 0x0d && contentBytes[i + 1] === 0x0a) {
      tokens.push({ kind: 'crlf', span: { from: i, to: i + 2 } });
      i++;
    }
  }

  // HTML entities: named, decimal, or hex
  const entityRegex = /&(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g;
  let match: RegExpExecArray | null;
  while ((match = entityRegex.exec(text)) !== null) {
    const from = utf16ToByteOffset(text, match.index);
    const to = utf16ToByteOffset(text, match.index + match[0].length);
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
  // UTF-8 continuation bytes have the bit pattern 10xxxxxx (0x80..0xBF).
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

/**
 * Build a byte-accurate parse map of HTML elements without injecting synthetic
 * attributes into the source. Byte spans are relative to content without BOM.
 */
export function buildParseMap(
  input: Uint8Array | string,
  options: BuildParseMapOptions = {},
): ParseMap {
  const { bom, contentBytes } = stripBom(input);
  const text = utf8Decoder.decode(contentBytes);
  const indivisible = collectIndivisibleTokens(text, contentBytes);

  const elements: ParseMapElement[] = [];
  const elementsById = new Map<string, ParseMapElement>();
  const stack: Array<{ element: ParseMapElement; siblingCounter: number }> = [];
  let rootSiblingCounter = 0;

  const tokenRegex =
    /<!--[\s\S]*?-->|<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>|<([a-zA-Z][a-zA-Z0-9-]*)(\s[^>]*?)?(\/?)>|([^<]+)/g;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(text)) !== null) {
    const startByte = utf16ToByteOffset(text, match.index);
    const endByte = utf16ToByteOffset(text, match.index + match[0].length);
    const closingTag = match[1]?.toLowerCase();
    const openingTag = match[2]?.toLowerCase();
    const rawAttrs = match[3] ?? '';
    const selfClosing = match[4] === '/';
    const textChunk = match[5];

    if (closingTag) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].element.tag === closingTag) {
          const el = stack[i].element;
          el.closeTagSpan = { from: startByte, to: endByte };
          el.innerSpan = { from: el.openTagSpan.to, to: startByte };
          el.span = { from: el.openTagSpan.from, to: endByte };
          stack.length = i;
          break;
        }
      }
      continue;
    }

    if (openingTag) {
      const parentEntry = stack.length > 0 ? stack[stack.length - 1] : null;
      const parentId = parentEntry ? parentEntry.element.sectionId : null;
      const idx = parentEntry ? parentEntry.siblingCounter++ : rootSiblingCounter++;
      const sectionId = parentId ? `${parentId}/${openingTag}[${idx}]` : `/${openingTag}[${idx}]`;
      const attrs = parseRawAttrs(rawAttrs);
      const hidden = isHiddenByAttrs(openingTag, attrs) || Boolean(parentEntry?.element.hidden);

      const element: ParseMapElement = {
        sectionId,
        parentId,
        tag: openingTag,
        span: { from: startByte, to: endByte },
        innerSpan: { from: endByte, to: endByte },
        openTagSpan: { from: startByte, to: endByte },
        closeTagSpan: null,
        textSpans: [],
        hidden,
        hasHiddenDescendant: false,
        attrs,
      };

      elements.push(element);
      elementsById.set(sectionId, element);

      if (hidden) {
        for (const ancestor of stack) {
          ancestor.element.hasHiddenDescendant = true;
        }
      }

      if (!VOID_TAGS.has(openingTag) && !selfClosing) {
        stack.push({ element, siblingCounter: 0 });
      }
      continue;
    }

    if (textChunk !== undefined && stack.length > 0) {
      const current = stack[stack.length - 1].element;
      if (endByte > startByte) {
        current.textSpans.push({ from: startByte, to: endByte });
      }
    }
  }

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
