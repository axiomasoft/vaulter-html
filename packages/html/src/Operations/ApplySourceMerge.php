<?php

declare(strict_types=1);

namespace Vaulter\Html\Operations;

/**
 * Conditional transactional commit for MG06 source merge plans (HTML/Markdown + asset manifest).
 *
 * Enforces:
 * - idempotent receipt replay by (workspace_id, operation_id)
 * - planDigest verification against duplicate_payload (409)
 * - conditional UPDATE on expected_remote revision (stale_remote / 412)
 * - at most one next revision and one manifest for concurrent clients on the same base revision
 */
final class ApplySourceMerge
{
    /**
     * @param array<string, string> $mergedAssets
     * @return array{
     *   status: 'committed'|'replayed'|'stale_remote'|'duplicate_payload',
     *   httpStatus: int,
     *   revision: ?int,
     *   manifestId: ?int,
     *   operationId: string,
     *   planDigest: string
     * }
     */
    public function execute(
        \PDO $pdo,
        string $workspaceId,
        string $documentId,
        string $operationId,
        string $planDigest,
        int $expectedRemote,
        string $candidateSource,
        array $mergedAssets,
        bool $failBeforeCommit = false,
    ): array {
        $pdo->beginTransaction();

        try {
            // 1. Check existing operation receipt for idempotency / payload mismatch.
            $receiptStmt = $pdo->prepare(
                'SELECT operation_id, plan_digest, result_revision, manifest_id
                 FROM html_merge_operations
                 WHERE workspace_id = :ws AND operation_id = :op'
            );
            $receiptStmt->execute([
                ':ws' => $workspaceId,
                ':op' => $operationId,
            ]);
            $receipt = $receiptStmt->fetch(\PDO::FETCH_ASSOC);

            if ($receipt !== false) {
                if ((string) $receipt['plan_digest'] !== $planDigest) {
                    $pdo->rollBack();

                    return [
                        'status' => 'duplicate_payload',
                        'httpStatus' => 409,
                        'revision' => null,
                        'manifestId' => null,
                        'operationId' => $operationId,
                        'planDigest' => $planDigest,
                    ];
                }

                $pdo->commit();

                return [
                    'status' => 'replayed',
                    'httpStatus' => 200,
                    'revision' => (int) $receipt['result_revision'],
                    'manifestId' => $receipt['manifest_id'] !== null ? (int) $receipt['manifest_id'] : null,
                    'operationId' => $operationId,
                    'planDigest' => $planDigest,
                ];
            }

            // 2. Conditional update on expected remote revision.
            $nextRevision = $expectedRemote + 1;
            $updateHead = $pdo->prepare(
                'UPDATE html_document_heads
                 SET revision = :next, source_text = :src
                 WHERE workspace_id = :ws AND document_id = :doc AND revision = :expected
                 RETURNING revision'
            );
            $updateHead->execute([
                ':next' => $nextRevision,
                ':src' => $candidateSource,
                ':ws' => $workspaceId,
                ':doc' => $documentId,
                ':expected' => $expectedRemote,
            ]);
            $updated = $updateHead->fetch(\PDO::FETCH_ASSOC);

            if ($updated === false) {
                $pdo->rollBack();

                return [
                    'status' => 'stale_remote',
                    'httpStatus' => 412,
                    'revision' => null,
                    'manifestId' => null,
                    'operationId' => $operationId,
                    'planDigest' => $planDigest,
                ];
            }

            // 3. Insert single manifest snapshot for the new revision.
            $insertManifest = $pdo->prepare(
                'INSERT INTO html_asset_manifests (document_id, workspace_id, revision, entries_json)
                 VALUES (:doc, :ws, :rev, :entries)
                 RETURNING id'
            );
            $insertManifest->execute([
                ':doc' => $documentId,
                ':ws' => $workspaceId,
                ':rev' => $nextRevision,
                ':entries' => json_encode($mergedAssets, JSON_THROW_ON_ERROR),
            ]);
            $manifestId = (int) $insertManifest->fetchColumn();

            // 4. Record idempotent operation receipt.
            $insertOp = $pdo->prepare(
                'INSERT INTO html_merge_operations (workspace_id, document_id, operation_id, plan_digest, result_revision, manifest_id)
                 VALUES (:ws, :doc, :op, :digest, :rev, :manifest)'
            );
            $insertOp->execute([
                ':ws' => $workspaceId,
                ':doc' => $documentId,
                ':op' => $operationId,
                ':digest' => $planDigest,
                ':rev' => $nextRevision,
                ':manifest' => $manifestId,
            ]);

            if ($failBeforeCommit) {
                throw new \RuntimeException('Simulated failure before merge commit');
            }

            $pdo->commit();

            return [
                'status' => 'committed',
                'httpStatus' => 200,
                'revision' => $nextRevision,
                'manifestId' => $manifestId,
                'operationId' => $operationId,
                'planDigest' => $planDigest,
            ];
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }
    }

    /**
     * Retrieve a previously committed operation receipt by operationId.
     *
     * @return array{operationId:string,planDigest:string,revision:int,manifestId:?int}|null
     */
    public function getOperationStatus(\PDO $pdo, string $workspaceId, string $operationId): ?array
    {
        $stmt = $pdo->prepare(
            'SELECT operation_id, plan_digest, result_revision, manifest_id
             FROM html_merge_operations
             WHERE workspace_id = :ws AND operation_id = :op'
        );
        $stmt->execute([
            ':ws' => $workspaceId,
            ':op' => $operationId,
        ]);
        $row = $stmt->fetch(\PDO::FETCH_ASSOC);
        if ($row === false) {
            return null;
        }

        return [
            'operationId' => (string) $row['operation_id'],
            'planDigest' => (string) $row['plan_digest'],
            'revision' => (int) $row['result_revision'],
            'manifestId' => $row['manifest_id'] !== null ? (int) $row['manifest_id'] : null,
        ];
    }
}
