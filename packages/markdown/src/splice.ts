import type { MarkdownSourceMap } from './sourceMap.js';

export interface SpliceResult {
  ok: boolean;
  reason: string | null;
  fallback: 'none' | 'text-only';
  bytes: Uint8Array;
  changedRange: { startByte: number; endByte: number } | null;
}

const encoder = new TextEncoder();

export function roundTripBytes(sourceBytes: Uint8Array): Uint8Array {
  return sourceBytes.slice();
}

export function spliceBlock(
  sourceBytes: Uint8Array,
  map: MarkdownSourceMap,
  blockIndex: number,
  replacementContent: string,
): SpliceResult {
  if (sourceBytes.byteLength !== map.byteLength) {
    return {
      ok: false,
      reason: 'source-map-lost: byte length mismatch with current buffer',
      fallback: 'text-only',
      bytes: sourceBytes,
      changedRange: null,
    };
  }

  const block = map.blocks[blockIndex];
  if (!block || block.startByte < map.bomBytes || block.endByte > sourceBytes.byteLength) {
    return {
      ok: false,
      reason: 'source-map-lost: block index out of bounds',
      fallback: 'text-only',
      bytes: sourceBytes,
      changedRange: null,
    };
  }

  const replacementBytes = encoder.encode(replacementContent);
  const prefix = sourceBytes.subarray(0, block.startByte);
  const suffix = sourceBytes.subarray(block.endByte);
  const result = new Uint8Array(prefix.byteLength + replacementBytes.byteLength + suffix.byteLength);

  result.set(prefix, 0);
  result.set(replacementBytes, prefix.byteLength);
  result.set(suffix, prefix.byteLength + replacementBytes.byteLength);

  return {
    ok: true,
    reason: null,
    fallback: 'none',
    bytes: result,
    changedRange: {
      startByte: block.startByte,
      endByte: block.startByte + replacementBytes.byteLength,
    },
  };
}
