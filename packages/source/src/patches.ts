import { DEFAULT_MAX_SOURCE_BYTES } from './envelope.js';
import { buildParseMap, stripBom, validateByteSpan } from './map.js';

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: false });
const UTF8_BOM = new Uint8Array([0xef, 0xbb, 0xbf]);

export interface BytePatch {
  from: number;
  to: number;
  expected: string;
  text: string;
}

export interface PatchSet {
  workspaceId: string;
  resourceId: string;
  baseRevision: string;
  operationId: string;
  bufferVersion: number;
  patches: BytePatch[];
}

export interface ExpectedVersions {
  baseRevision: string;
  bufferVersion: number;
}

export type PatchErrorCode =
  | 'stale_revision'
  | 'stale_buffer'
  | 'non_integer_offset'
  | 'out_of_bounds'
  | 'invalid_range'
  | 'invalid_boundary'
  | 'expected_mismatch'
  | 'overlapping_patches'
  | 'ambiguous_insert'
  | 'exceeds_byte_budget';

export interface PatchError {
  code: PatchErrorCode;
  message: string;
  commandIndex?: number;
}

export type PatchValidationResult =
  | { ok: true; sorted: Array<{ patch: BytePatch; index: number }> }
  | { ok: false; error: PatchError };

export type ApplyPatchResult =
  | {
      ok: true;
      bytes: Uint8Array;
      contentBytes: Uint8Array;
      inversePatches: BytePatch[];
      nextBufferVersion: number;
    }
  | {
      ok: false;
      error: PatchError;
      bytes: Uint8Array;
    };

export interface ApplyPatchOptions {
  maxOutputBytes?: number;
}

/**
 * Validate a PatchSet against the current source bytes and expected versions.
 * Checks `baseRevision` and `bufferVersion` before inspecting patch spans or
 * preparing inverse intervals.
 */
export function validatePatchSet(
  sourceBytes: Uint8Array | string,
  patchSet: PatchSet,
  expected: ExpectedVersions,
  options: ApplyPatchOptions = {},
): PatchValidationResult {
  if (patchSet.baseRevision !== expected.baseRevision) {
    return {
      ok: false,
      error: {
        code: 'stale_revision',
        message: `Expected baseRevision ${expected.baseRevision}, got ${patchSet.baseRevision}`,
      },
    };
  }
  if (patchSet.bufferVersion !== expected.bufferVersion) {
    return {
      ok: false,
      error: {
        code: 'stale_buffer',
        message: `Expected bufferVersion ${expected.bufferVersion}, got ${patchSet.bufferVersion}`,
      },
    };
  }

  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_SOURCE_BYTES;
  const map = buildParseMap(sourceBytes, {
    revision: expected.baseRevision,
    bufferVersion: expected.bufferVersion,
  });

  const indexed = patchSet.patches.map((patch, index) => ({ patch, index }));
  let deltaBytes = 0;

  for (const { patch, index } of indexed) {
    const spanCheck = validateByteSpan(map, patch.from, patch.to);
    if (!spanCheck.ok) {
      return {
        ok: false,
        error: {
          code: spanCheck.code,
          commandIndex: index,
          message: `Invalid patch range [${patch.from}, ${patch.to}) at command ${index}: ${spanCheck.code}`,
        },
      };
    }

    const actual = utf8Decoder.decode(map.contentBytes.subarray(patch.from, patch.to));
    if (actual !== patch.expected) {
      return {
        ok: false,
        error: {
          code: 'expected_mismatch',
          commandIndex: index,
          message: `Expected fragment mismatch at command ${index}`,
        },
      };
    }

    const replacementBytes = utf8Encoder.encode(patch.text).byteLength;
    deltaBytes += replacementBytes - (patch.to - patch.from);
  }

  if (map.byteLength + deltaBytes > maxOutputBytes) {
    return {
      ok: false,
      error: {
        code: 'exceeds_byte_budget',
        message: `Result length ${map.byteLength + deltaBytes} exceeds budget ${maxOutputBytes}`,
      },
    };
  }

  const sorted = [...indexed].sort((a, b) => {
    if (a.patch.from !== b.patch.from) {
      return a.patch.from - b.patch.from;
    }
    return a.patch.to - b.patch.to;
  });

  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    if (prev.patch.to > curr.patch.from) {
      return {
        ok: false,
        error: {
          code: 'overlapping_patches',
          commandIndex: curr.index,
          message: `Patch ${curr.index} overlaps patch ${prev.index}`,
        },
      };
    }
    if (
      prev.patch.from === curr.patch.from &&
      prev.patch.to === prev.patch.from &&
      curr.patch.to === curr.patch.from
    ) {
      return {
        ok: false,
        error: {
          code: 'ambiguous_insert',
          commandIndex: curr.index,
          message: `Ambiguous multiple insertions at byte offset ${curr.patch.from}`,
        },
      };
    }
  }

  return { ok: true, sorted };
}

