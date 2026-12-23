export interface WikiTarget {
  /** Raw target name before `#` and `|` (trimmed). */
  target: string;
  /** Optional heading/block fragment after `#`. */
  fragment: string | null;
  /** Optional display alias after `|`. */
  alias: string | null;
  /** UTF-16 start offset in the source text (inclusive). */
  start: number;
  /** UTF-16 end offset in the source text (exclusive). */
  end: number;
  /** Raw matched text including `[[` and `]]`. */
  raw: string;
}

export interface WikiNoteDescriptor {
  /** Stable document identifier (never matched by display name alone). */
  id: string;
  /** Workspace / company identifier for strict isolation. */
  workspaceId: string;
  /** Current display title / filename without extension. */
  title: string;
  /** Optional folder path for disambiguation. */
  folder?: string;
}

export type WikiResolveStatus = 'resolved' | 'ambiguous' | 'unavailable';

export interface WikiResolveResult {
  link: WikiTarget;
  /**
   * Internal status: distinguishes missing/ambiguous from denied targets
   * inside the service. In UI, missing and denied both render as unavailable.
   */
  status: WikiResolveStatus;
  /** Internal reason; must NOT be leaked to unauthorized callers. */
  internalReason: 'ok' | 'multiple_matches' | 'not_found' | 'denied';
  /** Visible candidate notes (empty for unavailable). */
  candidates: WikiNoteDescriptor[];
  /** UI-facing message when unavailable. */
  message: string | null;
}

export const UNAVAILABLE_LINK_MESSAGE = 'Ссылка недоступна';

/**
 * Extracts `[[Target#Fragment|Alias]]` wiki links from Markdown source while
 * ignoring fenced code blocks (``` / ~~~) and inline code spans (`...`).
 */
export function extractWikiTargets(markdown: string): WikiTarget[] {
  const results: WikiTarget[] = [];
  const len = markdown.length;
  let i = 0;
  let inFence: string | null = null;
  let atLineStart = true;

  while (i < len) {
    if (atLineStart) {
      let ws = i;
      while (ws < len && (markdown[ws] === ' ' || markdown[ws] === '\t')) {
        ws++;
      }
      if (ws - i <= 3) {
        const ch = markdown[ws];
        if (ch === '`' || ch === '~') {
          let runEnd = ws;
          while (runEnd < len && markdown[runEnd] === ch) {
            runEnd++;
          }
          const runLen = runEnd - ws;
          if (runLen >= 3) {
            const fence = markdown.slice(ws, runEnd);
            if (inFence === null) {
              inFence = fence;
            } else if (fence[0] === inFence[0] && fence.length >= inFence.length) {
              inFence = null;
            }
            const nl = markdown.indexOf('\n', runEnd);
            i = nl === -1 ? len : nl + 1;
            atLineStart = true;
            continue;
          }
        }
      }
      atLineStart = false;
    }

    const ch = markdown[i];

    if (ch === '\n') {
      i++;
      atLineStart = true;
      continue;
    }

    if (inFence !== null) {
      i++;
      continue;
    }

    // Inline code span: skip matching backtick run
    if (ch === '`') {
      let tickEnd = i;
      while (tickEnd < len && markdown[tickEnd] === '`') {
        tickEnd++;
      }
      const tickCount = tickEnd - i;
      const needle = '`'.repeat(tickCount);
      let searchFrom = tickEnd;
      let closed = false;
      while (searchFrom < len) {
        const found = markdown.indexOf(needle, searchFrom);
        if (found === -1) {
          break;
        }
        const after = found + tickCount;
        if (after >= len || markdown[after] !== '`') {
          i = after;
          closed = true;
          break;
        }
        searchFrom = after + 1;
      }
      if (!closed) {
        i = tickEnd;
      }
      continue;
    }

    // Wiki link: [[target#fragment|alias]]
    if (ch === '[' && i + 1 < len && markdown[i + 1] === '[') {
      const closeIdx = markdown.indexOf(']]', i + 2);
      if (closeIdx !== -1) {
        const inner = markdown.slice(i + 2, closeIdx);
        // Do not cross newlines inside a single wiki link
        if (!inner.includes('\n')) {
          const parsed = parseWikiInner(inner);
          if (parsed.target.length > 0) {
            results.push({
              target: parsed.target,
              fragment: parsed.fragment,
              alias: parsed.alias,
              start: i,
              end: closeIdx + 2,
              raw: markdown.slice(i, closeIdx + 2),
            });
          }
          i = closeIdx + 2;
          continue;
        }
      }
    }

    i++;
  }

  return results;
}

