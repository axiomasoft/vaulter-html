import { buildMarkdownSourceMap, type MarkdownSourceMap } from './sourceMap.js';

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

export const TIPTAP_RICH_TEXT_TABLE_NODES = [
  ...TIPTAP_ALLOWED_NODES,
  'table',
  'tableRow',
  'tableHeader',
  'tableCell',
] as const;

export interface TipTapMark {
  type: 'bold' | 'italic' | 'strike' | 'code' | 'link';
  attrs?: Record<string, string | null>;
}

export interface TipTapNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: TipTapMark[];
  content?: TipTapNode[];
}

export interface TipTapDocument {
  type: 'doc';
  content: TipTapNode[];
}

export interface ConversionLossItem {
  kind: 'table' | 'math-block' | 'raw-html' | 'diagram' | 'frontmatter' | 'image' | 'wiki-link';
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
  document?: TipTapDocument;
}

export interface ManagedConversionResult {
  status: 'confirmation-required' | 'ready';
  managedDocumentCreated: boolean;
  managedDocumentCount: number;
  sourceRevision: string | null;
  losses: ConversionLossItem[];
  hubProjection: HubProjection | null;
}

export interface MarkdownToTipTapOptions {
  /** Include table/tableRow/tableHeader/tableCell nodes (for vaulter/rich-text). Default false (vaulter/markdown fixed schema). */
  allowTables?: boolean;
}

export interface MarkdownToTipTapResult {
  document: TipTapDocument;
  losses: ConversionLossItem[];
}

const utf8Encoder = new TextEncoder();
const ALLOWED_LINK_SCHEMES = new Set(['http', 'https', 'mailto']);

/**
 * Sanitize link href matching Vaulter's TipTap LinkSchemeValidator:
 * strips ASCII control chars, rejects BiDi override code points, and allows only http/https/mailto.
 */
function sanitizeTipTapHref(rawHref: string): string | null {
  const stripped = rawHref.replace(/[\x00-\x1f\x7f]/g, '');
  if (/[\u202A-\u202E\u2066-\u2069]/.test(stripped)) {
    return null;
  }
  const normalized = stripped.trim();
  const match = /^([a-z][a-z0-9+.-]*):/i.exec(normalized);
  if (!match) {
    return null;
  }
  const scheme = match[1].toLowerCase();
  return ALLOWED_LINK_SCHEMES.has(scheme) ? normalized : null;
}

function parseInlineNodes(
  text: string,
  lineNumber: number,
  losses: ConversionLossItem[],
  baseByteOffset = 0,
): TipTapNode[] {
  if (text.length === 0) {
    return [];
  }

  const nodes: TipTapNode[] = [];
  const tokenRe =
    /(!\[[^\]]*\]\([^)]+\))|(\[\[[^\n\]]+\]\])|(`[^`]+`)|(\*\*[^*]+\*\*)|(~~[^~]+~~)|(\*[^*]+\*)|(\[[^\]]+\]\([^)]+\))/g;

  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(text)) !== null) {
    const token = match[0];
    const startIdx = match.index;

    if (startIdx > cursor) {
      const plain = text.slice(cursor, startIdx);
      if (plain.length > 0) {
        nodes.push({ type: 'text', text: plain });
      }
    }

    const tokenStartByte = baseByteOffset + utf8Encoder.encode(text.slice(0, startIdx)).byteLength;
    const tokenEndByte = tokenStartByte + utf8Encoder.encode(token).byteLength;

    if (token.startsWith('![')) {
      losses.push({
        kind: 'image',
        startByte: tokenStartByte,
        endByte: tokenEndByte,
        line: lineNumber,
        reason: 'Fixed TipTap schema for vaulter/markdown does not include images.',
      });
    } else if (token.startsWith('[[')) {
      const inner = token.slice(2, -2);
      const pipeIdx = inner.indexOf('|');
      const label = (pipeIdx !== -1 ? inner.slice(pipeIdx + 1) : inner).trim();
      losses.push({
        kind: 'wiki-link',
        startByte: tokenStartByte,
        endByte: tokenEndByte,
        line: lineNumber,
        reason: 'Wiki link downgraded to plain text in managed TipTap document.',
      });
      if (label.length > 0) {
        nodes.push({ type: 'text', text: label });
      }
    } else if (token.startsWith('`')) {
      const codeText = token.slice(1, -1);
      if (codeText.length > 0) {
        nodes.push({ type: 'text', text: codeText, marks: [{ type: 'code' }] });
      }
    } else if (token.startsWith('**')) {
      const boldText = token.slice(2, -2);
      if (boldText.length > 0) {
        nodes.push({ type: 'text', text: boldText, marks: [{ type: 'bold' }] });
      }
    } else if (token.startsWith('~~')) {
      const strikeText = token.slice(2, -2);
      if (strikeText.length > 0) {
        nodes.push({ type: 'text', text: strikeText, marks: [{ type: 'strike' }] });
      }
    } else if (token.startsWith('*')) {
      const italicText = token.slice(1, -1);
      if (italicText.length > 0) {
        nodes.push({ type: 'text', text: italicText, marks: [{ type: 'italic' }] });
      }
    } else {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (linkMatch) {
        const label = linkMatch[1];
        const safeHref = sanitizeTipTapHref(linkMatch[2]);
        if (safeHref !== null) {
          nodes.push({
            type: 'text',
            text: label,
            marks: [
              {
                type: 'link',
                attrs: {
                  href: safeHref,
                  target: null,
                  rel: null,
                  class: null,
                  title: null,
                },
              },
            ],
          });
        } else {
          nodes.push({ type: 'text', text: label });
        }
      }
    }

    cursor = startIdx + token.length;
  }

  if (cursor < text.length) {
    const tail = text.slice(cursor);
    if (tail.length > 0) {
      nodes.push({ type: 'text', text: tail });
    }
  }

  return nodes;
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

