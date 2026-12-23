import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractWikiTags,
  extractWikiTargets,
  resolveWikiLinks,
  UNAVAILABLE_LINK_MESSAGE,
  type WikiNoteDescriptor,
} from '../src/wikiTargets.ts';

test('extractWikiTargets parses target, fragment, alias and ignores code blocks/spans', () => {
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
  assert.equal(links.length, 2);

  assert.equal(links[0].target, 'Смета');
  assert.equal(links[0].fragment, 'Итог');
  assert.equal(links[0].alias, 'проверить');

  assert.equal(links[1].target, 'RealLink');
  assert.equal(links[1].fragment, null);
  assert.equal(links[1].alias, null);
});

test('resolveWikiLinks isolates workspaces and hides denied targets behind unavailable message', () => {
  const notes: WikiNoteDescriptor[] = [
    { id: 'ws1-1', workspaceId: 'ws1', title: 'Смета', folder: 'a' },
    { id: 'ws2-1', workspaceId: 'ws2', title: 'Смета', folder: 'a' },
    { id: 'ws1-2', workspaceId: 'ws1', title: 'Секрет', folder: 'private' },
  ];

  const links = extractWikiTargets('[[Смета#Итог|проверить]] [[Секрет]] [[НетТакой]]');

  const resolved = resolveWikiLinks(links, 'ws1', notes, (n) => n.id !== 'ws1-2');

  assert.equal(resolved[0].status, 'resolved');
  assert.equal(resolved[0].candidates[0].id, 'ws1-1');

  // Denied and missing both present the same UI status and message
  assert.equal(resolved[1].status, 'unavailable');
  assert.equal(resolved[1].internalReason, 'denied');
  assert.equal(resolved[1].candidates.length, 0);
  assert.equal(resolved[1].message, UNAVAILABLE_LINK_MESSAGE);

  assert.equal(resolved[2].status, 'unavailable');
  assert.equal(resolved[2].internalReason, 'not_found');
  assert.equal(resolved[2].candidates.length, 0);
  assert.equal(resolved[2].message, UNAVAILABLE_LINK_MESSAGE);
});

test('resolveWikiLinks returns ambiguous when multiple visible notes share a title', () => {
  const notes: WikiNoteDescriptor[] = [
    { id: 'd1', workspaceId: 'ws1', title: 'Смета', folder: 'sales' },
    { id: 'd2', workspaceId: 'ws1', title: 'Смета', folder: 'ops' },
  ];

  const links = extractWikiTargets('[[Смета]]');
  const resolved = resolveWikiLinks(links, 'ws1', notes, () => true);

  assert.equal(resolved[0].status, 'ambiguous');
  assert.equal(resolved[0].candidates.length, 2);
});

test('extractWikiTags ignores tags inside code blocks and inline code', () => {
  const md = [
    'Text with #finance and #q4-2026.',
    'Inline `#ignored` code.',
    '```',
    '#also-ignored',
    '```',
  ].join('\n');

  assert.deepEqual(extractWikiTags(md), ['finance', 'q4-2026']);
});
