<?php

declare(strict_types=1);

namespace Vaulter\Html\Operations;

use Carbon\CarbonImmutable;
use Illuminate\Database\Connection;
use JsonException;
use Packman\Attributes\Api;
use RuntimeException;
use Vaulter\Configuration\DatabaseOptions;
use Vaulter\Database\VaulterDatabase;
use Vaulter\Html\Support\CanonicalJson;
use Vaulter\Html\Support\HostKeyIdentity;
use Vaulter\Media\Contracts\Cas\BlobPins;

/**
 * Transactional asset manifest persistence and blob pinning with SHA-256 payload-digest idempotency.
 */
#[Api(since: '1.0')]
final readonly class PinManifest
{
    public const string BLOB_PIN_OWNER_TYPE = 'html.asset_pin';

    public function __construct(
        private VaulterDatabase $database,
        private DatabaseOptions $tables,
        private ?BlobPins $blobPins = null,
    ) {}

    /**
     * @param list<array{
     *     assetId: string,
     *     relativeName: string,
     *     blobRef: string,
     *     digest: string,
     *     mime: string,
     *     size: int,
     *     blobId?: int|string|null,
     *     required?: bool
     * }> $entries
     *
     * @throws JsonException
     *
     * @return array{
     *     status: 'committed'|'replayed'|'duplicate_payload'|'stale_revision',
     *     httpStatus: int,
     *     committed: bool,
     *     pinnedCount: int,
     *     revision: ?int,
     *     manifestId: ?int,
     *     replayed: bool,
     *     payloadDigest: string
     * }
     */
    public function execute(
        string $tenantId,
        string $workspaceId,
        string $documentId,
        int $expectedRevision,
        array $entries,
        string $idempotencyKey,
        bool $failBeforeCommit = false,
    ): array {
        $tenantKey = HostKeyIdentity::column($tenantId);
        $payloadDigest = CanonicalJson::sha256([
            'expected_revision' => $expectedRevision,
            'entries' => $entries,
        ]);

        return $this->database->transaction(function (Connection $db) use (
            $tenantKey,
            $workspaceId,
            $documentId,
            $expectedRevision,
            $entries,
            $idempotencyKey,
            $payloadDigest,
            $failBeforeCommit,
        ): array {
            $manifestsTable = $this->tables->table('html_asset_manifests');
            $pinsTable = $this->tables->table('html_asset_pins');
            $headsTable = $this->tables->table('html_document_heads');

            $existingByKey = $db->table($manifestsTable)
                ->where('tenant_id', $tenantKey)
                ->where('workspace_id', $workspaceId)
                ->where('document_id', $documentId)
                ->where('idempotency_key', $idempotencyKey)
                ->first(['id', 'revision', 'payload_digest']);

            if ($existingByKey !== null) {
                $existingRow = (array) $existingByKey;
                $existingRevision = is_numeric($existingRow['revision'] ?? null) ? (int) $existingRow['revision'] : 0;
                $existingId = is_numeric($existingRow['id'] ?? null) ? (int) $existingRow['id'] : 0;
                $existingDigest = is_string($existingRow['payload_digest'] ?? null) ? $existingRow['payload_digest'] : '';

                if (!hash_equals($existingDigest, $payloadDigest)) {
                    return [
                        'status' => 'duplicate_payload',
                        'httpStatus' => 409,
                        'committed' => false,
                        'pinnedCount' => 0,
                        'revision' => $existingRevision,
                        'manifestId' => $existingId,
                        'replayed' => false,
                        'payloadDigest' => $payloadDigest,
                    ];
                }

                $count = $db->table($pinsTable)
                    ->where('tenant_id', $tenantKey)
                    ->where('workspace_id', $workspaceId)
                    ->where('document_id', $documentId)
                    ->where('revision', $existingRevision)
                    ->count();

                return [
                    'status' => 'replayed',
                    'httpStatus' => 200,
                    'committed' => true,
                    'pinnedCount' => $count,
                    'revision' => $existingRevision,
                    'manifestId' => $existingId,
                    'replayed' => true,
                    'payloadDigest' => $payloadDigest,
                ];
            }

            $nextRevision = $expectedRevision + 1;

            $conflictRevision = $db->table($manifestsTable)
                ->where('tenant_id', $tenantKey)
                ->where('workspace_id', $workspaceId)
                ->where('document_id', $documentId)
                ->where('revision', $nextRevision)
                ->exists();

            if ($conflictRevision) {
                return [
                    'status' => 'stale_revision',
                    'httpStatus' => 412,
                    'committed' => false,
                    'pinnedCount' => 0,
                    'revision' => null,
                    'manifestId' => null,
                    'replayed' => false,
                    'payloadDigest' => $payloadDigest,
                ];
            }

            $now = CarbonImmutable::now('UTC')->toDateTimeString();

            $manifestId = $db->table($manifestsTable)->insertGetId([
                'tenant_id' => $tenantKey,
                'workspace_id' => $workspaceId,
                'document_id' => $documentId,
                'revision' => $nextRevision,
                'idempotency_key' => $idempotencyKey,
                'payload_digest' => $payloadDigest,
                'entries_json' => CanonicalJson::encode($entries),
                'created_at' => $now,
            ]);

            foreach ($entries as $entry) {
                $blobId = $entry['blobId'] ?? null;
                $db->table($pinsTable)->insertOrIgnore([
                    'tenant_id' => $tenantKey,
                    'workspace_id' => $workspaceId,
                    'document_id' => $documentId,
                    'revision' => $nextRevision,
                    'manifest_id' => $manifestId,
                    'blob_id' => $blobId,
                    'blob_ref' => $entry['blobRef'],
                    'idempotency_key' => $idempotencyKey,
                    'pinned_at' => $now,
                ]);

                if ($blobId !== null && $blobId !== '' && $this->blobPins !== null) {
                    $referenceKey = sprintf(
                        '%s:%s:%s:%d:%s',
                        (string) $tenantKey,
                        $workspaceId,
                        $documentId,
                        $nextRevision,
                        $entry['blobRef'],
                    );
                    $this->blobPins->pin($blobId, self::BLOB_PIN_OWNER_TYPE, substr($referenceKey, 0, 191));
                }
            }

            $db->table($headsTable)
                ->where('tenant_id', $tenantKey)
                ->where('workspace_id', $workspaceId)
                ->where('document_id', $documentId)
                ->update([
                    'manifest_revision' => $nextRevision,
                    'updated_at' => $now,
                ]);

            if ($failBeforeCommit) {
                throw new RuntimeException('Simulated failure before manifest commit');
            }

            $count = $db->table($pinsTable)
                ->where('tenant_id', $tenantKey)
                ->where('workspace_id', $workspaceId)
                ->where('document_id', $documentId)
                ->where('revision', $nextRevision)
                ->count();

            return [
                'status' => 'committed',
                'httpStatus' => 200,
                'committed' => true,
                'pinnedCount' => $count,
                'revision' => $nextRevision,
                'manifestId' => $manifestId,
                'replayed' => false,
                'payloadDigest' => $payloadDigest,
            ];
        });
    }

    /**
     * Read a manifest by tenant, workspace, document, and optional revision (latest if null).
     *
     *
     * @throws JsonException
     *
     * @return array{id: int, revision: int, payloadDigest: string, entries: array<int|string, mixed>}|null
     */
    public function readRevision(
        string $tenantId,
        string $workspaceId,
        string $documentId,
        ?int $revision = null,
    ): ?array {
        $tenantKey = HostKeyIdentity::column($tenantId);
        $query = $this->database->connection()
            ->table($this->tables->table('html_asset_manifests'))
            ->where('tenant_id', $tenantKey)
            ->where('workspace_id', $workspaceId)
            ->where('document_id', $documentId);

        if ($revision !== null) {
            $query->where('revision', $revision);
        } else {
            $query->orderByDesc('revision');
        }

        $row = $query->first(['id', 'revision', 'payload_digest', 'entries_json']);
        if ($row === null) {
            return null;
        }

        $data = (array) $row;
        $rawJson = is_string($data['entries_json'] ?? null) ? $data['entries_json'] : '[]';

        /** @var mixed $decoded */
        $decoded = json_decode($rawJson, true, 512, JSON_THROW_ON_ERROR);
        if (!is_array($decoded)) {
            $decoded = [];
        }

        return [
            'id' => is_numeric($data['id'] ?? null) ? (int) $data['id'] : 0,
            'revision' => is_numeric($data['revision'] ?? null) ? (int) $data['revision'] : 0,
            'payloadDigest' => is_string($data['payload_digest'] ?? null) ? $data['payload_digest'] : '',
            'entries' => $decoded,
        ];
    }
}
