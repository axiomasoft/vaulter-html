<?php

declare(strict_types=1);

use Vaulter\Configuration\DatabaseOptions;
use Vaulter\Database\VaulterDatabase;
use Vaulter\Html\Operations\PinManifest;
use Vaulter\Media\Contracts\Cas\BlobPins;
use Vaulter\Media\Contracts\Cas\BlobStore;
use Vaulter\Media\ValueObjects\Cas\BlobScope;

it('commits manifest pins idempotently, rejects payload digest mismatch with 409, and rolls back on failure', function (): void {
    $op = app(PinManifest::class);
    $db = app(VaulterDatabase::class)->connection();
    $tables = app(DatabaseOptions::class);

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

    // Simulated failure before commit must leave zero new pins or manifests.
    expect(static fn (): array => $op->execute('tenant-1', 'ws-1', 'doc-1', 0, $entries, 'attempt-fail', true))
        ->toThrow(RuntimeException::class);

    expect($db->table($tables->table('html_asset_pins'))->count())->toBe(0);
    expect($db->table($tables->table('html_asset_manifests'))->count())->toBe(0);

    // Commit and idempotent replay must not increment pin count.
    $first = $op->execute('tenant-1', 'ws-1', 'doc-1', 0, $entries, 'attempt-ok');
    $replay = $op->execute('tenant-1', 'ws-1', 'doc-1', 0, $entries, 'attempt-ok');

    expect($first['committed'])->toBeTrue();
    expect($first['status'])->toBe('committed');
    expect($first['pinnedCount'])->toBe(1);
    expect($replay['status'])->toBe('replayed');
    expect($replay['replayed'])->toBeTrue();
    expect($replay['pinnedCount'])->toBe(1);
    expect($replay['manifestId'])->toBe($first['manifestId']);

    // Reusing the same idempotency key with a different payload must return 409 duplicate_payload.
    $differentEntries = [
        [
            'assetId' => 'a2',
            'relativeName' => 'img/other.png',
            'blobRef' => 'blob-2',
            'digest' => hash('sha256', 'other'),
            'mime' => 'image/png',
            'size' => 18,
        ],
    ];
    $mismatch = $op->execute('tenant-1', 'ws-1', 'doc-1', 0, $differentEntries, 'attempt-ok');
    expect($mismatch['status'])->toBe('duplicate_payload');
    expect($mismatch['httpStatus'])->toBe(409);
    expect($mismatch['committed'])->toBeFalse();

    // A different idempotency key targeting the already-committed revision must return 412 stale_revision.
    $stale = $op->execute('tenant-1', 'ws-1', 'doc-1', 0, $differentEntries, 'attempt-new-key');
    expect($stale['status'])->toBe('stale_revision');
    expect($stale['httpStatus'])->toBe(412);

    // Tenant isolation: same workspace/doc/key in another tenant succeeds independently.
    $otherTenant = $op->execute('tenant-2', 'ws-1', 'doc-1', 0, $differentEntries, 'attempt-ok');
    expect($otherTenant['status'])->toBe('committed');
    expect($otherTenant['revision'])->toBe(1);

    // Historical revision remains readable per tenant.
    $read = $op->readRevision('tenant-1', 'ws-1', 'doc-1', 1);
    expect($read)->not->toBeNull();
    expect($read['entries'][0]['relativeName'])->toBe('img/logo.png');
});

it('pins referenced media blobs through vaulter-media BlobPins inside the same transaction', function (): void {
    $store = app(BlobStore::class);
    $pins = app(BlobPins::class);
    $op = app(PinManifest::class);

    $scope = BlobScope::tenant('tenant-1');
    $bytes = "\x89PNG\r\n\x1a\nfake-png";
    $stream = fopen('php://temp', 'r+b');
    expect($stream)->not->toBeFalse();
    fwrite($stream, $bytes);
    rewind($stream);

    $blob = $store->commit($stream, $scope);
    fclose($stream);

    $entries = [
        [
            'assetId' => 'asset-media-1',
            'relativeName' => 'img/hero.png',
            'blobRef' => 'blob-ref-hero',
            'blobId' => $blob->id,
            'digest' => hash('sha256', $bytes),
            'mime' => 'image/png',
            'size' => strlen($bytes),
        ],
    ];

    // Failure before commit rolls back BlobPins too.
    expect(static fn (): array => $op->execute('tenant-1', 'ws-1', 'doc-media', 0, $entries, 'media-fail', true))
        ->toThrow(RuntimeException::class);
    expect($pins->countByOwner()[PinManifest::BLOB_PIN_OWNER_TYPE] ?? 0)->toBe(0);

    // Commit pins the blob under html.asset_pin.
    $res = $op->execute('tenant-1', 'ws-1', 'doc-media', 0, $entries, 'media-ok');
    expect($res['status'])->toBe('committed');
    expect($pins->countByOwner()[PinManifest::BLOB_PIN_OWNER_TYPE] ?? 0)->toBe(1);
});