/**
 * Apply a PatchSet atomically in a single pass. If any validation check fails,
 * returns the untouched original bytes with zero partial edits.
 */
export function applyPatches(
  sourceBytes: Uint8Array | string,
  patchSet: PatchSet,
  expected: ExpectedVersions,
  options: ApplyPatchOptions = {},
): ApplyPatchResult {
  const original = typeof sourceBytes === 'string' ? utf8Encoder.encode(sourceBytes) : new Uint8Array(sourceBytes);
  const validation = validatePatchSet(original, patchSet, expected, options);
  if (!validation.ok) {
    return { ok: false, error: validation.error, bytes: original };
  }

  const { bom, contentBytes } = stripBom(original);
  const chunks: Uint8Array[] = [];
  const inversePatches: BytePatch[] = [];

  let cursor = 0;
  let runningDelta = 0;

  for (const { patch } of validation.sorted) {
    if (patch.from > cursor) {
      chunks.push(contentBytes.subarray(cursor, patch.from));
    }
    const replacementBytes = utf8Encoder.encode(patch.text);
    chunks.push(replacementBytes);

    const invFrom = patch.from + runningDelta;
    const invTo = invFrom + replacementBytes.byteLength;
    inversePatches.push({
      from: invFrom,
      to: invTo,
      expected: patch.text,
      text: patch.expected,
    });

    runningDelta += replacementBytes.byteLength - (patch.to - patch.from);
    cursor = patch.to;
  }

  if (cursor < contentBytes.byteLength) {
    chunks.push(contentBytes.subarray(cursor));
  }

  const contentTotal = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const newContent = new Uint8Array(contentTotal);
  let offset = 0;
  for (const chunk of chunks) {
    newContent.set(chunk, offset);
    offset += chunk.byteLength;
  }

  let outBytes = newContent;
  if (bom) {
    outBytes = new Uint8Array(UTF8_BOM.byteLength + newContent.byteLength);
    outBytes.set(UTF8_BOM, 0);
    outBytes.set(newContent, UTF8_BOM.byteLength);
  }

  return {
    ok: true,
    bytes: outBytes,
    contentBytes: newContent,
    inversePatches,
    nextBufferVersion: expected.bufferVersion + 1,
  };
}

/**
 * Construct an undo PatchSet from an applied result using its inverse byte coordinates.
 */
export function invertPatches(
  originalSet: PatchSet,
  inversePatches: BytePatch[],
  nextBufferVersion: number,
  operationId: string = `${originalSet.operationId}-undo`,
): PatchSet {
  return {
    workspaceId: originalSet.workspaceId,
    resourceId: originalSet.resourceId,
    baseRevision: originalSet.baseRevision,
    operationId,
    bufferVersion: nextBufferVersion,
    patches: inversePatches.map((p) => ({ ...p })),
  };
}
