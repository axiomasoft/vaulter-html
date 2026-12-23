import { stripBom, type ByteSpan, type ParseMap } from './map.js';

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

export interface SelectionRequest {
  sectionId: string;
  revision: string;
  bufferVersion: number;
  range?: ByteSpan;
}

export type SelectionErrorCode =
  | 'stale_revision'
  | 'stale_buffer'
  | 'target_not_found'
  | 'hidden_node'
  | 'hidden_descendant'
  | 'empty_intersection';

export type SelectionResult =
  | {
      ok: true;
      kind: 'html_section';
      sectionId: string;
      revision: string;
      bufferVersion: number;
      span: ByteSpan;
      text: string;
    }
  | {
      ok: false;
      code: SelectionErrorCode;
      message: string;
    };

/**
 * Resolve a selection to a read-only `html_section` projection.
 * Enforces revision/bufferVersion freshness and blocks reading hidden nodes
 * or ancestors containing hidden descendants.
 */
export function resolveSelection(
  sourceBytes: Uint8Array | string,
  map: ParseMap,
  request: SelectionRequest,
): SelectionResult {
  if (request.revision !== map.revision) {
    return {
      ok: false,
      code: 'stale_revision',
      message: `Expected revision ${map.revision}, got ${request.revision}`,
    };
  }
  if (request.bufferVersion !== map.bufferVersion) {
    return {
      ok: false,
      code: 'stale_buffer',
      message: `Expected bufferVersion ${map.bufferVersion}, got ${request.bufferVersion}`,
    };
  }

  const element = map.elementsById.get(request.sectionId);
  if (!element) {
    return {
      ok: false,
      code: 'target_not_found',
      message: `Section ${request.sectionId} not found`,
    };
  }
  if (element.hidden) {
    return {
      ok: false,
      code: 'hidden_node',
      message: `Section ${request.sectionId} is hidden and cannot be read`,
    };
  }
  if (element.hasHiddenDescendant) {
    return {
      ok: false,
      code: 'hidden_descendant',
      message: `Section ${request.sectionId} contains a hidden descendant and cannot be read`,
    };
  }

  const reqFrom = request.range ? request.range.from : element.innerSpan.from;
  const reqTo = request.range ? request.range.to : element.innerSpan.to;

  const from = Math.max(element.innerSpan.from, reqFrom);
  const to = Math.min(element.innerSpan.to, reqTo);

  if (from > to || (request.range && from === to)) {
    return {
      ok: false,
      code: 'empty_intersection',
      message: `Requested range does not intersect visible section ${request.sectionId}`,
    };
  }

  const { contentBytes } = stripBom(sourceBytes);
  const text = utf8Decoder.decode(contentBytes.subarray(from, to));

  return {
    ok: true,
    kind: 'html_section',
    sectionId: element.sectionId,
    revision: map.revision,
    bufferVersion: map.bufferVersion,
    span: { from, to },
    text,
  };
}