/**
 * Convert Markdown source text into a real TipTap ProseMirror JSON document
 * (`doc`, headings, paragraphs, bullet/ordered lists, code blocks, blockquotes,
 * horizontal rules, hard breaks, inline bold/italic/strike/code/link marks,
 * and optional GFM tables) plus an explicit lossless conversion loss report.
 */
export function markdownToTipTapDocument(
  markdownSource: string,
  options: MarkdownToTipTapOptions = {},
): MarkdownToTipTapResult {
  const allowTables = options.allowTables === true;
  const hasBom = markdownSource.startsWith('\uFEFF');
  const body = hasBom ? markdownSource.slice(1) : markdownSource;
  const bomOffset = hasBom ? 3 : 0;

  const rawLines = body.split(/\r\n|\n|\r/);
  const lineStartBytes: number[] = [];
  {
    let offset = bomOffset;
    let cursor = 0;
    for (let idx = 0; idx < rawLines.length; idx++) {
      lineStartBytes.push(offset);
      const lineText = rawLines[idx];
      cursor += lineText.length;
      let eolLen = 0;
      if (cursor < body.length) {
        if (body[cursor] === '\r' && body[cursor + 1] === '\n') {
          eolLen = 2;
          cursor += 2;
        } else {
          eolLen = 1;
          cursor += 1;
        }
      }
      offset += utf8Encoder.encode(lineText).byteLength + eolLen;
    }
    lineStartBytes.push(offset);
  }

  const blocks: TipTapNode[] = [];
  const losses: ConversionLossItem[] = [];
  let i = 0;

  // 1. Optional YAML frontmatter at line 1.
  if (rawLines.length > 0 && rawLines[0].trim() === '---') {
    let closeIdx = -1;
    for (let j = 1; j < rawLines.length; j++) {
      const t = rawLines[j].trim();
      if (t === '---' || t === '...') {
        closeIdx = j;
        break;
      }
    }
    if (closeIdx !== -1) {
      losses.push({
        kind: 'frontmatter',
        startByte: lineStartBytes[0],
        endByte: lineStartBytes[closeIdx + 1],
        line: 1,
        reason: 'YAML frontmatter is excluded from AI and TipTap managed copy by default.',
      });
      i = closeIdx + 1;
    }
  }

  while (i < rawLines.length) {
    const line = rawLines[i];
    const trimmed = line.trim();

    if (trimmed === '') {
      i++;
      continue;
    }

    // Fenced code block (``` or ~~~)
    const fenceMatch = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const language = fenceMatch[2].trim().split(/\s+/)[0] || null;
      const startLineIdx = i;
      const codeLines: string[] = [];
      const closeRe = new RegExp(`^\\s*${marker[0]}{${marker.length},}\\s*$`);
      i++;
      while (i < rawLines.length) {
        if (closeRe.test(rawLines[i])) {
          i++;
          break;
        }
        codeLines.push(rawLines[i]);
        i++;
      }

      if (language === 'mermaid' || language === 'plantuml' || language === 'graphviz') {
        losses.push({
          kind: 'diagram',
          startByte: lineStartBytes[startLineIdx],
          endByte: lineStartBytes[i],
          line: startLineIdx + 1,
          reason: `Diagram fence (${language}) is preserved as opaque source fragment.`,
        });
      }

      const codeText = codeLines.join('\n');
      const codeBlock: TipTapNode = {
        type: 'codeBlock',
        attrs: { language },
      };
      if (codeText.length > 0) {
        codeBlock.content = [{ type: 'text', text: codeText }];
      }
      blocks.push(codeBlock);
      continue;
    }

    // Display math block ($$ ... $$)
    if (trimmed.startsWith('$$')) {
      const startLineIdx = i;
      if (trimmed === '$$' || !trimmed.endsWith('$$') || trimmed.length === 2) {
        i++;
        while (i < rawLines.length) {
          if (rawLines[i].trim().endsWith('$$')) {
            i++;
            break;
          }
          i++;
        }
      } else {
        i++;
      }
      losses.push({
        kind: 'math-block',
        startByte: lineStartBytes[startLineIdx],
        endByte: lineStartBytes[i],
        line: startLineIdx + 1,
        reason: 'Math block is kept opaque in source mode and is not part of the fixed TipTap schema.',
      });
      continue;
    }

    // GFM Table
    if (
      line.includes('|') &&
      i + 1 < rawLines.length &&
      /^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(rawLines[i + 1])
    ) {
      const startLineIdx = i;
      const headerCells = splitTableRow(rawLines[i]);
      const bodyRows: string[][] = [];
      i += 2;
      while (i < rawLines.length && rawLines[i].includes('|') && rawLines[i].trim() !== '') {
        bodyRows.push(splitTableRow(rawLines[i]));
        i++;
      }

      if (allowTables) {
        const tableRows: TipTapNode[] = [
          {
            type: 'tableRow',
            content: headerCells.map((cellText) => ({
              type: 'tableHeader',
              attrs: { colspan: 1, rowspan: 1, colwidth: null, align: null },
              content: [
                {
                  type: 'paragraph',
                  content: parseInlineNodes(cellText, startLineIdx + 1, losses, lineStartBytes[startLineIdx]),
                },
              ],
            })),
          },
          ...bodyRows.map((rowCells, rowIdx) => ({
            type: 'tableRow',
            content: rowCells.map((cellText) => ({
              type: 'tableCell',
              attrs: { colspan: 1, rowspan: 1, colwidth: null, align: null },
              content: [
                {
                  type: 'paragraph',
                  content: parseInlineNodes(
                    cellText,
                    startLineIdx + 3 + rowIdx,
                    losses,
                    lineStartBytes[startLineIdx + 2 + rowIdx] ?? 0,
                  ),
                },
              ],
            })),
          })),
        ];
        blocks.push({ type: 'table', content: tableRows });
      } else {
        losses.push({
          kind: 'table',
          startByte: lineStartBytes[startLineIdx],
          endByte: lineStartBytes[i],
          line: startLineIdx + 1,
          reason: 'Fixed TipTap schema for vaulter/markdown does not include tables.',
        });
      }
      continue;
    }

    // Raw HTML block
    if (/^\s*<(?:[a-zA-Z][a-zA-Z0-9-]*|!--)/.test(line)) {
      losses.push({
        kind: 'raw-html',
        startByte: lineStartBytes[i],
        endByte: lineStartBytes[i + 1],
        line: i + 1,
        reason: 'Raw HTML fragment is not represented in the fixed TipTap schema.',
      });
      i++;
      continue;
    }

    // Horizontal rule
    if (/^\s{0,3}(?:[-*_]\s*){3,}$/.test(line)) {
      blocks.push({ type: 'horizontalRule' });
      i++;
      continue;
    }

    // ATX heading
    const headMatch = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(line);
    if (headMatch) {
      const level = headMatch[1].length;
      const headText = headMatch[2].replace(/\s+#+\s*$/, '').trimEnd();
      const content = parseInlineNodes(headText, i + 1, losses, lineStartBytes[i]);
      const headingNode: TipTapNode = { type: 'heading', attrs: { level } };
      if (content.length > 0) {
        headingNode.content = content;
      }
      blocks.push(headingNode);
      i++;
      continue;
    }

    // Blockquote
    if (/^\s{0,3}>\s?/.test(line)) {
      const quoteStart = i;
      const quoteLines: string[] = [];
      while (i < rawLines.length && /^\s{0,3}>\s?(.*)$/.test(rawLines[i])) {
        const qm = /^\s{0,3}>\s?(.*)$/.exec(rawLines[i])!;
        quoteLines.push(qm[1]);
        i++;
      }
      const quoteText = quoteLines.join('\n').trim();
      const content = parseInlineNodes(quoteText, quoteStart + 1, losses, lineStartBytes[quoteStart]);
      const para: TipTapNode = { type: 'paragraph' };
      if (content.length > 0) {
        para.content = content;
      }
      blocks.push({ type: 'blockquote', content: [para] });
      continue;
    }

    // Bullet list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: TipTapNode[] = [];
      while (i < rawLines.length && /^\s*[-*+]\s+(.*)$/.test(rawLines[i])) {
        const lm = /^\s*[-*+]\s+(.*)$/.exec(rawLines[i])!;
        const content = parseInlineNodes(lm[1], i + 1, losses, lineStartBytes[i]);
        const para: TipTapNode = { type: 'paragraph' };
        if (content.length > 0) {
          para.content = content;
        }
        items.push({ type: 'listItem', content: [para] });
        i++;
      }
      blocks.push({ type: 'bulletList', content: items });
      continue;
    }

    // Ordered list
    const olStartMatch = /^\s*(\d+)[.)]\s+/.exec(line);
    if (olStartMatch) {
      const startNum = Number(olStartMatch[1]);
      const items: TipTapNode[] = [];
      while (i < rawLines.length && /^\s*\d+[.)]\s+(.*)$/.test(rawLines[i])) {
        const lm = /^\s*\d+[.)]\s+(.*)$/.exec(rawLines[i])!;
        const content = parseInlineNodes(lm[1], i + 1, losses, lineStartBytes[i]);
        const para: TipTapNode = { type: 'paragraph' };
        if (content.length > 0) {
          para.content = content;
        }
        items.push({ type: 'listItem', content: [para] });
        i++;
      }
      blocks.push({
        type: 'orderedList',
        attrs: { start: startNum, type: null },
        content: items,
      });
      continue;
    }

    // Reference link definition
    if (/^\s*\[[^\]]+\]:\s+\S+/.test(line)) {
      i++;
      continue;
    }

    // Paragraph (consecutive non-block lines; trailing two spaces emit hardBreak)
    const paraStart = i;
    const paraNodes: TipTapNode[] = [];
    while (i < rawLines.length) {
      const cur = rawLines[i];
      if (
        cur.trim() === '' ||
        /^\s*(`{3,}|~{3,})/.test(cur) ||
        /^\s{0,3}#{1,6}\s+/.test(cur) ||
        /^\s{0,3}>\s?/.test(cur) ||
        /^\s*[-*+]\s+/.test(cur) ||
        /^\s*\d+[.)]\s+/.test(cur) ||
        cur.trim().startsWith('$$') ||
        /^\s*<(?:[a-zA-Z][a-zA-Z0-9-]*|!--)/.test(cur)
      ) {
        break;
      }

      const hardBreak = cur.endsWith('  ');
      const cleaned = hardBreak ? cur.slice(0, -2) : cur;
      const inline = parseInlineNodes(cleaned, i + 1, losses, lineStartBytes[i]);
      if (paraNodes.length > 0 && paraNodes[paraNodes.length - 1].type !== 'hardBreak') {
        paraNodes.push({ type: 'text', text: ' ' });
      }
      paraNodes.push(...inline);
      if (hardBreak) {
        paraNodes.push({ type: 'hardBreak' });
      }
      i++;
    }

    if (paraNodes.length > 0) {
      blocks.push({ type: 'paragraph', content: paraNodes });
    } else if (i === paraStart) {
      i++;
    }
  }

  if (blocks.length === 0) {
    blocks.push({ type: 'paragraph' });
  }

  return {
    document: {
      type: 'doc',
      content: blocks,
    },
    losses,
  };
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
    allowTables?: boolean;
  } = {},
): ManagedConversionResult {
  const existingManagedCount = options.existingManagedCount ?? 0;
  const sourceRevision = options.sourceRevision ?? null;
  const converted = options.sourceText !== undefined
    ? markdownToTipTapDocument(options.sourceText, { allowTables: options.allowTables })
    : null;
  const losses = converted ? converted.losses : detectConversionLosses(map, options.sourceText);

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
      allowedNodes: options.allowTables ? TIPTAP_RICH_TEXT_TABLE_NODES : TIPTAP_ALLOWED_NODES,
      droppedKinds: Array.from(new Set(losses.map((item) => item.kind))),
      sourceRevision,
      document: converted?.document,
    },
  };
}

export { buildMarkdownSourceMap };