function parseWikiInner(inner: string): {
  target: string;
  fragment: string | null;
  alias: string | null;
} {
  let targetPart = inner;
  let alias: string | null = null;

  const pipeIdx = inner.indexOf('|');
  if (pipeIdx !== -1) {
    targetPart = inner.slice(0, pipeIdx);
    const trimmedAlias = inner.slice(pipeIdx + 1).trim();
    alias = trimmedAlias.length > 0 ? trimmedAlias : null;
  }

  let target = targetPart;
  let fragment: string | null = null;

  const hashIdx = targetPart.indexOf('#');
  if (hashIdx !== -1) {
    target = targetPart.slice(0, hashIdx);
    const trimmedFragment = targetPart.slice(hashIdx + 1).trim();
    fragment = trimmedFragment.length > 0 ? trimmedFragment : null;
  }

  return {
    target: target.trim(),
    fragment,
    alias,
  };
}

/**
 * Resolves wiki links strictly within a single workspace and caller-visible set.
 * Hidden targets are never returned, counted, or distinguished from missing ones
 * in the UI-facing `status`/`message`.
 */
export function resolveWikiLinks(
  links: WikiTarget[],
  workspaceId: string,
  allNotes: WikiNoteDescriptor[],
  isVisible: (note: WikiNoteDescriptor) => boolean,
): WikiResolveResult[] {
  const workspaceNotes = allNotes.filter((n) => n.workspaceId === workspaceId);

  return links.map((link) => {
    const normalizedTarget = link.target.toLowerCase();
    const matched = workspaceNotes.filter(
      (n) => n.title.trim().toLowerCase() === normalizedTarget,
    );
    const visible = matched.filter((n) => isVisible(n));

    if (visible.length === 1) {
      return {
        link,
        status: 'resolved',
        internalReason: 'ok',
        candidates: visible,
        message: null,
      };
    }

    if (visible.length > 1) {
      return {
        link,
        status: 'ambiguous',
        internalReason: 'multiple_matches',
        candidates: visible,
        message: null,
      };
    }

    return {
      link,
      status: 'unavailable',
      internalReason: matched.length > 0 ? 'denied' : 'not_found',
      candidates: [],
      message: UNAVAILABLE_LINK_MESSAGE,
    };
  });
}

/**
 * Extracts inline `#tag` tokens outside code blocks/spans for visible notes only.
 */
export function extractWikiTags(markdown: string): string[] {
  const tags = new Set<string>();
  const len = markdown.length;
  let i = 0;
  let inFence: string | null = null;
  let atLineStart = true;

  while (i < len) {
    if (atLineStart) {
      let ws = i;
      while (ws < len && (markdown[ws] === ' ' || markdown[ws] === '\t')) {
        ws++;
      }
      if (ws - i <= 3 && (markdown[ws] === '`' || markdown[ws] === '~')) {
        let runEnd = ws;
        while (runEnd < len && markdown[runEnd] === markdown[ws]) {
          runEnd++;
        }
        if (runEnd - ws >= 3) {
          const fence = markdown.slice(ws, runEnd);
          if (inFence === null) {
            inFence = fence;
          } else if (fence[0] === inFence[0] && fence.length >= inFence.length) {
            inFence = null;
          }
          const nl = markdown.indexOf('\n', runEnd);
          i = nl === -1 ? len : nl + 1;
          atLineStart = true;
          continue;
        }
      }
      atLineStart = false;
    }

    const ch = markdown[i];
    if (ch === '\n') {
      i++;
      atLineStart = true;
      continue;
    }
    if (inFence !== null) {
      i++;
      continue;
    }
    if (ch === '`') {
      let end = i;
      while (end < len && markdown[end] === '`') end++;
      const needle = '`'.repeat(end - i);
      const close = markdown.indexOf(needle, end);
      i = close === -1 ? end : close + needle.length;
      continue;
    }
    if (ch === '#' && (i === 0 || /\s/.test(markdown[i - 1]))) {
      let end = i + 1;
      while (end < len && /[\p{L}\p{N}_/-]/u.test(markdown[end])) {
        end++;
      }
      if (end > i + 1) {
        tags.add(markdown.slice(i + 1, end));
        i = end;
        continue;
      }
    }
    i++;
  }

  return Array.from(tags).sort();
}
