<?php

declare(strict_types=1);

namespace Vaulter\Html\Operations;

final class PinManifest
{
    /**
     * @param array<int, array{assetId:string,relativeName:string,blobRef:string,digest:string,mime:string,size:int}> $entries
     * @return array{committed:bool,pinnedCount:int,revision:int,manifestId:?int,replayed:bool}
     */
    public function execute(
        \PDO $pdo,
        string $workspaceId,
        string $documentId,
        int $expectedRevision,
        array $entries,
        string $idempotencyKey,
        bool $failBeforeCommit = false,
    ): array {
        $pdo->beginTransaction();

        try {
            $nextRevision = $expectedRevision + 1;

            // Check if manifest for this revision already exists (idempotent replay).
            $existingStmt = $pdo->prepare(
                'SELECT id, entries_json FROM html_asset_manifests WHERE workspace_id = :ws AND document_id = :doc AND revision = :rev'
            );
            $existingStmt->execute([
                ':ws' => $workspaceId,
                ':doc' => $documentId,
                ':rev' => $nextRevision,
            ]);
            $existing = $existingStmt->fetch(\PDO::FETCH_ASSOC);

            if ($existing !== false) {
                $countStmt = $pdo->prepare(
                    'SELECT COUNT(*) FROM html_asset_pins WHERE workspace_id = :ws AND document_id = :doc AND revision = :rev'
                );
                $countStmt->execute([
                    ':ws' => $workspaceId,
                    ':doc' => $documentId,
                    ':rev' => $nextRevision,
                ]);
                $pdo->commit();

                return [
                    'committed' => true,
                    'pinnedCount' => (int) $countStmt->fetchColumn(),
                    'revision' => $nextRevision,
                    'manifestId' => (int) $existing['id'],
                    'replayed' => true,
                ];
            }

            $insertManifest = $pdo->prepare(
                'INSERT INTO html_asset_manifests (document_id, workspace_id, revision, entries_json) VALUES (:doc, :ws, :rev, :entries) RETURNING id'
            );
            $insertManifest->execute([
                ':doc' => $documentId,
                ':ws' => $workspaceId,
                ':rev' => $nextRevision,
                ':entries' => json_encode($entries, JSON_THROW_ON_ERROR),
            ]);
            $manifestId = (int) $insertManifest->fetchColumn();

            $insertPin = $pdo->prepare(
                'INSERT INTO html_asset_pins (workspace_id, document_id, revision, blob_ref, idempotency_key)
                 VALUES (:ws, :doc, :rev, :blob, :key)
                 ON CONFLICT (workspace_id, blob_ref, idempotency_key) DO NOTHING'
            );

            foreach ($entries as $entry) {
                $insertPin->execute([
                    ':ws' => $workspaceId,
                    ':doc' => $documentId,
                    ':rev' => $nextRevision,
                    ':blob' => $entry['blobRef'],
                    ':key' => $idempotencyKey,
                ]);
            }

            if ($failBeforeCommit) {
                throw new \RuntimeException('Simulated failure before manifest commit');
            }

            $pdo->commit();

            $countStmt = $pdo->prepare(
                'SELECT COUNT(*) FROM html_asset_pins WHERE workspace_id = :ws AND document_id = :doc AND revision = :rev'
            );
            $countStmt->execute([
                ':ws' => $workspaceId,
                ':doc' => $documentId,
                ':rev' => $nextRevision,
            ]);

            return [
                'committed' => true,
                'pinnedCount' => (int) $countStmt->fetchColumn(),
                'revision' => $nextRevision,
                'manifestId' => $manifestId,
                'replayed' => false,
            ];
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }
    }

    /**
     * Read a historical manifest by workspace, document, and revision.
     *
     * @return array{revision:int,entries:array<int,mixed>}|null
     */
    public function readRevision(\PDO $pdo, string $workspaceId, string $documentId, int $revision): ?array
    {
        $stmt = $pdo->prepare(
            'SELECT revision, entries_json FROM html_asset_manifests WHERE workspace_id = :ws AND document_id = :doc AND revision = :rev'
        );
        $stmt->execute([
            ':ws' => $workspaceId,
            ':doc' => $documentId,
            ':rev' => $revision,
        ]);
        $row = $stmt->fetch(\PDO::FETCH_ASSOC);
        if ($row === false) {
            return null;
        }

        return [
            'revision' => (int) $row['revision'],
            'entries' => json_decode((string) $row['entries_json'], true, 512, JSON_THROW_ON_ERROR),
        ];
    }
}
