import { stripBom, type ParseMap, type ParseMapElement } from './map.js';
import type { BytePatch, PatchSet } from './patches.js';

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

const ALLOWED_EDIT_ATTRS = new Set(['alt', 'title', 'width', 'height', 'colspan', 'rowspan', 'scope']);

export type HtmlOp =
  | { type: 'setText'; sectionId: string; text: string }
  | { type: 'replaceTextRange'; sectionId: string; from: number; to: number; expected: string; text: string }
  | { type: 'setAllowedAttribute'; sectionId: string; name: string; value: string }
  | { type: 'moveBlock'; sectionId: string; targetParentId: string }
  | { type: 'deleteBlock'; sectionId: string };

export interface CompileContext {
  workspaceId: string;
  resourceId: string;
  baseRevision: string;
  operationId: string;
  bufferVersion: number;
}

export type CompileOpsErrorCode =
  | 'stale_revision'
  | 'stale_buffer'
  | 'target_not_found'
  | 'hidden_target'
  | 'hidden_descendant'
  | 'disallowed_attribute'
  | 'invalid_move_target'
  | 'invalid_range'
  | 'expected_mismatch';

export type CompileOpsResult =
  | { ok: true; patchSet: PatchSet }
  | { ok: false; code: CompileOpsErrorCode; commandIndex?: number; message: string };

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isDescendantOf(map: ParseMap, candidateId: string, ancestorId: string): boolean {
  let current: ParseMapElement | undefined = map.elementsById.get(candidateId);
  while (current && current.parentId) {
    if (current.parentId === ancestorId) {
      return true;
    }
    current = map.elementsById.get(current.parentId);
  }
  return false;
}

/**
 * Compile high-level HTML operations into a validated byte-level PatchSet.
 */
export function compileOps(
  sourceBytes: Uint8Array | string,
  map: ParseMap,
  ops: HtmlOp[],
  context: CompileContext,
): CompileOpsResult {
  if (context.baseRevision !== map.revision) {
    return {
      ok: false,
      code: 'stale_revision',
      message: `Expected baseRevision ${map.revision}, got ${context.baseRevision}`,
    };
  }
  if (context.bufferVersion !== map.bufferVersion) {
    return {
      ok: false,
      code: 'stale_buffer',
      message: `Expected bufferVersion ${map.bufferVersion}, got ${context.bufferVersion}`,
    };
  }

  const { contentBytes } = stripBom(sourceBytes);
  const patches: BytePatch[] = [];

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    const target = map.elementsById.get(op.sectionId);
    if (!target) {
      return {
        ok: false,
        code: 'target_not_found',
        commandIndex: i,
        message: `Element ${op.sectionId} not found`,
      };
    }

    if (target.hidden) {
      return {
        ok: false,
        code: 'hidden_target',
        commandIndex: i,
        message: `Cannot modify hidden element ${op.sectionId}`,
      };
    }
    if (target.hasHiddenDescendant) {
      return {
        ok: false,
        code: 'hidden_descendant',
        commandIndex: i,
        message: `Cannot modify ancestor ${op.sectionId} containing hidden descendant`,
      };
    }

    if (op.type === 'setText') {
      const expected = utf8Decoder.decode(contentBytes.subarray(target.innerSpan.from, target.innerSpan.to));
      patches.push({
        from: target.innerSpan.from,
        to: target.innerSpan.to,
        expected,
        text: escapeHtml(op.text),
      });
      continue;
    }

    if (op.type === 'replaceTextRange') {
      if (op.from < target.innerSpan.from || op.to > target.innerSpan.to || op.from > op.to) {
        return {
          ok: false,
          code: 'invalid_range',
          commandIndex: i,
          message: `Range [${op.from}, ${op.to}) is outside element ${op.sectionId}`,
        };
      }
      const actual = utf8Decoder.decode(contentBytes.subarray(op.from, op.to));
      if (actual !== op.expected) {
        return {
          ok: false,
          code: 'expected_mismatch',
          commandIndex: i,
          message: `Expected fragment mismatch in element ${op.sectionId}`,
        };
      }
      patches.push({
        from: op.from,
        to: op.to,
        expected: op.expected,
        text: escapeHtml(op.text),
      });
      continue;
    }

    if (op.type === 'setAllowedAttribute') {
      const attrName = op.name.toLowerCase();
      if (!ALLOWED_EDIT_ATTRS.has(attrName)) {
        return {
          ok: false,
          code: 'disallowed_attribute',
          commandIndex: i,
          message: `Attribute "${op.name}" is not allowed`,
        };
      }
      const openTagRaw = utf8Decoder.decode(contentBytes.subarray(target.openTagSpan.from, target.openTagSpan.to));
      const escapedValue = escapeHtml(op.value);
      const attrPattern = new RegExp(`\\b${attrName}\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s"'=<>` + '`' + `]+)`, 'i');
      const updatedTag = attrPattern.test(openTagRaw)
        ? openTagRaw.replace(attrPattern, `${attrName}="${escapedValue}"`)
        : openTagRaw.replace(/(\s*\/?>)$/, ` ${attrName}="${escapedValue}"$1`);
      patches.push({
        from: target.openTagSpan.from,
        to: target.openTagSpan.to,
        expected: openTagRaw,
        text: updatedTag,
      });
      continue;
    }

    if (op.type === 'deleteBlock') {
      const expected = utf8Decoder.decode(contentBytes.subarray(target.span.from, target.span.to));
      patches.push({
        from: target.span.from,
        to: target.span.to,
        expected,
        text: '',
      });
      continue;
    }

    if (op.type === 'moveBlock') {
      if (op.targetParentId === op.sectionId || isDescendantOf(map, op.targetParentId, op.sectionId)) {
        return {
          ok: false,
          code: 'invalid_move_target',
          commandIndex: i,
          message: `Cannot move ${op.sectionId} into itself or its descendant ${op.targetParentId}`,
        };
      }
      const destParent = map.elementsById.get(op.targetParentId);
      if (!destParent) {
        return {
          ok: false,
          code: 'target_not_found',
          commandIndex: i,
          message: `Target parent ${op.targetParentId} not found`,
        };
      }
      if (destParent.hidden || destParent.hasHiddenDescendant) {
        return {
          ok: false,
          code: 'hidden_target',
          commandIndex: i,
          message: `Cannot move block into hidden target ${op.targetParentId}`,
        };
      }
      const blockText = utf8Decoder.decode(contentBytes.subarray(target.span.from, target.span.to));
      const insertAt = destParent.closeTagSpan ? destParent.closeTagSpan.from : destParent.span.to;
      patches.push({
        from: target.span.from,
        to: target.span.to,
        expected: blockText,
        text: '',
      });
      patches.push({
        from: insertAt,
        to: insertAt,
        expected: '',
        text: blockText,
      });
    }
  }

  return {
    ok: true,
    patchSet: {
      workspaceId: context.workspaceId,
      resourceId: context.resourceId,
      baseRevision: context.baseRevision,
      operationId: context.operationId,
      bufferVersion: context.bufferVersion,
      patches,
    },
  };
}
