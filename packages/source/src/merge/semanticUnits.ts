import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5';
import type { RangeEdit } from './baseRanges.js';

const utf8Encoder = new TextEncoder();

export interface SemanticConflict {
  code: string;
  path: string;
}

export interface ProtectedUnit {
  id: string;
  kind: 'frontmatter' | 'fence';
  from: number;
  to: number;
}

/**
 * Find Markdown protected units in base text (YAML frontmatter and fenced code blocks).
 */
export function findMarkdownProtectedUnits(baseBody: string): ProtectedUnit[] {
  const units: ProtectedUnit[] = [];

  // 1. YAML frontmatter at very start of document
  const fmMatch = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(baseBody);
  if (fmMatch) {
    units.push({
      id: 'frontmatter',
      kind: 'frontmatter',
      from: 0,
      to: utf8Encoder.encode(fmMatch[0]).length,
    });
  }

  // 2. Fenced code blocks (``` or ~~~)
  let fenceIndex = 0;
  const searchPos = fmMatch ? fmMatch[0].length : 0;
  const lines = baseBody.slice(searchPos).split(/(\r?\n)/);
  let lineByteOffset = utf8Encoder.encode(baseBody.slice(0, searchPos)).length;
  let openMarker: string | null = null;
  let openStartByte = 0;

  for (let i = 0; i < lines.length; i += 2) {
    const line = lines[i];
    const eol = lines[i + 1] ?? '';
    const lineBytes = utf8Encoder.encode(line + eol).length;

    const markerMatch = /^(`{3,}|~{3,})/.exec(line);
    if (openMarker === null && markerMatch) {
      openMarker = markerMatch[1][0];
      openStartByte = lineByteOffset;
    } else if (
      openMarker !== null &&
      markerMatch &&
      markerMatch[1][0] === openMarker &&
      line.trim().length === markerMatch[1].length
    ) {
      fenceIndex++;
      units.push({
        id: `fence-${fenceIndex}`,
        kind: 'fence',
        from: openStartByte,
        to: lineByteOffset + lineBytes,
      });
      openMarker = null;
    }

    lineByteOffset += lineBytes;
  }

  return units;
}

function editTouchesUnit(edit: RangeEdit, unit: ProtectedUnit): boolean {
  if (edit.from === edit.to) {
    return edit.from >= unit.from && edit.from < unit.to;
  }
  return edit.from < unit.to && edit.to > unit.from;
}

/**
 * Check if both local and remote edit the same Markdown protected unit differently.
 */
export function detectMarkdownUnitConflicts(
  baseBody: string,
  localEdits: readonly RangeEdit[],
  remoteEdits: readonly RangeEdit[],
): SemanticConflict[] {
  const units = findMarkdownProtectedUnits(baseBody);
  const conflicts: SemanticConflict[] = [];

  for (const unit of units) {
    const lTouches = localEdits.filter((e) => editTouchesUnit(e, unit));
    const rTouches = remoteEdits.filter((e) => editTouchesUnit(e, unit));

    if (lTouches.length > 0 && rTouches.length > 0) {
      const lSig = JSON.stringify(lTouches);
      const rSig = JSON.stringify(rTouches);
      if (lSig !== rSig) {
        conflicts.push({
          code: 'protected_unit',
          path: `/units/${unit.id}`,
        });
      }
    }
  }

  return conflicts;
}

interface HtmlElementToken {
  tag: string;
  id: string | null;
  outer: string;
  inner: string;
  startIndex: number;
  endIndex: number;
}

function isElement(node: DefaultTreeAdapterTypes.ChildNode): node is DefaultTreeAdapterTypes.Element {
  return 'tagName' in node;
}

/**
 * Parse top-level HTML elements using `parse5` (`sourceCodeLocationInfo: true`),
 * handling nested same-tag elements, quoted `>` attributes, comments, and raw-text tags.
 */
function parseTopLevelElements(html: string): HtmlElementToken[] {
  const fragment = parseFragment(html, { sourceCodeLocationInfo: true });
  const elements: HtmlElementToken[] = [];

  for (const child of fragment.childNodes) {
    if (!isElement(child)) {
      continue;
    }
    const loc = child.sourceCodeLocation;
    if (!loc || !loc.startTag) {
      continue;
    }

    const idAttr = child.attrs.find((a) => a.name.toLowerCase() === 'id');
    const id = idAttr && idAttr.value.length > 0 ? idAttr.value : null;
    const outer = html.slice(loc.startOffset, loc.endOffset);
    const inner = loc.endTag
      ? html.slice(loc.startTag.endOffset, loc.endTag.startOffset)
      : html.slice(loc.startTag.endOffset, loc.endOffset);

    elements.push({
      tag: child.tagName.toLowerCase(),
      id,
      outer,
      inner,
      startIndex: loc.startOffset,
      endIndex: loc.endOffset,
    });
  }

  return elements;
}

/**
 * Detect HTML structural conflicts (move vs edit on identified elements)
 * and ambiguous anchors (duplicate identical sibling elements modified/deleted on both sides).
 */
export function detectHtmlStructuralConflicts(
  baseBody: string,
  localBody: string,
  remoteBody: string,
): SemanticConflict[] {
  const baseElems = parseTopLevelElements(baseBody);
  const localElems = parseTopLevelElements(localBody);
  const remoteElems = parseTopLevelElements(remoteBody);

  // 1. Check move-versus-edit on elements with explicit unique id
  const baseIdOrder = baseElems.map((e) => e.id).filter((id): id is string => id !== null);
  const localIdOrder = localElems.map((e) => e.id).filter((id): id is string => id !== null);
  const remoteIdOrder = remoteElems.map((e) => e.id).filter((id): id is string => id !== null);

  if (baseIdOrder.length >= 2) {
    const baseById = new Map(baseElems.filter((e) => e.id).map((e) => [e.id!, e]));
    const localById = new Map(localElems.filter((e) => e.id).map((e) => [e.id!, e]));
    const remoteById = new Map(remoteElems.filter((e) => e.id).map((e) => [e.id!, e]));

    const localReordered = baseIdOrder.join('\0') !== localIdOrder.join('\0');
    const remoteReordered = baseIdOrder.join('\0') !== remoteIdOrder.join('\0');

    if (localReordered || remoteReordered) {
      for (const id of baseIdOrder) {
        const bEl = baseById.get(id);
        const lEl = localById.get(id);
        const rEl = remoteById.get(id);
        if (!bEl || !lEl || !rEl) continue;

        const localMoved = baseIdOrder.indexOf(id) !== localIdOrder.indexOf(id);
        const remoteMoved = baseIdOrder.indexOf(id) !== remoteIdOrder.indexOf(id);
        const localEdited = bEl.inner !== lEl.inner;
        const remoteEdited = bEl.inner !== rEl.inner;

        if ((localMoved && remoteEdited) || (remoteMoved && localEdited)) {
          return [{ code: 'structure', path: `/elements/${id}` }];
        }
      }
    }
  }

  // 2. Check ambiguous anchor for duplicate identical sibling elements
  const baseCounts = new Map<string, number>();
  for (const el of baseElems) {
    if (el.id === null) {
      baseCounts.set(el.outer, (baseCounts.get(el.outer) ?? 0) + 1);
    }
  }

  for (const [outer, count] of baseCounts.entries()) {
    if (count < 2) continue;
    const localCount = localElems.filter((e) => e.outer === outer).length;
    const remoteCount = remoteElems.filter((e) => e.outer === outer).length;
    if (localCount !== count && remoteCount !== count) {
      return [{ code: 'ambiguous_anchor', path: '/source' }];
    }
  }

  return [];
}
