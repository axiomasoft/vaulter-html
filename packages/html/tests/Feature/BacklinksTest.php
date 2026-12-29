<?php

declare(strict_types=1);

use Vaulter\Html\Index\MarkdownLinks;

it('extracts wiki targets ignoring fenced code and inline code', function (): void {
    $md = "See [[Смета#Итог|проверить]].\n`[[Ignored]]`\n```\n[[InFence]]\n```\n";
    $targets = MarkdownLinks::extractWikiTargets($md);

    expect($targets)->toHaveCount(1);
    expect($targets[0]['target'])->toBe('Смета');
    expect($targets[0]['fragment'])->toBe('Итог');
    expect($targets[0]['alias'])->toBe('проверить');
});

it('keeps tenants and workspaces isolated, filters hidden documents in SQL before counting, and avoids N+1 ACL calls', function (): void {
    $index = app(MarkdownLinks::class);

    $resolver = static fn (string $ws, string $title): ?string => match ($title) {
        'Смета' => 'doc-smeta',
        default => null,
    };

    // doc-1 has 3 links to doc-smeta; doc-2 has 1 link; doc-secret is hidden; ws-b & tenant-2 are isolated.
    $index->indexDocument('tenant-1', 'ws-a', 'doc-1', 1, 'См. [[Смета#Итог|проверить]], [[Смета#Пункт2]], [[Смета#Пункт3]]', $resolver);
    $index->indexDocument('tenant-1', 'ws-a', 'doc-2', 1, 'Также [[Смета]]', $resolver);
    $index->indexDocument('tenant-1', 'ws-a', 'doc-secret', 1, 'Секрет [[Смета]]', $resolver);
    $index->indexDocument('tenant-1', 'ws-b', 'doc-1', 1, 'Другая компания [[Смета]]', $resolver);
    $index->indexDocument('tenant-2', 'ws-a', 'doc-1', 1, 'Другой арендатор [[Смета]]', $resolver);

    // Track per-document ACL invocations to verify zero N+1 on repeated links from doc-1.
    $aclChecks = [];
    $acl = static function (string $docId) use (&$aclChecks): bool {
        $aclChecks[$docId] = ($aclChecks[$docId] ?? 0) + 1;

        return $docId !== 'doc-secret';
    };

    // Paginate with limit=2 using keyset cursor.
    $page1 = $index->backlinksFor('tenant-1', 'ws-a', 'doc-smeta', $acl, limit: 2);
    expect($page1['total'])->toBe(4);
    expect($page1['items'])->toHaveCount(2);
    expect($page1['next_cursor'])->not->toBeNull();
    // doc-1 had 3 backlinks, but ACL was evaluated ONLY ONCE for doc-1!
    expect($aclChecks['doc-1'])->toBe(1);
    expect($aclChecks['doc-secret'])->toBe(1);

    $page2 = $index->backlinksFor(
        'tenant-1',
        'ws-a',
        'doc-smeta',
        static fn (string $docId): bool => $docId !== 'doc-secret',
        limit: 2,
        cursor: $page1['next_cursor'],
    );
    expect($page2['total'])->toBe(4);
    expect($page2['items'])->toHaveCount(2);
    expect($page2['next_cursor'])->toBeNull();
    expect($page2['items'][1]['source_document_id'])->toBe('doc-2');

    // Denied target returns zero total and empty items without leaking hidden sources.
    $deniedTarget = $index->backlinksFor('tenant-1', 'ws-a', 'doc-smeta', static fn (): bool => false);
    expect($deniedTarget['total'])->toBe(0);
    expect($deniedTarget['items'])->toBe([]);

    // Rename updates display name by stable target_document_id.
    $index->renameTarget('tenant-1', 'ws-a', 'doc-smeta', 'Смета-2026');
    $afterRename = $index->backlinksFor('tenant-1', 'ws-a', 'doc-smeta', static fn (): bool => true);
    expect($afterRename['total'])->toBe(5);
    expect($afterRename['items'][0]['target_display_name'])->toBe('Смета-2026');

    // Full rebuild into next index version matches incremental edges atomically.
    $newVersion = $index->rebuildWorkspace(
        'tenant-1',
        'ws-a',
        [
            ['document_id' => 'doc-1', 'revision' => 1, 'markdown' => 'См. [[Смета#Итог|проверить]]'],
            ['document_id' => 'doc-secret', 'revision' => 1, 'markdown' => 'Секрет [[Смета]]'],
        ],
        $resolver,
        10,
    );
    expect($newVersion)->toBe(2);

    $afterRebuild = $index->backlinksFor(
        'tenant-1',
        'ws-a',
        'doc-smeta',
        static fn (string $docId): bool => $docId !== 'doc-secret',
    );
    expect($afterRebuild['total'])->toBe(1);
    expect($afterRebuild['items'][0]['source_document_id'])->toBe('doc-1');
});
