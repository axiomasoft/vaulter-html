<?php

declare(strict_types=1);

use Vaulter\Html\Operations\PinManifest;

it('commits manifest pins idempotently and rolls back on failure without new pins', function (): void {
    $dsn = sprintf(
        'pgsql:host=%s;port=%s;dbname=%s',
        getenv('DB_HOST') ?: '127.0.0.1',
        getenv('DB_PORT') ?: '5432',
        getenv('DB_DATABASE') ?: 'vaulter_html_test',
    );
    $pdo = new PDO(
        $dsn,
        getenv('DB_USERNAME') ?: 'postgres',
        getenv('DB_PASSWORD') ?: 'postgres',
        [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION],
    );

    $migration = require __DIR__ . '/../../database/migrations/0001_01_01_001200_create_html_asset_manifests.php';
    $migration->down($pdo);
    $migration->up($pdo);

    $op = new PinManifest();
    $entries = [
        [
            'assetId' => 'a1',
            'relativeName' => 'img/logo.png',
            'blobRef' => 'blob-1',
            'digest' => hash('sha256', 'png'),
            'mime' => 'image/png',
            'size' => 12,
        ],
    ];

    // Simulated failure before commit must leave zero new pins.
    expect(fn () => $op->execute($pdo, 'ws-1', 'doc-1', 0, $entries, 'attempt-fail', true))
        ->toThrow(RuntimeException::class);

    $afterFail = (int) $pdo->query('SELECT COUNT(*) FROM html_asset_pins')->fetchColumn();
    expect($afterFail)->toBe(0);

    // Commit and idempotent replay must not increment pin count.
    $first = $op->execute($pdo, 'ws-1', 'doc-1', 0, $entries, 'attempt-ok');
    $replay = $op->execute($pdo, 'ws-1', 'doc-1', 0, $entries, 'attempt-ok');

    expect($first['committed'])->toBeTrue();
    expect($first['pinnedCount'])->toBe(1);
    expect($replay['replayed'])->toBeTrue();
    expect($replay['pinnedCount'])->toBe(1);

    // Historical revision remains readable.
    $read = $op->readRevision($pdo, 'ws-1', 'doc-1', 1);
    expect($read)->not->toBeNull();
    expect($read['entries'][0]['relativeName'])->toBe('img/logo.png');
});
