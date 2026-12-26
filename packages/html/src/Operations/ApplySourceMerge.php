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
use Vaulter\Html\Support\SourceEnvelope;

/**
 * Conditional transactional commit for MG06 source merge plans (HTML/Markdown + asset manifest).
 *
 * Enforces:
 * - server-side authorization (denied callers never touch persistence)
 * - server-side planDigest recomputation & verification (never trusting caller-supplied digest)
 * - idempotent receipt replay by (tenant_id, workspace_id, document_id, operation_id)
 * - 409 duplicate_payload when reusing an operationId with different payload/planDigest
 * - 412 stale_remote on conditional head revision drift
 * - atomic rollback of head, manifest, and receipt on failure
 */
#[Api(since: '1.0')]
final readonly class ApplySourceMerge
{
    public function __construct(
        private VaulterDatabase $database,
        private DatabaseOptions $tables,
    ) {}

    /**
     * Recompute the canonical SHA-256 merge plan digest server-side.
     *
     * @param array<string, string> $mergedAssets
     *
     * @throws JsonException
     */
    public static function computePlanDigest(
        string $workspaceId,
        string $documentId,
        int $expectedRemote,
        string $candidateSource,
        array $mergedAssets,
    ): string {
        return CanonicalJson::sha256([
            'workspace_id' => $workspaceId,
            'document_id' => $documentId,
            'expected_remote' => $expectedRemote,
            'candidate_source' => $candidateSource,
            'merged_assets' => $mergedAssets,
        ]);
    }

    /**
     * @param array<string, string> $mergedAssets
     *
     * @throws JsonException
     *
     * @return array{
     *     status: 'committed'|'replayed'|'stale_remote'|'duplicate_payload'|'denied'|'invalid_plan_digest',
     *     httpStatus: int,
     *     revision: ?int,
     *     manifestId: ?int,
     *     operationId: string,
     *     planDigest: string
     * }
     */
    public function execute(
        string $tenantId,
        string $workspaceId,
        string $documentId,
        string $operationId,
        int $expectedRemote,
        string $candidateSource,
        array $mergedAssets,
        bool $authorized,
        ?string $claimedPlanDigest = null,
        bool $failBeforeCommit = false,
    ): array {
        if (!$authorized) {
            return [
                'status' => 'denied',
                'httpStatus' => 403,
                'revision' => null,
                'manifestId' => null,
                'operationId' => $operationId,
                'planDigest' => '',
            ];
        }

        $planDigest = self::computePlanDigest(
            $workspaceId,
            $documentId,
            $expectedRemote,
            $candidateSource,
            $mergedAssets,
        );

        if ($claimedPlanDigest !== null && !hash_equals($planDigest, $claimedPlanDigest)) {
            return [
                'status' => 'invalid_plan_digest',
                'httpStatus' => 422,
                'revision' => null,
                'manifestId' => null,
                'operationId' => $operationId,
                'planDigest' => $planDigest,
            ];
        }

        $tenantKey = HostKeyIdentity::column($tenantId);
        $fingerprint = CanonicalJson::sha256([
            'document_id' => $documentId,
            'expected_remote' => $expectedRemote,
            'plan_digest' => $planDigest,
        ]);

        return $this->database->transaction(function (Connection $db) use (
            $tenantKey,
            $workspaceId,
            $documentId,
            $operationId,
            $expectedRemote,
            $candidateSource,
            $mergedAssets,
            $planDigest,
            $fingerprint,
            $failBeforeCommit,
        ): array {
            $opsTable = $this->tables->table('html_merge_operations');
            $headsTable = $this->tables->table('html_document_heads');
            $manifestsTable = $this->tables->table('html_asset_manifests');

            $receipt = $db->table($opsTable)
                ->where('tenant_id', $tenantKey)
                ->where('workspace_id', $workspaceId)
                ->where('document_id', $documentId)
                ->where('operation_id', $operationId)
                ->first(['operation_id', 'plan_digest', 'fingerprint', 'result_revision', 'manifest_id']);

            if ($receipt !== null) {
                $receiptData = (array) $receipt;
                $storedDigest = is_string($receiptData['plan_digest'] ?? null) ? $receiptData['plan_digest'] : '';
                $storedFingerprint = is_string($receiptData['fingerprint'] ?? null) ? $receiptData['fingerprint'] : '';

                if (!hash_equals($storedDigest, $planDigest) || !hash_equals($storedFingerprint, $fingerprint)) {
                    return [
                        'status' => 'duplicate_payload',
                        'httpStatus' => 409,
                        'revision' => null,
                        'manifestId' => null,
                        'operationId' => $operationId,
                        'planDigest' => $planDigest,
                    ];
                }

                return [
                    'status' => 'replayed',
                    'httpStatus' => 200,
                    'revision' => is_numeric($receiptData['result_revision'] ?? null) ? (int) $receiptData['result_revision'] : 0,
                    'manifestId' => is_numeric($receiptData['manifest_id'] ?? null) ? (int) $receiptData['manifest_id'] : null,
                    'operationId' => $operationId,
                    'planDigest' => $planDigest,
                ];
            }

            $nextRevision = $expectedRemote + 1;
            $now = CarbonImmutable::now('UTC')->toDateTimeString();
            $envelope = SourceEnvelope::inspect($candidateSource);

            $updated = $db->table($headsTable)
                ->where('tenant_id', $tenantKey)
                ->where('workspace_id', $workspaceId)
                ->where('document_id', $documentId)
                ->where('revision', $expectedRemote)
                ->update([
                    'revision' => $nextRevision,
                    'source_text' => $candidateSource,
                    'content_sha256' => $envelope['content_sha256'],
                    'envelope_json' => CanonicalJson::encode($envelope),
                    'manifest_revision' => $nextRevision,
                    'updated_at' => $now,
                ]);

            if ($updated !== 1) {
                return [
                    'status' => 'stale_remote',
                    'httpStatus' => 412,
                    'revision' => null,
                    'manifestId' => null,
                    'operationId' => $operationId,
                    'planDigest' => $planDigest,
                ];
            }

            $manifestId = $db->table($manifestsTable)->insertGetId([
                'tenant_id' => $tenantKey,
                'workspace_id' => $workspaceId,
                'document_id' => $documentId,
                'revision' => $nextRevision,
                'idempotency_key' => 'merge:'.$operationId,
                'payload_digest' => $planDigest,
                'entries_json' => CanonicalJson::encode($mergedAssets),
                'created_at' => $now,
            ]);

            $receiptPayload = [
                'operation_id' => $operationId,
                'plan_digest' => $planDigest,
                'base_revision' => $expectedRemote,
                'result_revision' => $nextRevision,
                'manifest_id' => $manifestId,
                'content_sha256' => $envelope['content_sha256'],
                'committed_at' => $now,
            ];

            $db->table($opsTable)->insert([
                'tenant_id' => $tenantKey,
                'workspace_id' => $workspaceId,
                'document_id' => $documentId,
                'operation_id' => $operationId,
                'fingerprint' => $fingerprint,
                'plan_digest' => $planDigest,
                'base_revision' => $expectedRemote,
                'result_revision' => $nextRevision,
                'manifest_id' => $manifestId,
                'status' => 'committed',
                'receipt_json' => CanonicalJson::encode($receiptPayload),
                'created_at' => $now,
                'updated_at' => $now,
            ]);

            if ($failBeforeCommit) {
                throw new RuntimeException('Simulated failure before merge commit');
            }

            return [
                'status' => 'committed',
                'httpStatus' => 200,
                'revision' => $nextRevision,
                'manifestId' => $manifestId,
                'operationId' => $operationId,
                'planDigest' => $planDigest,
            ];
        });
    }

    /**
     * Retrieve a previously committed operation receipt.
     *
     * @return array{
     *     operationId: string,
     *     planDigest: string,
     *     baseRevision: int,
     *     revision: int,
     *     manifestId: ?int,
     *     status: string
     * }|null
     */
    public function getOperationStatus(
        string $tenantId,
        string $workspaceId,
        string $documentId,
        string $operationId,
    ): ?array {
        $tenantKey = HostKeyIdentity::column($tenantId);

        $row = $this->database->connection()
            ->table($this->tables->table('html_merge_operations'))
            ->where('tenant_id', $tenantKey)
            ->where('workspace_id', $workspaceId)
            ->where('document_id', $documentId)
            ->where('operation_id', $operationId)
            ->first(['operation_id', 'plan_digest', 'base_revision', 'result_revision', 'manifest_id', 'status']);

        if ($row === null) {
            return null;
        }

        $data = (array) $row;

        return [
            'operationId' => is_string($data['operation_id'] ?? null) ? $data['operation_id'] : '',
            'planDigest' => is_string($data['plan_digest'] ?? null) ? $data['plan_digest'] : '',
            'baseRevision' => is_numeric($data['base_revision'] ?? null) ? (int) $data['base_revision'] : 0,
            'revision' => is_numeric($data['result_revision'] ?? null) ? (int) $data['result_revision'] : 0,
            'manifestId' => is_numeric($data['manifest_id'] ?? null) ? (int) $data['manifest_id'] : null,
            'status' => is_string($data['status'] ?? null) ? $data['status'] : '',
        ];
    }
}
