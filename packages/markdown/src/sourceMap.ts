export type MarkdownBlockKind =
  | 'frontmatter'
  | 'heading'
  | 'list-item'
  | 'code-fence'
  | 'math-block'
  | 'table'
  | 'raw-html'
  | 'link-definition'
  | 'paragraph'
  | 'blank';

export interface MarkdownSourceBlock {
  index: number;
  kind: MarkdownBlockKind;
  startByte: number;
  endByte: number;
  startLine: number;
  endLine: number;
  eol: '\r\n' | '\n' | '\r' | '';
  indent: number;
  opaque: boolean;
  aiAllowed: boolean;
  language?: string;
}

export interface MarkdownSourceMap {
  hasBom: boolean;
  bomBytes: number;
  byteLength: number;
  blocks: MarkdownSourceBlock[];
}

interface RawLine {
  text: string;
  eol: '\r\n' | '\n' | '\r' | '';
  startByte: number;
  endByte: number;
  lineNumber: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: false });

export function hasUtf8Bom(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
}

function splitLinesWithBytes(text: string, baseOffset: number): RawLine[] {
  const lines: RawLine[] = [];
  let cursor = 0;
  let byteOffset = baseOffset;
  let lineNumber = 1;

  while (cursor < text.length) {
    let eolStart = cursor;
    while (eolStart < text.length && text[eolStart] !== '\n' && text[eolStart] !== '\r') {
      eolStart += 1;
    }

    let eol: '\r\n' | '\n' | '\r' | '' = '';
    let nextCursor = eolStart;
    if (eolStart < text.length) {
      if (text[eolStart] === '\r' && text[eolStart + 1] === '\n') {
        eol = '\r\n';
        nextCursor = eolStart + 2;
      } else if (text[eolStart] === '\n') {
        eol = '\n';
        nextCursor = eolStart + 1;
      } else {
        eol = '\r';
        nextCursor = eolStart + 1;
      }
    }

    const lineText = text.slice(cursor, eolStart);
    const fullBytes = encoder.encode(lineText + eol).byteLength;
    lines.push({
      text: lineText,
      eol,
      startByte: byteOffset,
      endByte: byteOffset + fullBytes,
      lineNumber,
    });

    byteOffset += fullBytes;
    cursor = nextCursor;
    lineNumber += 1;
  }

  return lines;
}

function isListItemLine(text: string): boolean {
  return /^(\s*)([-*+]|\d+[.)])\s+/.test(text);
}

function isTableSeparator(text: string): boolean {
  return /^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(text);
}

function isLinkDefinition(text: string): boolean {
  return /^\s*\[[^\]]+\]:\s+\S+/.test(text);
}

function leadingIndent(text: string): number {
  const match = text.match(/^(\s*)/);
  return match ? match[1].length : 0;
}

export function buildMarkdownSourceMap(sourceBytes: Uint8Array): MarkdownSourceMap {
  const bom = hasUtf8Bom(sourceBytes);
  const bomBytes = bom ? 3 : 0;
  const contentText = decoder.decode(bom ? sourceBytes.subarray(3) : sourceBytes);
  const lines = splitLinesWithBytes(contentText, bomBytes);
  const blocks: MarkdownSourceBlock[] = [];

  let i = 0;
  const pushBlock = (
    kind: MarkdownBlockKind,
    startIdx: number,
    endIdx: number,
    options?: { opaque?: boolean; aiAllowed?: boolean; language?: string; indent?: number },
  ): void => {
    const first = lines[startIdx];
    const last = lines[endIdx];
    blocks.push({
      index: blocks.length,
      kind,
      startByte: first.startByte,
      endByte: last.endByte,
      startLine: first.lineNumber,
      endLine: last.lineNumber,
      eol: last.eol,
      indent: options?.indent ?? leadingIndent(first.text),
      opaque: options?.opaque ?? false,
      aiAllowed: options?.aiAllowed ?? true,
      language: options?.language,
    });
  };

  // Optional YAML frontmatter at the very start of the document.
  if (lines.length > 0 && lines[0].text.trim() === '---') {
    let closeIdx = -1;
    for (let j = 1; j < lines.length; j += 1) {
      const trimmed = lines[j].text.trim();
      if (trimmed === '---' || trimmed === '...') {
        closeIdx = j;
        break;
      }
    }
    if (closeIdx !== -1) {
      pushBlock('frontmatter', 0, closeIdx, { opaque: true, aiAllowed: false });
      i = closeIdx + 1;
    }
  }

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.text.trim();

    if (trimmed === '') {
      pushBlock('blank', i, i);
      i += 1;
      continue;
    }

    const fenceMatch = line.text.match(/^(\s*)(`{3,}|~{3,})(.*)$/);
    if (fenceMatch) {
      const marker = fenceMatch[2];
      const lang = fenceMatch[3].trim().split(/\s+/)[0] || undefined;
      let endIdx = i;
      for (let j = i + 1; j < lines.length; j += 1) {
        endIdx = j;
        const closeRe = new RegExp(`^\\s*${marker[0]}{${marker.length},}\\s*$`);
        if (closeRe.test(lines[j].text)) {
          break;
        }
      }
      const isDiagram = lang === 'mermaid' || lang === 'plantuml' || lang === 'graphviz';
      pushBlock('code-fence', i, endIdx, { opaque: isDiagram, language: lang });
      i = endIdx + 1;
      continue;
    }

    if (trimmed.startsWith('$$')) {
      let endIdx = i;
      if (trimmed === '$$' || !trimmed.endsWith('$$') || trimmed.length === 2) {
        for (let j = i + 1; j < lines.length; j += 1) {
          endIdx = j;
          if (lines[j].text.trim().endsWith('$$')) {
            break;
          }
        }
      }
      pushBlock('math-block', i, endIdx, { opaque: true });
      i = endIdx + 1;
      continue;
    }

    if (
      line.text.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1].text)
    ) {
      let endIdx = i + 1;
      while (endIdx + 1 < lines.length && lines[endIdx + 1].text.includes('|') && lines[endIdx + 1].text.trim() !== '') {
        endIdx += 1;
      }
      pushBlock('table', i, endIdx, { opaque: true });
      i = endIdx + 1;
      continue;
    }

    if (/^\s*<(?:[a-zA-Z][a-zA-Z0-9-]*|!--)/.test(line.text)) {
      pushBlock('raw-html', i, i, { opaque: true });
      i += 1;
      continue;
    }

    if (isLinkDefinition(line.text)) {
      pushBlock('link-definition', i, i);
      i += 1;
      continue;
    }

    if (/^\s{0,3}#{1,6}\s+/.test(line.text)) {
      pushBlock('heading', i, i);
      i += 1;
      continue;
    }

    if (isListItemLine(line.text)) {
      pushBlock('list-item', i, i, { indent: leadingIndent(line.text) });
      i += 1;
      continue;
    }

    pushBlock('paragraph', i, i);
    i += 1;
  }

  return {
    hasBom: bom,
    bomBytes,
    byteLength: sourceBytes.byteLength,
    blocks,
  };
}

export interface BoundedTokenizerResult {
  withinBudget: boolean;
  byteLength: number;
  tokens: string[];
}

export function tokenizeBoundedBlock(blockText: string, maxBytes = 65_536): BoundedTokenizerResult {
  const byteLength = encoder.encode(blockText).byteLength;
  if (byteLength > maxBytes) {
    return {
      withinBudget: false,
      byteLength,
      tokens: [],
    };
  }

  return {
    withinBudget: true,
    byteLength,
    tokens: blockText.split(/(\s+)/).filter((token) => token.length > 0),
  };
}
