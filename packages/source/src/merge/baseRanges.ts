import { buildUtf16ToByteTable } from '../map.js';

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export const DEFAULT_MAX_RANGES = 4096;
export const DEFAULT_MAX_TOKEN_PAIRS = 2_000_000;

export interface RangeEdit {
  from: number;
  to: number;
  expected: string;
  text: string;
}

export interface WitnessValidationOk {
  ok: true;
  edits: RangeEdit[];
}

export interface WitnessValidationError {
  ok: false;
  reason: 'invalid_boundary' | 'invalid_witness';
}

export type WitnessValidationResult = WitnessValidationOk | WitnessValidationError;

export interface DiffResultOk {
  ok: true;
  edits: RangeEdit[];
}

export interface DiffResultError {
  ok: false;
  reason: 'ambiguous_anchor' | 'limit_exceeded';
}

export type DiffResult = DiffResultOk | DiffResultError;

export interface BaseRangesOptions {
  maxRanges?: number;
  maxTokenPairs?: number;
}

export interface StrippedEnvelope {
  bom: boolean;
  body: string;
  bytes: Uint8Array;
}

export function stripLeadingBom(source: string): StrippedEnvelope {
  const bom = source.startsWith('\uFEFF');
  const body = bom ? source.slice(1) : source;
  return {
    bom,
    body,
    bytes: utf8Encoder.encode(body),
  };
}

export function restoreLeadingBom(body: string, bom: boolean): string {
  return bom ? '\uFEFF' + body : body;
}

export function isValidUtf8Boundary(bytes: Uint8Array, offset: number): boolean {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > bytes.length) {
    return false;
  }
  if (offset === 0 || offset === bytes.length) {
    return true;
  }
  // Continuation bytes in UTF-8 have top two bits 10 (0x80..0xbf)
  return (bytes[offset] & 0xc0) !== 0x80;
}

interface ByteRange {
  from: number;
  to: number;
}

/**
 * Collect indivisible HTML entity byte ranges in a single O(N) pass using a
 * precomputed UTF-16 -> UTF-8 byte offset table.
 */
function collectEntityByteRanges(text: string): ByteRange[] {
  const offsetTable = buildUtf16ToByteTable(text);
  const ranges: ByteRange[] = [];
  const entityRegex = /&(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/g;
  let match: RegExpExecArray | null;
  while ((match = entityRegex.exec(text)) !== null) {
    ranges.push({
      from: offsetTable[match.index],
      to: offsetTable[match.index + match[0].length],
    });
  }
  return ranges;
}

function isOffsetInsideAnyRange(ranges: readonly ByteRange[], offset: number): boolean {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const span = ranges[mid];
    if (offset <= span.from) {
      hi = mid - 1;
    } else if (offset >= span.to) {
      lo = mid + 1;
    } else {
      return true;
    }
  }
  return false;
}

function isValidTextBoundaryWithEntities(
  bytes: Uint8Array,
  entityRanges: readonly ByteRange[],
  offset: number,
): boolean {
  if (!isValidUtf8Boundary(bytes, offset)) {
    return false;
  }
  if (offset === 0 || offset === bytes.length) {
    return true;
  }
  // Do not split CRLF
  if (bytes[offset - 1] === 0x0d && bytes[offset] === 0x0a) {
    return false;
  }
  // Do not split an HTML entity (&name; or &#123; or &#x1a;)
  return !isOffsetInsideAnyRange(entityRanges, offset);
}

export function isValidTextBoundary(bytes: Uint8Array, text: string, offset: number): boolean {
  if (!isValidUtf8Boundary(bytes, offset)) {
    return false;
  }
  if (offset === 0 || offset === bytes.length) {
    return true;
  }
  if (bytes[offset - 1] === 0x0d && bytes[offset] === 0x0a) {
    return false;
  }
  const entityRanges = collectEntityByteRanges(text);
  return !isOffsetInsideAnyRange(entityRanges, offset);
}

export function validateWitness(
  baseBody: string,
  witness: readonly RangeEdit[],
): WitnessValidationResult {
  const bytes = utf8Encoder.encode(baseBody);
  const entityRanges = collectEntityByteRanges(baseBody);
  const edits: RangeEdit[] = [];

  for (const edit of witness) {
    if (
      !Number.isSafeInteger(edit.from) ||
      !Number.isSafeInteger(edit.to) ||
      edit.from < 0 ||
      edit.to < edit.from ||
      edit.to > bytes.length
    ) {
      return { ok: false, reason: 'invalid_boundary' };
    }
    if (
      !isValidTextBoundaryWithEntities(bytes, entityRanges, edit.from) ||
      !isValidTextBoundaryWithEntities(bytes, entityRanges, edit.to)
    ) {
      return { ok: false, reason: 'invalid_boundary' };
    }
    const actual = utf8Decoder.decode(bytes.subarray(edit.from, edit.to));
    if (actual !== edit.expected) {
      return { ok: false, reason: 'invalid_witness' };
    }
    edits.push({
      from: edit.from,
      to: edit.to,
      expected: edit.expected,
      text: edit.text,
    });
  }

  return { ok: true, edits };
}

