export const DEFAULT_MAX_NODES = 50_000;
export const DEFAULT_MAX_DEPTH = 128;

export interface ExcludedItem {
  kind: string;
  reason: string;
  path: string;
}

export interface StaticNode {
  tag: string;
  attrs: Record<string, string>;
  children: Array<StaticNode | string>;
}

export interface StaticTreeResult {
  nodes: Array<StaticNode | string>;
  excluded: ExcludedItem[];
  exceededBudget: boolean;
  nodeCount: number;
  maxDepthSeen: number;
}

const ALLOWED_TAGS = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'small',
  'mark',
  'ul',
  'ol',
  'li',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'caption',
  'pre',
  'code',
  'blockquote',
  'br',
  'hr',
  'img',
]);

const FORBIDDEN_REASONS: Record<string, string> = {
  script: 'Active scripts are excluded from static preview',
  style: 'Custom stylesheets are excluded from static preview',
  form: 'Interactive forms are excluded from static preview',
  input: 'Form controls are excluded from static preview',
  button: 'Interactive controls are excluded from static preview',
  select: 'Form controls are excluded from static preview',
  textarea: 'Form controls are excluded from static preview',
  iframe: 'Nested frames are excluded from static preview',
  frame: 'Nested frames are excluded from static preview',
  object: 'Plugins are excluded from static preview',
  embed: 'Plugins are excluded from static preview',
  applet: 'Plugins are excluded from static preview',
  svg: 'Inline SVG is excluded from static preview',
  base: 'Base URL overrides are excluded from static preview',
  meta: 'Document meta/redirect directives are excluded from static preview',
  link: 'External stylesheet and resource links are excluded from static preview',
  a: 'Navigation links are excluded from static preview',
};

const VOID_TAGS = new Set(['br', 'hr', 'img', 'meta', 'link', 'base', 'input', 'embed']);

const ALLOWED_ATTRS: Record<string, Set<string>> = {
  img: new Set(['alt', 'src', 'width', 'height']),
  th: new Set(['colspan', 'rowspan', 'scope']),
  td: new Set(['colspan', 'rowspan']),
};

function parseAttributes(rawAttrs: string, tag: string, path: string, excluded: ExcludedItem[]): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;

  while ((match = attrRegex.exec(rawAttrs)) !== null) {
    const name = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? '';

    if (name.startsWith('on')) {
      excluded.push({
        kind: `attr:${name}`,
        reason: 'Event handler attributes are excluded from static preview',
        path: `${path}@${name}`,
      });
      continue;
    }

    if (name === 'style') {
      excluded.push({
        kind: 'attr:style',
        reason: 'Inline custom styles are excluded from static preview',
        path: `${path}@style`,
      });
      continue;
    }

    if (name === 'href' || name === 'action' || name === 'formaction') {
      excluded.push({
        kind: `attr:${name}`,
        reason: 'Navigation and submission attributes are excluded from static preview',
        path: `${path}@${name}`,
      });
      continue;
    }

    const allowedForTag = ALLOWED_ATTRS[tag];
    if (allowedForTag && allowedForTag.has(name)) {
      if (tag === 'img' && name === 'src') {
        // Only allow safe re-encoded data URIs from HT03; exclude remote/script URLs.
        if (!/^data:image\/(png|jpeg|webp);base64,/i.test(value)) {
          excluded.push({
            kind: 'attr:src',
            reason: 'External or non-reencoded image source excluded from static preview',
            path: `${path}@src`,
          });
          continue;
        }
      }
      attrs[name] = value;
    }
  }

  return attrs;
}

/**
 * Build an allowlisted static preview tree from raw HTML without executing scripts
 * or performing network requests.
 */
export function buildStaticTree(
  html: string,
  options: { maxNodes?: number; maxDepth?: number } = {},
): StaticTreeResult {
  const maxNodes = options.maxNodes ?? DEFAULT_MAX_NODES;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;

  const excluded: ExcludedItem[] = [];
  const root: StaticNode = { tag: '#root', attrs: {}, children: [] };
  const stack: Array<{ node: StaticNode; path: string; skip: boolean }> = [
    { node: root, path: '/', skip: false },
  ];

  let nodeCount = 0;
  let maxDepthSeen = 0;
  let exceededBudget = false;

  const tokenRegex = /<!--[\s\S]*?-->|<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>|<([a-zA-Z][a-zA-Z0-9-]*)(\s[^>]*?)?(\/?)>|([^<]+)/g;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(html)) !== null) {
    if (nodeCount >= maxNodes) {
      exceededBudget = true;
      break;
    }

    const closingTag = match[1]?.toLowerCase();
    const openingTag = match[2]?.toLowerCase();
    const rawAttrs = match[3] ?? '';
    const selfClosing = match[4] === '/';
    const text = match[5];

    if (closingTag) {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].node.tag === closingTag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    if (openingTag) {
      const parent = stack[stack.length - 1];
      const depth = stack.length;
      if (depth > maxDepth) {
        exceededBudget = true;
        break;
      }
      if (depth > maxDepthSeen) {
        maxDepthSeen = depth;
      }

      const path = `${parent.path}${openingTag}[${parent.node.children.length}]`;
      const isForbidden = openingTag in FORBIDDEN_REASONS;
      const isAllowed = ALLOWED_TAGS.has(openingTag);

      if (parent.skip) {
        if (!VOID_TAGS.has(openingTag) && !selfClosing) {
          stack.push({ node: { tag: openingTag, attrs: {}, children: [] }, path, skip: true });
        }
        continue;
      }

      if (!isAllowed) {
        const reason =
          FORBIDDEN_REASONS[openingTag] ??
          `Unsupported element <${openingTag}> excluded from static preview`;
        excluded.push({
          kind: `tag:${openingTag}`,
          reason,
          path,
        });
        if (!VOID_TAGS.has(openingTag) && !selfClosing) {
          stack.push({
            node: { tag: openingTag, attrs: {}, children: [] },
            path,
            skip: isForbidden && openingTag !== 'a' && openingTag !== 'form',
          });
        }
        continue;
      }

      const attrs = parseAttributes(rawAttrs, openingTag, path, excluded);
      const node: StaticNode = { tag: openingTag, attrs, children: [] };
      parent.node.children.push(node);
      nodeCount++;

      if (!VOID_TAGS.has(openingTag) && !selfClosing) {
        stack.push({ node, path, skip: false });
      }
      continue;
    }

    if (text !== undefined) {
      const parent = stack[stack.length - 1];
      if (!parent.skip && text.length > 0) {
        parent.node.children.push(text);
        nodeCount++;
      }
    }
  }

  return {
    nodes: root.children,
    excluded,
    exceededBudget,
    nodeCount,
    maxDepthSeen,
  };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderStaticNodesToHtml(nodes: Array<StaticNode | string>): string {
  const parts: string[] = [];
  for (const node of nodes) {
    if (typeof node === 'string') {
      parts.push(escapeHtml(node));
      continue;
    }
    const attrStr = Object.entries(node.attrs)
      .map(([k, v]) => ` ${k}="${escapeHtml(v)}"`)
      .join('');
    if (VOID_TAGS.has(node.tag)) {
      parts.push(`<${node.tag}${attrStr}>`);
    } else {
      parts.push(`<${node.tag}${attrStr}>${renderStaticNodesToHtml(node.children)}</${node.tag}>`);
    }
  }
  return parts.join('');
}
