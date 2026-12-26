<?php

declare(strict_types=1);

use Carbon\CarbonImmutable;
use Vaulter\Configuration\DatabaseOptions;
use Vaulter\Database\VaulterDatabase;
use Vaulter\Html\Operations\ApplySourceMerge;
use Vaulter\Html\Support\CanonicalJson;
use Vaulter\Html\Support\HostKeyIdentity;
use Vaulter\Html\Support\SourceEnvelope;

it('commits at most one next revision, enforces server-side auth & planDigest, and handles replay/conflict/stale cleanly', function (): void {
    $database = app(VaulterDatabase::class);
    $tables = app(DatabaseOptions::class);
    $op = app(ApplySourceMerge::class);

    $seedSource = '<p>Цена</p><p>100 ₽</p>';
    $envelope = SourceEnvelope::inspect($seedSource);
    $now = CarbonImmutable::now('UTC')->toDateTimeString();

    $database->transaction(static function ($db) use ($tables, $seedSource, $envelope, $now): void {
        $db->table($tables->table('html_document_heads'))->insert([
            'tenant_id' => HostKeyIdentity::column('tenant-1'),
            'workspace_id' => 'ws-1',
            'document_id' => 'doc-1',
            'revision' => 1,
            'content_sha256' => $envelope['content_sha256'],
            'source_text' => $seedSource,
            'envelope_json' => CanonicalJson::encode($envelope),
            'source_blob_id' => null,
            'manifest_revision' => 0,
            'created_at' => $now,
            'updated_at' => $now,
        ]);
    });

    // Unauthorized caller is rejected with 403 and never mutates DB.
    $denied = $op->execute(
        tenantId: 'tenant-1',
        workspaceId: 'ws-1',
        documentId: 'doc-1',
        operationId: 'op-unauth',
        expectedRemote: 1,
        candidateSource: '<p>Hacked</p>',
        mergedAssets: [],
        authorized: false,
    );
    expect($denied['status'])->toBe('denied');
    expect($denied['httpStatus'])->toBe(403);

    // Forged caller-supplied planDigest is rejected with 422 (server never trusts caller digest).
    $forged = $op->execute(
        tenantId: 'tenant-1',
        workspaceId: 'ws-1',
        documentId: 'doc-1',
        operationId: 'op-forged',
        expectedRemote: 1,
        candidateSource: '<p>Стоимость</p><p>100 ₽</p>',
        mergedAssets: ['a.png' => 'img2'],
        authorized: true,
        claimedPlanDigest: str_repeat('0', 64),
    );
    expect($forged['status'])->toBe('invalid_plan_digest');
    expect($forged['httpStatus'])->toBe(422);

    // Simulated failure before commit leaves zero receipts or revision drift.
    expect(static fn (): array => $op->execute(
        tenantId: 'tenant-1',
        workspaceId: 'ws-1',
        documentId: 'doc-1',
        operationId: 'op-rollback',
        expectedRemote: 1,
        candidateSource: '<p>Стоимость</p><p>100 ₽</p>',
        mergedAssets: ['a.png' => 'img2'],
        authorized: true,
        failBeforeCommit: true,
    ))->toThrow(RuntimeException::class);

    // Client A commits revision 2 with verified server-computed digest.
    $expectedDigest = ApplySourceMerge::computePlanDigest('ws-1', 'doc-1', 1, '<p>Стоимость</p><p>100 ₽</p>', ['a.png' => 'img2']);
    $first = $op->execute(
        tenantId: 'tenant-1',
        workspaceId: 'ws-1',
        documentId: 'doc-1',
        operationId: 'op-client-a',
        expectedRemote: 1,
        candidateSource: '<p>Стоимость</p><p>100 ₽</p>',
        mergedAssets: ['a.png' => 'img2'],
        authorized: true,
        claimedPlanDigest: $expectedDigest,
    );
    expect($first['status'])->toBe('committed');
    expect($first['httpStatus'])->toBe(200);
    expect($first['revision'])->toBe(2);
    expect($first['planDigest'])->toBe($expectedDigest);

    // Second client still expecting revision 1 must get 412 stale_remote.
    $second = $op->execute(
        tenantId: 'tenant-1',
        workspaceId: 'ws-1',
        documentId: 'doc-1',
        operationId: 'op-client-b',
        expectedRemote: 1,
        candidateSource: '<p>Цена</p><p>120 ₽</p>',
        mergedAssets: ['a.png' => 'img3'],
        authorized: true,
    );
    expect($second['status'])->toBe('stale_remote');
    expect($second['httpStatus'])->toBe(412);

    // Idempotent replay of client A returns the exact same receipt.
    $replay = $op->execute(
        tenantId: 'tenant-1',
        workspaceId: 'ws-1',
        documentId: 'doc-1',
        operationId: 'op-client-a',
        expectedRemote: 1,
        candidateSource: '<p>Стоимость</p><p>100 ₽</p>',
        mergedAssets: ['a.png' => 'img2'],
        authorized: true,
    );
    expect($replay['status'])->toBe('replayed');
    expect($replay['revision'])->toBe(2);
    expect($replay['manifestId'])->toBe($first['manifestId']);

    // Same operationId with different candidate payload returns 409 duplicate_payload.
    $mismatch = $op->execute(
        tenantId: 'tenant-1',
        workspaceId: 'ws-1',
        documentId: 'doc-1',
        operationId: 'op-client-a',
        expectedRemote: 1,
        candidateSource: '<p>Другое</p>',
        mergedAssets: [],
        authorized: true,
    );
    expect($mismatch['status'])->toBe('duplicate_payload');
    expect($mismatch['httpStatus'])->toBe(409);

    // Receipt lookup by operationId works.
    $receipt = $op->getOperationStatus('tenant-1', 'ws-1', 'doc-1', 'op-client-a');
    expect($receipt)->not->toBeNull();
    expect($receipt['revision'])->toBe(2);
    expect($receipt['baseRevision'])->toBe(1);

    $manifestCount = $database->connection()
        ->table($tables->table('html_asset_manifests'))
        ->where('workspace_id', 'ws-1')
        ->where('document_id', 'doc-1')
        ->count();
    expect($manifestCount)->toBe(1);
});
