<?php

declare(strict_types=1);

use Vaulter\Html\Operations\ApplySourceMerge;

function createMergeTestSchema(\PDO $pdo): void
{
    $pdo->exec('DROP TABLE IF EXISTS html_merge_operations');
    $pdo->exec('DROP TABLE IF EXISTS html_asset_manifests');
    $pdo->exec('DROP TABLE IF EXISTS html_document_heads');

    $pdo->exec(
        'CREATE TABLE html_document_heads (
            workspace_id TEXT NOT NULL,
            document_id TEXT NOT NULL,
            revision INTEGER NOT NULL,
            source_text TEXT NOT NULL,
            PRIMARY KEY (workspace_id, document_id)
        )'
    );

    $pdo->exec(
        'CREATE TABLE html_asset_manifests (
            id SERIAL PRIMARY KEY,
            workspace_id TEXT NOT NULL,
            document_id TEXT NOT NULL,
            revision INTEGER NOT NULL,
            entries_json TEXT NOT NULL,
            UNIQUE (workspace_id, document_id, revision)
        )'
    );

    $pdo->exec(
        'CREATE TABLE html_merge_operations (
            workspace_id TEXT NOT NULL,
            document_id TEXT NOT NULL,
            operation_id TEXT NOT NULL,
            plan_digest TEXT NOT NULL,
            result_revision INTEGER NOT NULL,
            manifest_id INTEGER NULL,
            PRIMARY KEY (workspace_id, operation_id)
        )'
    );
}

function connectMergePgsql(): \PDO
{
    $host = getenv('DB_HOST') ?: '127.0.0.1';
    $port = getenv('DB_PORT') ?: '5432';
    $db = getenv('DB_DATABASE') ?: 'vaulter_html_test';
    $user = getenv('DB_USERNAME') ?: 'postgres';
    $pass = getenv('DB_PASSWORD') ?: 'postgres';

    $pdo = new \PDO("pgsql:host={$host};port={$port};dbname={$db}", $user, $pass, [
        \PDO::ATTR_ERRMODE => \PDO::ERRMODE_EXCEPTION,
    ]);
    return $pdo;
}

it('commits at most one next revision and one manifest for two clients on the same base revision', function (): void {
    $pdo = connectMergePgsql();
    createMergeTestSchema($pdo);

    $pdo->prepare(
        'INSERT INTO html_document_heads (workspace_id, document_id, revision, source_text)
         VALUES (:ws, :doc, :rev, :src)'
    )->execute([
        ':ws' => 'ws-1',
        ':doc' => 'doc-1',
        ':rev' => 1,
        ':src' => '<p>Цена</p><p>100 ₽</p>',
    ]);

    $op = new ApplySourceMerge();

    $first = $op->execute(
        $pdo,
        'ws-1',
        'doc-1',
        'op-client-a',
        'digest-a',
        1,
        '<p>Стоимость</p><p>100 ₽</p>',
        ['a.png' => 'img2'],
    );
    expect($first['status'])->toBe('committed');
    expect($first['httpStatus'])->toBe(200);
    expect($first['revision'])->toBe(2);

    // Second client still expecting revision 1 must get 412 stale_remote
    $second = $op->execute(
        $pdo,
        'ws-1',
        'doc-1',
        'op-client-b',
        'digest-b',
        1,
        '<p>Цена</p><p>120 ₽</p>',
        ['a.png' => 'img3'],
    );
    expect($second['status'])->toBe('stale_remote');
    expect($second['httpStatus'])->toBe(412);

    // Idempotent replay of client A returns the same receipt
    $replay = $op->execute(
        $pdo,
        'ws-1',
        'doc-1',
        'op-client-a',
        'digest-a',
        1,
        '<p>Стоимость</p><p>100 ₽</p>',
        ['a.png' => 'img2'],
    );
    expect($replay['status'])->toBe('replayed');
    expect($replay['revision'])->toBe(2);
    expect($replay['manifestId'])->toBe($first['manifestId']);

    // Same operationId with different digest returns 409 duplicate_payload
    $mismatch = $op->execute(
        $pdo,
        'ws-1',
        'doc-1',
        'op-client-a',
        'digest-other',
        1,
        '<p>Другое</p>',
        [],
    );
    expect($mismatch['status'])->toBe('duplicate_payload');
    expect($mismatch['httpStatus'])->toBe(409);

    // Receipt lookup by operationId works
    $receipt = $op->getOperationStatus($pdo, 'ws-1', 'op-client-a');
    expect($receipt)->not->toBeNull();
    expect($receipt['revision'])->toBe(2);

    $manifestCount = (int) $pdo->query("SELECT COUNT(*) FROM html_asset_manifests WHERE workspace_id = 'ws-1' AND document_id = 'doc-1'")->fetchColumn();
    expect($manifestCount)->toBe(1);
});
