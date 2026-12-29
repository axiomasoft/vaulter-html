import { describe, expect, it } from 'vitest';
import {
  extractWikiTags,
  extractWikiTargets,
  resolveWikiLinks,
  UNAVAILABLE_LINK_MESSAGE,
  type WikiNoteDescriptor,
} from '../src/wikiTargets.js';

describe('wiki targets and tags extraction', () => {
  it('parses target, fragment, alias and ignores code blocks/spans', () => {
    const md = [
      'See [[Смета#Итог|проверить]] for details.',
      '',
      'Inline code: `[[IgnoredInline]]` and [[RealLink]].',
      '',
      '```markdown',
      '[[IgnoredFence#Heading|Alias]]',
      '```',
      '',
      '~~~',
      '[[IgnoredTilde]]',
      '~~~',
    ].join('\n');

    const links = extractWikiTargets(md);
    expect(links).toHaveLength(2);

    expect(links[0].target).toBe('Смета');
    expect(links[0].fragment).toBe('Итог');
    expect(links[0].alias).toBe('проверить');

    expect(links[1].target).toBe('RealLink');
    expect(links[1].fragment).toBeNull();
    expect(links[1].alias).toBeNull();
  });

  it('isolates workspaces and hides denied targets behind unavailable message', () => {
    const notes: WikiNoteDescriptor[] = [
      { id: 'ws1-1', workspaceId: 'ws1', title: 'Смета', folder: 'a' },
      { id: 'ws2-1', workspaceId: 'ws2', title: 'Смета', folder: 'a' },
      { id: 'ws1-2', workspaceId: 'ws1', title: 'Секрет', folder: 'private' },
    ];

    const links = extractWikiTargets('[[Смета#Итог|проверить]] [[Секрет]] [[НетТакой]]');
    const resolved = resolveWikiLinks(links, 'ws1', notes, (n) => n.id !== 'ws1-2');

    expect(resolved[0].status).toBe('resolved');
    expect(resolved[0].candidates[0].id).toBe('ws1-1');

    // Denied and missing both present the same UI status and message
    expect(resolved[1].status).toBe('unavailable');
    expect(resolved[1].internalReason).toBe('denied');
    expect(resolved[1].candidates).toHaveLength(0);
    expect(resolved[1].message).toBe(UNAVAILABLE_LINK_MESSAGE);

    expect(resolved[2].status).toBe('unavailable');
    expect(resolved[2].internalReason).toBe('not_found');
    expect(resolved[2].candidates).toHaveLength(0);
    expect(resolved[2].message).toBe(UNAVAILABLE_LINK_MESSAGE);
  });

  it('returns ambiguous when multiple visible notes share a title', () => {
    const notes: WikiNoteDescriptor[] = [
      { id: 'd1', workspaceId: 'ws1', title: 'Смета', folder: 'sales' },
      { id: 'd2', workspaceId: 'ws1', title: 'Смета', folder: 'ops' },
    ];

    const links = extractWikiTargets('[[Смета]]');
    const resolved = resolveWikiLinks(links, 'ws1', notes, () => true);

    expect(resolved[0].status).toBe('ambiguous');
    expect(resolved[0].candidates).toHaveLength(2);
  });

  it('extracts wiki tags ignoring code blocks and inline code', () => {
    const md = [
      'Text with #finance and #q4-2026.',
      'Inline `#ignored` code.',
      '```',
      '#also-ignored',
      '```',
    ].join('\n');

    expect(extractWikiTags(md)).toEqual(['finance', 'q4-2026']);
  });
});
