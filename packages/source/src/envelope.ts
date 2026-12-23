export const DEFAULT_MAX_SOURCE_BYTES = 4 * 1024 * 1024; // 4 MiB

export type LineEndingStyle = 'lf' | 'crlf' | 'cr' | 'mixed' | 'none';
export type EncodingKind = 'utf-8' | 'unknown';
export type LineEol = '\n' | '\r\n' | '\r' | '';

export interface SourceLine {
  index: number;
  startByte: number;
  endByte: number;
  eol: LineEol;
  text: string;
}

export interface SourceEnvelope {
  encoding: EncodingKind;
  bom: boolean;
  lineEnding: LineEndingStyle;
  trailingNewline: boolean;
  byteLength: number;
  lines: SourceLine[];
  rawBytes: Uint8Array;
  exceedsByteBudget: boolean;
}

const UTF8_BOM = [0xef, 0xbb, 0xbf];
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
const utf8Encoder = new TextEncoder();

export function hasUtf8Bom(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 3 &&
    bytes[0] === UTF8_BOM[0] &&
    bytes[1] === UTF8_BOM[1] &&
    bytes[2] === UTF8_BOM[2]
  );
}

/**
 * Parse raw HTML source bytes while preserving UTF-8 BOM, per-line delimiters
 * (LF, CRLF, CR, or mixed), and trailing newline presence.
 */
export function parseSourceEnvelope(
  input: Uint8Array | string,
  maxBytes: number = DEFAULT_MAX_SOURCE_BYTES,
): SourceEnvelope {
  const rawBytes = typeof input === 'string' ? utf8Encoder.encode(input) : new Uint8Array(input);
  const byteLength = rawBytes.byteLength;
  const exceedsByteBudget = byteLength > maxBytes;
  const bom = hasUtf8Bom(rawBytes);
  const contentStart = bom ? 3 : 0;

  let encoding: EncodingKind = 'utf-8';
  try {
    utf8Decoder.decode(rawBytes.subarray(contentStart));
  } catch {
    encoding = 'unknown';
  }

  const lines: SourceLine[] = [];
  let seenLf = false;
  let seenCrlf = false;
  let seenCr = false;

  let lineStart = contentStart;
  let index = 0;

  for (let i = contentStart; i < rawBytes.length; i++) {
    const b = rawBytes[i];
    if (b === 0x0d) {
      const isCrlf = i + 1 < rawBytes.length && rawBytes[i + 1] === 0x0a;
      const eol: LineEol = isCrlf ? '\r\n' : '\r';
      if (isCrlf) {
        seenCrlf = true;
      } else {
        seenCr = true;
      }
      const textBytes = rawBytes.subarray(lineStart, i);
      const text = encoding === 'utf-8' ? utf8Decoder.decode(textBytes) : '';
      lines.push({
        index: index++,
        startByte: lineStart,
        endByte: isCrlf ? i + 2 : i + 1,
        eol,
        text,
      });
      if (isCrlf) {
        i++;
      }
      lineStart = i + 1;
    } else if (b === 0x0a) {
      seenLf = true;
      const textBytes = rawBytes.subarray(lineStart, i);
      const text = encoding === 'utf-8' ? utf8Decoder.decode(textBytes) : '';
      lines.push({
        index: index++,
        startByte: lineStart,
        endByte: i + 1,
        eol: '\n',
        text,
      });
      lineStart = i + 1;
    }
  }

  const trailingNewline = lineStart === rawBytes.length && lines.length > 0;
  if (lineStart < rawBytes.length) {
    const textBytes = rawBytes.subarray(lineStart);
    const text = encoding === 'utf-8' ? utf8Decoder.decode(textBytes) : '';
    lines.push({
      index: index++,
      startByte: lineStart,
      endByte: rawBytes.length,
      eol: '',
      text,
    });
  }

  const styles = Number(seenLf) + Number(seenCrlf) + Number(seenCr);
  let lineEnding: LineEndingStyle = 'none';
  if (styles > 1) {
    lineEnding = 'mixed';
  } else if (seenCrlf) {
    lineEnding = 'crlf';
  } else if (seenLf) {
    lineEnding = 'lf';
  } else if (seenCr) {
    lineEnding = 'cr';
  }

  return {
    encoding,
    bom,
    lineEnding,
    trailingNewline,
    byteLength,
    lines,
    rawBytes,
    exceedsByteBudget,
  };
}

/**
 * Serialize a SourceEnvelope back to bytes.
 * When `dirty` is false, returns the original untouched bytes identically.
 */
export function serializeSourceEnvelope(envelope: SourceEnvelope, dirty = false): Uint8Array {
  if (!dirty) {
    return new Uint8Array(envelope.rawBytes);
  }

  const parts: Uint8Array[] = [];
  if (envelope.bom) {
    parts.push(new Uint8Array(UTF8_BOM));
  }
  for (const line of envelope.lines) {
    parts.push(utf8Encoder.encode(line.text + line.eol));
  }

  const totalLength = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}