export function applyRangeEdits(baseBody: string, edits: readonly RangeEdit[]): string {
  const sorted = [...edits].sort((a, b) => a.from - b.from || a.to - b.to);
  const bytes = utf8Encoder.encode(baseBody);
  const parts: string[] = [];
  let cursor = 0;

  for (const edit of sorted) {
    parts.push(utf8Decoder.decode(bytes.subarray(cursor, edit.from)));
    parts.push(edit.text);
    cursor = edit.to;
  }
  parts.push(utf8Decoder.decode(bytes.subarray(cursor)));
  return parts.join('');
}

interface Token {
  text: string;
  startByte: number;
  endByte: number;
}

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  const stickyEntityRe = /&(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/y;
  let byteOffset = 0;
  let i = 0;

  while (i < text.length) {
    // CRLF as single token
    if (text[i] === '\r' && text[i + 1] === '\n') {
      tokens.push({ text: '\r\n', startByte: byteOffset, endByte: byteOffset + 2 });
      byteOffset += 2;
      i += 2;
      continue;
    }

    // HTML entity as single token (O(1) sticky match, no O(N) substring copy)
    if (text[i] === '&') {
      stickyEntityRe.lastIndex = i;
      const entityMatch = stickyEntityRe.exec(text);
      if (entityMatch) {
        const tok = entityMatch[0];
        const len = tok.length; // ASCII entity characters are 1 byte each in UTF-8
        tokens.push({ text: tok, startByte: byteOffset, endByte: byteOffset + len });
        byteOffset += len;
        i += tok.length;
        continue;
      }
    }

    // Numeric sequence as single token (so 100 -> 130 and 100 -> 140 share same span)
    if (text[i] >= '0' && text[i] <= '9') {
      let j = i + 1;
      while (j < text.length && text[j] >= '0' && text[j] <= '9') {
        j++;
      }
      const tok = text.slice(i, j);
      const len = tok.length; // ASCII digits are 1 byte each
      tokens.push({ text: tok, startByte: byteOffset, endByte: byteOffset + len });
      byteOffset += len;
      i = j;
      continue;
    }

    // Single Unicode code point (handles surrogate pairs like emoji)
    const cp = text.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    const len = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
    tokens.push({ text: ch, startByte: byteOffset, endByte: byteOffset + len });
    byteOffset += len;
    i += ch.length;
  }

  return tokens;
}

export function diffToBaseRanges(
  baseBody: string,
  targetBody: string,
  _profile: string,
  options: BaseRangesOptions = {},
): DiffResult {
  if (baseBody === targetBody) {
    return { ok: true, edits: [] };
  }

  const maxRanges = options.maxRanges ?? DEFAULT_MAX_RANGES;
  const maxTokenPairs = options.maxTokenPairs ?? DEFAULT_MAX_TOKEN_PAIRS;

  const baseTokens = tokenize(baseBody);
  const targetTokens = tokenize(targetBody);

  // Strip common prefix
  let prefixLen = 0;
  const minLen = Math.min(baseTokens.length, targetTokens.length);
  while (prefixLen < minLen && baseTokens[prefixLen].text === targetTokens[prefixLen].text) {
    prefixLen++;
  }

  // Strip common suffix
  let baseEnd = baseTokens.length;
  let targetEnd = targetTokens.length;
  while (
    baseEnd > prefixLen &&
    targetEnd > prefixLen &&
    baseTokens[baseEnd - 1].text === targetTokens[targetEnd - 1].text
  ) {
    baseEnd--;
    targetEnd--;
  }

  const baseMid = baseTokens.slice(prefixLen, baseEnd);
  const targetMid = targetTokens.slice(prefixLen, targetEnd);

  const baseStartByte =
    prefixLen < baseTokens.length
      ? baseTokens[prefixLen].startByte
      : utf8Encoder.encode(baseBody).length;

  if (baseMid.length === 0 || targetMid.length === 0) {
    const from = baseStartByte;
    const to = baseMid.length > 0 ? baseMid[baseMid.length - 1].endByte : from;
    const expected = baseMid.map((t) => t.text).join('');
    const text = targetMid.map((t) => t.text).join('');
    return { ok: true, edits: [{ from, to, expected, text }] };
  }

  // Check token-pair budget before allocating LCS matrix
  if (baseMid.length * targetMid.length > maxTokenPairs) {
    return { ok: false, reason: 'limit_exceeded' };
  }

  const m = baseMid.length;
  const n = targetMid.length;

  // Compute LCS table
  const dp: Int32Array[] = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (baseMid[i].text === targetMid[j].text) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  // Walk LCS to extract contiguous differing spans
  const edits: RangeEdit[] = [];
  let i = 0;
  let j = 0;
  while (i < m || j < n) {
    if (i < m && j < n && baseMid[i].text === targetMid[j].text) {
      i++;
      j++;
      continue;
    }

    const startI = i;
    const startJ = j;

    while (i < m || j < n) {
      if (i < m && j < n && baseMid[i].text === targetMid[j].text) {
        break;
      }
      if (i < m && (j === n || dp[i + 1][j] >= dp[i][j + 1])) {
        i++;
      } else {
        j++;
      }
    }

    const from = startI < m ? baseMid[startI].startByte : baseMid[m - 1].endByte;
    const to = i > startI ? baseMid[i - 1].endByte : from;
    const expected = baseMid
      .slice(startI, i)
      .map((t) => t.text)
      .join('');
    const text = targetMid
      .slice(startJ, j)
      .map((t) => t.text)
      .join('');

    edits.push({ from, to, expected, text });
    if (edits.length > maxRanges) {
      return { ok: false, reason: 'limit_exceeded' };
    }
  }

  return { ok: true, edits };
}
