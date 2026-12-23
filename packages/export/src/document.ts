import type { StaticNode } from '../../source/src/staticTree.js';

export type SemanticIrNodeType =
  | 'document'
  | 'heading'
  | 'paragraph'
  | 'list'
  | 'listItem'
  | 'table'
  | 'tableRow'
  | 'tableCell'
  | 'image'
  | 'link'
  | 'text';

export const ALLOWED_IR_NODE_TYPES: ReadonlySet<SemanticIrNodeType> = new Set([
  'document',
  'heading',
  'paragraph',
  'list',
  'listItem',
  'table',
  'tableRow',
  'tableCell',
  'image',
  'link',
  'text',
]);

export const DEFAULT_MAX_IR_DEPTH = 32;

export interface SemanticIrNode {
  type: SemanticIrNodeType;
  text?: string;
  level?: number;
  width?: number;
  height?: number;
  colspan?: number;
  rowspan?: number;
  src?: string;
  alt?: string;
  href?: string;
  children?: SemanticIrNode[];
}

export interface SemanticIrDocument {
  type: 'document';
  children: SemanticIrNode[];
}

export interface DocxAdapter {
  /**
   * Accepts only a validated SemanticIrDocument (never raw HTML).
   */
  renderDocx(ir: SemanticIrDocument): Uint8Array;
}

function assertFinitePositive(value: unknown, field: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`Invalid IR numeric field "${field}": expected finite positive number`);
  }
  return value;
}

/**
 * Normalize and validate semantic IR node types, finite geometry, ranges, and
 * nesting depth before handing off to the DOCX adapter.
 */
export function normalizeIr(
  ir: SemanticIrDocument,
  maxDepth: number = DEFAULT_MAX_IR_DEPTH,
): SemanticIrDocument {
  function visit(node: SemanticIrNode, depth: number): SemanticIrNode {
    if (depth > maxDepth) {
      throw new Error(`IR nesting depth exceeds limit (${depth} > ${maxDepth})`);
    }
    if (!ALLOWED_IR_NODE_TYPES.has(node.type)) {
      throw new Error(`Unsupported IR node type: ${String(node.type)}`);
    }

    const out: SemanticIrNode = { type: node.type };

    if (node.text !== undefined) {
      out.text = String(node.text);
    }

    if (node.type === 'heading') {
      const level = node.level ?? 1;
      if (!Number.isInteger(level) || level < 1 || level > 6) {
        throw new Error(`Invalid heading level: ${String(level)}`);
      }
      out.level = level;
    }

    const width = assertFinitePositive(node.width, 'width');
    const height = assertFinitePositive(node.height, 'height');
    if (width !== undefined) out.width = width;
    if (height !== undefined) out.height = height;

    if (node.colspan !== undefined) {
      if (!Number.isInteger(node.colspan) || node.colspan < 1 || node.colspan > 100) {
        throw new Error(`Invalid table colspan: ${String(node.colspan)}`);
      }
      out.colspan = node.colspan;
    }
    if (node.rowspan !== undefined) {
      if (!Number.isInteger(node.rowspan) || node.rowspan < 1 || node.rowspan > 100) {
        throw new Error(`Invalid table rowspan: ${String(node.rowspan)}`);
      }
      out.rowspan = node.rowspan;
    }

    if (node.src !== undefined) out.src = node.src;
    if (node.alt !== undefined) out.alt = node.alt;
    if (node.href !== undefined) out.href = node.href;

    if (node.children) {
      out.children = node.children.map((child) => visit(child, depth + 1));
    }

    return out;
  }

  return visit(ir, 0) as SemanticIrDocument;
}

/**
 * Convert an HT01 static tree into a semantic IR document without executing
 * page code.
 */
export function buildSemanticIrFromStaticTree(
  nodes: Array<StaticNode | string>,
): SemanticIrDocument {
  function mapNode(node: StaticNode | string): SemanticIrNode {
    if (typeof node === 'string') {
      return { type: 'text', text: node };
    }
    const tag = node.tag.toLowerCase();
    if (/^h[1-6]$/.test(tag)) {
      return {
        type: 'heading',
        level: Number(tag[1]),
        children: node.children.map(mapNode),
      };
    }
    if (tag === 'ul' || tag === 'ol') {
      return { type: 'list', children: node.children.map(mapNode) };
    }
    if (tag === 'li') {
      return { type: 'listItem', children: node.children.map(mapNode) };
    }
    if (tag === 'table' || tag === 'thead' || tag === 'tbody' || tag === 'tfoot') {
      return { type: 'table', children: node.children.map(mapNode) };
    }
    if (tag === 'tr') {
      return { type: 'tableRow', children: node.children.map(mapNode) };
    }
    if (tag === 'td' || tag === 'th') {
      return {
        type: 'tableCell',
        colspan: node.attrs.colspan ? Number(node.attrs.colspan) : undefined,
        rowspan: node.attrs.rowspan ? Number(node.attrs.rowspan) : undefined,
        children: node.children.map(mapNode),
      };
    }
    if (tag === 'img') {
      return {
        type: 'image',
        src: node.attrs.src,
        alt: node.attrs.alt,
        width: node.attrs.width ? Number(node.attrs.width) : undefined,
        height: node.attrs.height ? Number(node.attrs.height) : undefined,
      };
    }
    return {
      type: 'paragraph',
      children: node.children.map(mapNode),
    };
  }

  return normalizeIr({
    type: 'document',
    children: nodes.map(mapNode),
  });
}

export function convertHtmlToDocxViaAdapter(
  ir: SemanticIrDocument,
  adapter: DocxAdapter,
): Uint8Array {
  const validated = normalizeIr(ir);
  return adapter.renderDocx(validated);
}
