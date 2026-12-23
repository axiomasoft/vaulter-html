import type { MarkdownSourceMap } from './sourceMap.js';

export const TIPTAP_ALLOWED_NODES = [
  'doc',
  'paragraph',
  'heading',
  'bulletList',
  'orderedList',
  'listItem',
  'codeBlock',
  'blockquote',
  'hardBreak',
  'horizontalRule',
  'text',
] as const;

export interface ConversionLossItem {
  kind: 'table' | 'math-block' | 'raw-html' | 'diagram' | 'frontmatter' | 'image';
  startByte: number;
  endByte: number;
  line: number;
  reason: string;
}

export interface HubProjection {
  schema: 'vaulter/tiptap';
  allowedNodes: readonly string[];
  droppedKinds: ConversionLossItem['kind'][];
  sourceRevision: string | null;
}

export interface ManagedConversionResult {
  status: 'confirmation-required' | 'ready';
  managedDocumentCreated: boolean;
  managedDocumentCount: number;
  sourceRevision: string | null;
  losses: ConversionLossItem[];
  hubProjection: HubProjection | null;
}

export function detectConversionLosses(map: MarkdownSourceMap, sourceText?: string): ConversionLossItem[] {
  const losses: ConversionLossItem[] = [];

  for (const block of map.blocks) {
    if (block.kind === 'table') {
      losses.push({
        kind: 'table',
        startByte: block.startByte,
        endByte: block.endByte,
        line: block.startLine,
        reason: 'Fixed TipTap schema for vaulter/markdown does not include tables.',
      });
    } else if (block.kind === 'math-block') {
      losses.push({
        kind: 'math-block',
        startByte: block.startByte,
        endByte: block.endByte,
        line: block.startLine,
        reason: 'Math block is kept opaque in source mode and is not part of the fixed TipTap schema.',
      });
    } else if (block.kind === 'raw-html') {
      losses.push({
        kind: 'raw-html',
        startByte: block.startByte,
        endByte: block.endByte,
        line: block.startLine,
        reason: 'Raw HTML fragment is not represented in the fixed TipTap schema.',
      });
    } else if (block.kind === 'frontmatter') {
      losses.push({
        kind: 'frontmatter',
        startByte: block.startByte,
        endByte: block.endByte,
        line: block.startLine,
        reason: 'YAML frontmatter is excluded from AI and TipTap managed copy by default.',
      });
    } else if (
      block.kind === 'code-fence' &&
      (block.language === 'mermaid' || block.language === 'plantuml' || block.language === 'graphviz')
    ) {
      losses.push({
        kind: 'diagram',
        startByte: block.startByte,
        endByte: block.endByte,
        line: block.startLine,
        reason: `Diagram fence (${block.language}) is preserved as opaque source fragment.`,
      });
    }
  }

  if (sourceText && /!\[[^\]]*\]\([^)]+\)/.test(sourceText)) {
    losses.push({
      kind: 'image',
      startByte: 0,
      endByte: 0,
      line: 1,
      reason: 'Fixed TipTap schema for vaulter/markdown does not include images.',
    });
  }

  return losses;
}

export function inspectManagedConversion(
  map: MarkdownSourceMap,
  options: {
    confirmed?: boolean;
    sourceRevision?: string | null;
    existingManagedCount?: number;
    sourceText?: string;
  } = {},
): ManagedConversionResult {
  const existingManagedCount = options.existingManagedCount ?? 0;
  const sourceRevision = options.sourceRevision ?? null;
  const losses = detectConversionLosses(map, options.sourceText);

  if (options.confirmed !== true) {
    return {
      status: 'confirmation-required',
      managedDocumentCreated: false,
      managedDocumentCount: existingManagedCount,
      sourceRevision,
      losses,
      hubProjection: null,
    };
  }

  return {
    status: 'ready',
    managedDocumentCreated: true,
    managedDocumentCount: existingManagedCount + 1,
    sourceRevision,
    losses,
    hubProjection: {
      schema: 'vaulter/tiptap',
      allowedNodes: TIPTAP_ALLOWED_NODES,
      droppedKinds: Array.from(new Set(losses.map((item) => item.kind))),
      sourceRevision,
    },
  };
}
