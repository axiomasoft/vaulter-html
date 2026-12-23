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

it('keeps workspaces isolated and filters hidden documents before counting', function (): void {
    $dsn = sprintf(
        'pgsql:host=%s;port=%s;dbname=%s',
        getenv('DB_HOST') ?: '127.0.0.1',
        getenv('DB_PORT') ?: '5432',
        getenv('DB_DATABASE') ?: 'vaulter_html_test',
    );
    $pdo = new PDO($dsn, getenv('DB_USERNAME') ?: 'postgres', getenv('DB_PASSWORD') ?: 'postgres', [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
    ]);

    $migration = require dirname(__DIR__, 2) . '/database/migrations/0001_01_01_001201_create_markdown_links.php';
    $migration->down($pdo);
    $migration->up($pdo);

    $index = new MarkdownLinks($pdo);

    // Two workspaces with identical local document IDs
    $resolver = static fn (string $ws, string $title): ?string => match ($title) {
        'Смета' => 'doc-smeta',
        default => null,
    };

    $index->indexDocument('ws-a', 'doc-1', 1, 'См. [[Смета#Итог|проверить]]', $resolver);
    $index->indexDocument('ws-a', 'doc-secret', 1, 'Секрет [[Смета]]', $resolver);
    $index->indexDocument('ws-b', 'doc-1', 1, 'Другая компания [[Смета]]', $resolver);

    // Visible-only backlinks for ws-a must exclude doc-secret from both items and total
    $result = $index->backlinksFor(
        'ws-a',
        'doc-smeta',
        static fn (string $docId): bool => $docId !== 'doc-secret',
    );

    expect($result['total'])->toBe(1);
    expect($result['items'][0]['source_document_id'])->toBe('doc-1');

    // Rename updates display name by stable target_document_id
    $index->renameTarget('ws-a', 'doc-smeta', 'Смета-2026');
    $afterRename = $index->backlinksFor('ws-a', 'doc-smeta', static fn (): bool => true);
    expect($afterRename['total'])->toBe(2);
    expect($afterRename['items'][0]['target_display_name'])->toBe('Смета-2026');

    // Full rebuild into next index version matches incremental edges
    $newVersion = $index->rebuildWorkspace(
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
        'ws-a',
        'doc-smeta',
        static fn (string $docId): bool => $docId !== 'doc-secret',
    );
    expect($afterRebuild['total'])->toBe(1);
    expect($afterRebuild['items'][0]['source_document_id'])->toBe('doc-1');

    $migration->down($pdo);
});
