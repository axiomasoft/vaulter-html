<?php

declare(strict_types=1);

namespace Vaulter\Html\Operations;

use Carbon\CarbonImmutable;
use Illuminate\Contracts\Config\Repository;
use Illuminate\Database\Connection;
use JsonException;
use Packman\Attributes\Api;
use Throwable;
use Vaulter\Configuration\DatabaseOptions;
use Vaulter\Database\VaulterDatabase;
use Vaulter\Documents\DocumentsManager;
use Vaulter\Documents\Types\MarkdownDocumentType;
use Vaulter\Drive\Data\Snapshots\NodeSnapshot;
use Vaulter\Drive\Enums\Access\Ability;
use Vaulter\Drive\Exceptions\Access\PermissionDeniedException;
use Vaulter\Drive\Exceptions\DriveArchivedException;
use Vaulter\Drive\Exceptions\Nodes\NodeNotFoundException;
use Vaulter\Drive\Exceptions\Nodes\StorageNotFoundException;
use Vaulter\Drive\Exceptions\Profiles\ProfileRestrictionException;
use Vaulter\Drive\Operations\DriveContext;
use Vaulter\Drive\Operations\NodeEditAccess;
use Vaulter\Drive\Vaulter;
use Vaulter\Html\Content\HtmlSourceContent;
use Vaulter\Html\Conversion\MarkdownToManagedConverter;
use Vaulter\Html\Http\HtmlProblem;
use Vaulter\Html\Index\MarkdownLinks;
use Vaulter\Html\Support\CanonicalJson;
use Vaulter\Html\Support\HostKeyIdentity;
use Vaulter\Html\Support\SourceEnvelope;
use Vaulter\Html\Support\StrongEtag;
use Vaulter\Html\Types\HtmlDocumentType;
use Vaulter\Html\Types\MarkdownSourceDocumentType;

/**
 * Authoritative server-side operations for HTML & Markdown source documents.
 *
 * Enforces tenant isolation, Vaulter Drive ACL checks (including post-read re-checks),
 * strong ETag concurrency, SHA-256 payload-digest idempotency, atomic patching,
 * merge commits, asset manifest pinning, backlinks queries, and managed TipTap conversion.
 */
#[Api(since: '1.0')]
final readonly class HtmlSourceOperations
{
    public const int GENERATION = 1;

    public function __construct(
        private VaulterDatabase $database,
        private DatabaseOptions $tables,
        private Vaulter $vaulter,
        private NodeEditAccess $editAccess,
        private DocumentsManager $documents,
        private PinManifest $pinManifest,
        private ApplySourceMerge $applySourceMerge,
        private MarkdownLinks $markdownLinks,
        private MarkdownToManagedConverter $converter,
        private Repository $config,
    ) {}

    /**
     * Read source bytes + envelope metadata for an authorized node, re-checking ACL post-read.
     *
     *
     * @throws JsonException
     *
     * @return array{
     *     node_id: string,
     *     workspace_id: string,
     *     profile: string,
     *     revision: int,
     *     etag: string,
     *     source: string,
     *     envelope: array<string, mixed>,
     *     manifest_revision: int
     * }
     */
    public function readSource(DriveContext $context, string $nodeId): array
    {
        $snapshot = $this->authorizeView($context, $nodeId);
        $tenantId = $this->tenantId($context);
        $workspaceId = $this->workspaceId($context);

        $head = $this->ensureHeadInitialized($context, $snapshot, $tenantId, $workspaceId);

        // TOCTOU post-read ACL re-check before emitting source content.
        $this->authorizeView($context, $nodeId);

        return [
            'node_id' => $snapshot->id,
            'workspace_id' => $workspaceId,
            'profile' => $this->profileFor($snapshot),
            'revision' => $head['revision'],
            'etag' => StrongEtag::format($snapshot->id, self::GENERATION, $head['revision']),
            'source' => $head['source_text'],
            'envelope' => $head['envelope'],
            'manifest_revision' => $head['manifest_revision'],
        ];
    }

    /**
     * Replace source bytes conditionally using strong ETag and optional Idempotency-Key.
     *
     *
     * @throws JsonException
     *
     * @return array{
     *     node_id: string,
     *     workspace_id: string,
     *     profile: string,
     *     revision: int,
     *     etag: string,
     *     replayed: bool,
     *     envelope: array<string, mixed>
     * }
     */
    public function updateSource(
        DriveContext $context,
        string $nodeId,
        string $source,
        ?string $ifMatch,
        ?string $idempotencyKey,
    ): array {
        $snapshot = $this->authorizeEdit($context, $nodeId);
        $maxBytes = $this->maxSourceBytes();
        if (strlen($source) > $maxBytes) {
            throw new HtmlProblem(
                problemCode: 'payload_too_large',
                status: 413,
                detail: sprintf('Source payload exceeds limit of %d bytes.', $maxBytes),
            );
        }

        $envelope = SourceEnvelope::inspect($source);
        if ($envelope['encoding'] !== 'utf-8') {
            throw new HtmlProblem(
                problemCode: 'unsupported_encoding',
                status: 422,
                detail: 'Source payload must be valid UTF-8.',
            );
        }

        $expectedRevision = $this->parseRequiredIfMatch($ifMatch, $snapshot->id);
        $tenantId = $this->tenantId($context);
        $workspaceId = $this->workspaceId($context);
        $profile = $this->profileFor($snapshot);
        $this->ensureHeadInitialized($context, $snapshot, $tenantId, $workspaceId);

        $tenantKey = HostKeyIdentity::column($tenantId);
        $payloadDigest = CanonicalJson::sha256([
            'action' => 'put_source',
            'node_id' => $snapshot->id,
            'expected_revision' => $expectedRevision,
            'content_sha256' => $envelope['content_sha256'],
        ]);

        $result = $this->database->transaction(function (Connection $db) use (
            $tenantKey,
            $workspaceId,
            $snapshot,
            $source,
            $envelope,
            $expectedRevision,
            $idempotencyKey,
            $payloadDigest,
        ): array {
            $opsTable = $this->tables->table('html_merge_operations');
            $headsTable = $this->tables->table('html_document_heads');

            if ($idempotencyKey !== null && $idempotencyKey !== '') {
                $opKey = 'source:'.$idempotencyKey;
                $existing = $db->table($opsTable)
                    ->where('tenant_id', $tenantKey)
                    ->where('workspace_id', $workspaceId)
                    ->where('document_id', $snapshot->id)
                    ->where('operation_id', $opKey)
                    ->first(['plan_digest', 'result_revision', 'receipt_json']);

                if ($existing !== null) {
                    $existingData = (array) $existing;
                    $storedDigest = is_string($existingData['plan_digest'] ?? null) ? $existingData['plan_digest'] : '';
                    if (!hash_equals($storedDigest, $payloadDigest)) {
                        throw new HtmlProblem(
                            problemCode: 'idempotency_payload_mismatch',
                            status: 409,
                            detail: 'Idempotency-Key was already used with a different source payload.',
                        );
                    }

                    $receiptRaw = is_string($existingData['receipt_json'] ?? null) ? $existingData['receipt_json'] : '{}';
                    $decodedReceipt = json_decode($receiptRaw, true, 512, JSON_THROW_ON_ERROR);
                    $storedEnvelope = is_array($decodedReceipt) && is_array($decodedReceipt['envelope'] ?? null)
                        ? self::toStringKeyMap($decodedReceipt['envelope'])
                        : $envelope;

                    return [
                        'revision' => is_numeric($existingData['result_revision'] ?? null) ? (int) $existingData['result_revision'] : 0,
                        'replayed' => true,
                        'envelope' => $storedEnvelope,
                    ];
                }
            }

            $nextRevision = $expectedRevision + 1;
            $now = CarbonImmutable::now('UTC')->toDateTimeString();
            $updated = $db->table($headsTable)
                ->where('tenant_id', $tenantKey)
                ->where('workspace_id', $workspaceId)
                ->where('document_id', $snapshot->id)
                ->where('revision', $expectedRevision)
                ->update([
                    'revision' => $nextRevision,
                    'source_text' => $source,
                    'content_sha256' => $envelope['content_sha256'],
                    'envelope_json' => CanonicalJson::encode($envelope),
                    'updated_at' => $now,
                ]);

            if ($updated !== 1) {
                throw new HtmlProblem(
                    problemCode: 'precondition_failed',
                    status: 412,
                    detail: 'Document revision has changed since the supplied If-Match ETag.',
                );
            }

            if ($idempotencyKey !== null && $idempotencyKey !== '') {
                $db->table($opsTable)->insert([
                    'tenant_id' => $tenantKey,
                    'workspace_id' => $workspaceId,
                    'document_id' => $snapshot->id,
                    'operation_id' => 'source:'.$idempotencyKey,
                    'fingerprint' => $payloadDigest,
                    'plan_digest' => $payloadDigest,
                    'base_revision' => $expectedRevision,
                    'result_revision' => $nextRevision,
                    'manifest_id' => null,
                    'status' => 'committed',
                    'receipt_json' => CanonicalJson::encode([
                        'revision' => $nextRevision,
                        'envelope' => $envelope,
                    ]),
                    'created_at' => $now,
                    'updated_at' => $now,
                ]);
            }

            return [
                'revision' => $nextRevision,
                'replayed' => false,
                'envelope' => $envelope,
            ];
        });

        if (!$result['replayed']) {
            $this->syncDocumentPayloadAndLinks($context, $snapshot, $tenantId, $workspaceId, $profile, $source, $result['revision']);
        }

        return [
            'node_id' => $snapshot->id,
            'workspace_id' => $workspaceId,
            'profile' => $profile,
            'revision' => $result['revision'],
            'etag' => StrongEtag::format($snapshot->id, self::GENERATION, $result['revision']),
            'replayed' => $result['replayed'],
            'envelope' => $result['envelope'],
        ];
    }

    /**
     * Atomically validate and apply a byte-level PatchSet against the current source head.
     *
     * @param list<array{from: int, to: int, expected: string, text: string}> $patches
     *
     * @throws JsonException
     *
     * @return array{
     *     node_id: string,
     *     workspace_id: string,
     *     operation_id: string,
     *     revision: int,
     *     etag: string,
     *     replayed: bool,
     *     inverse_patches: list<array{from: int, to: int, expected: string, text: string}>,
     *     envelope: array<string, mixed>
     * }
     */
    public function applyPatches(
        DriveContext $context,
        string $nodeId,
        string $operationId,
        array $patches,
        ?string $ifMatch,
    ): array {
        $snapshot = $this->authorizeEdit($context, $nodeId);
        $expectedRevision = $this->parseRequiredIfMatch($ifMatch, $snapshot->id);
        $tenantId = $this->tenantId($context);
        $workspaceId = $this->workspaceId($context);
        $profile = $this->profileFor($snapshot);
        $this->ensureHeadInitialized($context, $snapshot, $tenantId, $workspaceId);

        $tenantKey = HostKeyIdentity::column($tenantId);
        $maxBytes = $this->maxSourceBytes();
        $payloadDigest = CanonicalJson::sha256([
            'action' => 'patches',
            'node_id' => $snapshot->id,
            'expected_revision' => $expectedRevision,
            'patches' => $patches,
        ]);

        $result = $this->database->transaction(function (Connection $db) use (
            $tenantKey,
            $workspaceId,
            $snapshot,
            $operationId,
            $patches,
            $expectedRevision,
            $maxBytes,
            $payloadDigest,
        ): array {
            $opsTable = $this->tables->table('html_merge_operations');
            $headsTable = $this->tables->table('html_document_heads');
            $opKey = 'patch:'.$operationId;

            $existing = $db->table($opsTable)
                ->where('tenant_id', $tenantKey)
                ->where('workspace_id', $workspaceId)
                ->where('document_id', $snapshot->id)
                ->where('operation_id', $opKey)
                ->first(['plan_digest', 'result_revision', 'receipt_json']);

            if ($existing !== null) {
                $existingData = (array) $existing;
                $storedDigest = is_string($existingData['plan_digest'] ?? null) ? $existingData['plan_digest'] : '';
                if (!hash_equals($storedDigest, $payloadDigest)) {
                    throw new HtmlProblem(
                        problemCode: 'idempotency_payload_mismatch',
                        status: 409,
                        detail: 'Patch operationId was already used with a different patch payload.',
                    );
                }

                $receiptRaw = is_string($existingData['receipt_json'] ?? null) ? $existingData['receipt_json'] : '{}';
                $decoded = json_decode($receiptRaw, true, 512, JSON_THROW_ON_ERROR);
                /** @var list<array{from: int, to: int, expected: string, text: string}> $inverse */
                $inverse = is_array($decoded) && is_array($decoded['inverse_patches'] ?? null)
                    ? $decoded['inverse_patches']
                    : [];
                $storedEnvelope = is_array($decoded) && is_array($decoded['envelope'] ?? null)
                    ? self::toStringKeyMap($decoded['envelope'])
                    : [];

                return [
                    'revision' => is_numeric($existingData['result_revision'] ?? null) ? (int) $existingData['result_revision'] : 0,
                    'replayed' => true,
                    'source' => '',
                    'inverse_patches' => $inverse,
                    'envelope' => $storedEnvelope,
                ];
            }

            $head = $db->table($headsTable)
                ->where('tenant_id', $tenantKey)
                ->where('workspace_id', $workspaceId)
                ->where('document_id', $snapshot->id)
                ->lockForUpdate()
                ->first(['revision', 'source_text']);

            $headData = $head !== null ? (array) $head : null;
            if ($headData === null || !is_numeric($headData['revision'] ?? null) || (int) $headData['revision'] !== $expectedRevision) {
                throw new HtmlProblem(
                    problemCode: 'precondition_failed',
                    status: 412,
                    detail: 'Document revision has changed since the supplied If-Match ETag.',
                );
            }

            $headSourceText = is_string($headData['source_text'] ?? null) ? $headData['source_text'] : '';
            $applied = SourceEnvelope::applyPatches($headSourceText, $patches, $maxBytes);
            if ($applied['ok'] === false) {
                $status = match ($applied['code']) {
                    'exceeds_byte_budget' => 413,
                    'expected_mismatch', 'overlapping_patches', 'ambiguous_insert' => 409,
                    default => 422,
                };
                throw new HtmlProblem(
                    problemCode: $applied['code'],
                    status: $status,
                    detail: $applied['detail'],
                    meta: $applied['command_index'] !== null ? ['command_index' => $applied['command_index']] : [],
                );
            }

            $newSource = $applied['source'];
            $envelope = SourceEnvelope::inspect($newSource);
            $nextRevision = $expectedRevision + 1;
            $now = CarbonImmutable::now('UTC')->toDateTimeString();

            $updated = $db->table($headsTable)
                ->where('tenant_id', $tenantKey)
                ->where('workspace_id', $workspaceId)
                ->where('document_id', $snapshot->id)
                ->where('revision', $expectedRevision)
                ->update([
                    'revision' => $nextRevision,
                    'source_text' => $newSource,
                    'content_sha256' => $envelope['content_sha256'],
                    'envelope_json' => CanonicalJson::encode($envelope),
                    'updated_at' => $now,
                ]);

            if ($updated !== 1) {
                throw new HtmlProblem(
                    problemCode: 'precondition_failed',
                    status: 412,
                    detail: 'Concurrent modification prevented atomic patch commit.',
                );
            }

            $db->table($opsTable)->insert([
                'tenant_id' => $tenantKey,
                'workspace_id' => $workspaceId,
                'document_id' => $snapshot->id,
                'operation_id' => $opKey,
                'fingerprint' => $payloadDigest,
                'plan_digest' => $payloadDigest,
                'base_revision' => $expectedRevision,
                'result_revision' => $nextRevision,
                'manifest_id' => null,
                'status' => 'committed',
                'receipt_json' => CanonicalJson::encode([
                    'revision' => $nextRevision,
                    'inverse_patches' => $applied['inverse_patches'],
                    'envelope' => $envelope,
                ]),
                'created_at' => $now,
                'updated_at' => $now,
            ]);

            return [
                'revision' => $nextRevision,
                'replayed' => false,
                'source' => $newSource,
                'inverse_patches' => $applied['inverse_patches'],
                'envelope' => $envelope,
            ];
        });

        if (!$result['replayed']) {
            $this->syncDocumentPayloadAndLinks($context, $snapshot, $tenantId, $workspaceId, $profile, $result['source'], $result['revision']);
        }

        return [
            'node_id' => $snapshot->id,
            'workspace_id' => $workspaceId,
            'operation_id' => $operationId,
            'revision' => $result['revision'],
            'etag' => StrongEtag::format($snapshot->id, self::GENERATION, $result['revision']),
            'replayed' => $result['replayed'],
            'inverse_patches' => $result['inverse_patches'],
            'envelope' => $result['envelope'],
        ];
    }

    /**
     * Execute a conditional 3-way merge commit via ApplySourceMerge.
     *
     * @param array<string, string> $mergedAssets
     *
     * @throws JsonException
     *
     * @return array{
     *     status: string,
     *     httpStatus: int,
     *     revision: ?int,
     *     etag: ?string,
     *     manifestId: ?int,
     *     operationId: string,
     *     planDigest: string
     * }
     */
    public function commitMerge(
        DriveContext $context,
        string $nodeId,
        string $operationId,
        string $candidateSource,
        array $mergedAssets,
        ?string $ifMatch,
        ?int $expectedRemote,
        ?string $claimedPlanDigest,
    ): array {
        $snapshot = $this->authorizeEdit($context, $nodeId);
        $maxBytes = $this->maxSourceBytes();
        if (strlen($candidateSource) > $maxBytes) {
            throw new HtmlProblem(
                problemCode: 'payload_too_large',
                status: 413,
                detail: sprintf('Candidate merge source exceeds limit of %d bytes.', $maxBytes),
            );
        }

        $envelope = SourceEnvelope::inspect($candidateSource);
        if ($envelope['encoding'] !== 'utf-8') {
            throw new HtmlProblem(
                problemCode: 'unsupported_encoding',
                status: 422,
                detail: 'Candidate merge source must be valid UTF-8.',
            );
        }

        $resolvedExpected = $ifMatch !== null && trim($ifMatch) !== ''
            ? $this->parseRequiredIfMatch($ifMatch, $snapshot->id)
            : $expectedRemote;

        if ($resolvedExpected === null || $resolvedExpected < 0) {
            throw new HtmlProblem(
                problemCode: 'precondition_required',
                status: 428,
                detail: 'If-Match / X-Vaulter-If-Match header or expected_remote revision is required.',
            );
        }

        $tenantId = $this->tenantId($context);
        $workspaceId = $this->workspaceId($context);
        $profile = $this->profileFor($snapshot);
        $this->ensureHeadInitialized($context, $snapshot, $tenantId, $workspaceId);

        $outcome = $this->applySourceMerge->execute(
            tenantId: $tenantId,
            workspaceId: $workspaceId,
            documentId: $snapshot->id,
            operationId: $operationId,
            expectedRemote: $resolvedExpected,
            candidateSource: $candidateSource,
            mergedAssets: $mergedAssets,
            authorized: true,
            claimedPlanDigest: $claimedPlanDigest,
        );

        if ($outcome['httpStatus'] >= 400) {
            throw new HtmlProblem(
                problemCode: $outcome['status'],
                status: $outcome['httpStatus'],
                detail: match ($outcome['status']) {
                    'stale_remote' => 'Remote head revision drifted; re-run three-way merge.',
                    'duplicate_payload' => 'Merge operationId was already committed with a different payload.',
                    'invalid_plan_digest' => 'Supplied plan_digest does not match server-recomputed merge plan digest.',
                    default => 'Merge commit rejected.',
                },
            );
        }

        if ($outcome['status'] === 'committed' && $outcome['revision'] !== null) {
            $this->syncDocumentPayloadAndLinks($context, $snapshot, $tenantId, $workspaceId, $profile, $candidateSource, $outcome['revision']);
        }

        $etag = $outcome['revision'] !== null
            ? StrongEtag::format($snapshot->id, self::GENERATION, $outcome['revision'])
            : null;

        return [
            'status' => $outcome['status'],
            'httpStatus' => $outcome['httpStatus'],
            'revision' => $outcome['revision'],
            'etag' => $etag,
            'manifestId' => $outcome['manifestId'],
            'operationId' => $outcome['operationId'],
            'planDigest' => $outcome['planDigest'],
        ];
    }

    /**
     * Read current or historical asset manifest with post-read ACL re-check.
     *
     *
     * @throws JsonException
     *
     * @return array{id: int, revision: int, payloadDigest: string, entries: array<int|string, mixed>}|null
     */
    public function readAssetManifest(DriveContext $context, string $nodeId, ?int $revision): ?array
    {
        $snapshot = $this->authorizeView($context, $nodeId);
        $tenantId = $this->tenantId($context);
        $workspaceId = $this->workspaceId($context);

        $manifest = $this->pinManifest->readRevision($tenantId, $workspaceId, $snapshot->id, $revision);

        $this->authorizeView($context, $nodeId);

        return $manifest;
    }

    /**
     * Pin an asset manifest revision idempotently.
     *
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
     *     status: string,
     *     httpStatus: int,
     *     committed: bool,
     *     pinnedCount: int,
     *     revision: ?int,
     *     manifestId: ?int,
     *     replayed: bool,
     *     payloadDigest: string
     * }
     */
    public function pinAssetManifest(
        DriveContext $context,
        string $nodeId,
        int $expectedRevision,
        array $entries,
        string $idempotencyKey,
    ): array {
        $snapshot = $this->authorizeEdit($context, $nodeId);
        $maxEntries = $this->maxManifestEntries();
        if (count($entries) > $maxEntries) {
            throw new HtmlProblem(
                problemCode: 'payload_too_large',
                status: 413,
                detail: sprintf('Asset manifest exceeds maximum of %d entries.', $maxEntries),
            );
        }

        $tenantId = $this->tenantId($context);
        $workspaceId = $this->workspaceId($context);

        $result = $this->pinManifest->execute(
            tenantId: $tenantId,
            workspaceId: $workspaceId,
            documentId: $snapshot->id,
            expectedRevision: $expectedRevision,
            entries: $entries,
            idempotencyKey: $idempotencyKey,
        );

        if ($result['httpStatus'] >= 400) {
            throw new HtmlProblem(
                problemCode: $result['status'],
                status: $result['httpStatus'],
                detail: $result['status'] === 'duplicate_payload'
                    ? 'Idempotency-Key was already used with a different asset manifest payload.'
                    : 'Asset manifest revision has already been superseded.',
            );
        }

        return $result;
    }

    /**
     * Read paginated visible backlinks for an authorized target document.
     *
     * @return array{
     *     total: int,
     *     items: list<array{
     *         source_document_id: string,
     *         source_revision: int,
     *         link_start: int,
     *         link_end: int,
     *         target_document_id: string,
     *         target_display_name: string,
     *         fragment: ?string,
     *         alias: ?string
     *     }>,
     *     next_cursor: ?string
     * }
     */
    public function listBacklinks(
        DriveContext $context,
        string $nodeId,
        int $limit,
        int $offset,
        ?string $cursor,
    ): array {
        $snapshot = $this->authorizeView($context, $nodeId);
        $tenantId = $this->tenantId($context);
        $workspaceId = $this->workspaceId($context);
        $maxLimit = $this->maxBacklinksLimit();
        $boundedLimit = max(1, min($limit, $maxLimit));

        $result = $this->markdownLinks->backlinksFor(
            tenantId: $tenantId,
            workspaceId: $workspaceId,
            targetDocumentId: $snapshot->id,
            canReadDocument: fn (string $candidateId): bool => $this->canViewNode($context, $candidateId),
            limit: $boundedLimit,
            offset: max(0, $offset),
            cursor: $cursor,
        );

        // Post-read ACL check on target before emitting backlinks.
        $this->authorizeView($context, $nodeId);

        return $result;
    }

    /**
     * Convert a Markdown source document into a managed Vaulter TipTap Markdown copy.
     *
     *
     * @throws JsonException
     *
     * @return array{
     *     status: 'confirmation_required'|'created',
     *     source_node_id: string,
     *     source_revision: int,
     *     losses: list<array{kind: string, line: int, reason: string}>,
     *     managed_node: ?array{id: string, name: string, type: string}
     * }
     */
    public function convertToManagedDocument(
        DriveContext $context,
        string $nodeId,
        bool $confirmed,
        ?string $name = null,
        ?string $parentId = null,
    ): array {
        $snapshot = $this->authorizeView($context, $nodeId);
        $tenantId = $this->tenantId($context);
        $workspaceId = $this->workspaceId($context);
        $head = $this->ensureHeadInitialized($context, $snapshot, $tenantId, $workspaceId);

        $converted = $this->converter->convert($head['source_text']);

        if (!$confirmed && $converted['losses'] !== []) {
            return [
                'status' => 'confirmation_required',
                'source_node_id' => $snapshot->id,
                'source_revision' => $head['revision'],
                'losses' => $converted['losses'],
                'managed_node' => null,
            ];
        }

        $actor = $context->actor->authorizable();
        if ($actor === null) {
            throw new HtmlProblem('resource_unavailable', 404, 'Resource is unavailable.');
        }

        $targetName = $name !== null && trim($name) !== ''
            ? trim($name)
            : $this->defaultManagedCopyName($snapshot->name);

        $destinationParent = $parentId ?? $snapshot->parentId;

        try {
            $driveHandle = $this->vaulter->drive($context->drive)->actingAs($actor);
            $created = $this->documents->in($driveHandle)->create(
                name: $targetName,
                type: MarkdownDocumentType::KEY,
                content: $converted['document'],
                parent: $destinationParent,
            );
        } catch (NodeNotFoundException|PermissionDeniedException|ProfileRestrictionException|StorageNotFoundException|DriveArchivedException) {
            throw new HtmlProblem('resource_unavailable', 404, 'Target folder or document is unavailable.');
        }

        return [
            'status' => 'created',
            'source_node_id' => $snapshot->id,
            'source_revision' => $head['revision'],
            'losses' => $converted['losses'],
            'managed_node' => [
                'id' => $created->id,
                'name' => $created->name,
                'type' => MarkdownDocumentType::KEY,
            ],
        ];
    }

    /**
     * Authorize view access for $nodeId, masking missing/unauthorized nodes as 404.
     */
    private function authorizeView(DriveContext $context, string $nodeId): NodeSnapshot
    {
        $actor = $context->actor->authorizable();
        if ($actor === null) {
            throw new HtmlProblem('resource_unavailable', 404, 'Resource is unavailable.');
        }

        try {
            $nodes = $this->vaulter->drive($context->drive)->actingAs($actor)->nodes();
            $snapshot = $nodes->find($nodeId);
            $flags = $nodes->abilities($nodeId)->flags;
            if (($flags[Ability::View->value] ?? false) !== true) {
                throw new HtmlProblem('resource_unavailable', 404, 'Resource is unavailable.');
            }

            return $snapshot;
        } catch (NodeNotFoundException|PermissionDeniedException|ProfileRestrictionException|StorageNotFoundException) {
            throw new HtmlProblem('resource_unavailable', 404, 'Resource is unavailable.');
        }
    }

    /**
     * Authorize edit access for $nodeId, masking missing/unauthorized nodes as 404.
     */
    private function authorizeEdit(DriveContext $context, string $nodeId): NodeSnapshot
    {
        if (!$this->editAccess->canEdit($context, $nodeId)) {
            throw new HtmlProblem('resource_unavailable', 404, 'Resource is unavailable.');
        }

        return $this->authorizeView($context, $nodeId);
    }

    private function canViewNode(DriveContext $context, string $nodeId): bool
    {
        try {
            $this->authorizeView($context, $nodeId);

            return true;
        } catch (HtmlProblem) {
            return false;
        }
    }

    /**
     * @throws JsonException
     *
     * @return array{revision: int, source_text: string, envelope: array<string, mixed>, manifest_revision: int}
     */
    private function ensureHeadInitialized(
        DriveContext $context,
        NodeSnapshot $snapshot,
        string $tenantId,
        string $workspaceId,
    ): array {
        $tenantKey = HostKeyIdentity::column($tenantId);
        $headsTable = $this->tables->table('html_document_heads');

        $existing = $this->database->connection()
            ->table($headsTable)
            ->where('tenant_id', $tenantKey)
            ->where('workspace_id', $workspaceId)
            ->where('document_id', $snapshot->id)
            ->first(['revision', 'source_text', 'envelope_json', 'manifest_revision']);

        if ($existing !== null) {
            return self::mapHeadRow((array) $existing);
        }

        $initialSource = $this->readInitialDocumentSource($context, $snapshot);
        $envelope = SourceEnvelope::inspect($initialSource);
        $now = CarbonImmutable::now('UTC')->toDateTimeString();

        $this->database->transaction(function (Connection $db) use (
            $headsTable,
            $tenantKey,
            $workspaceId,
            $snapshot,
            $initialSource,
            $envelope,
            $now,
        ): void {
            $db->table($headsTable)->insertOrIgnore([
                'tenant_id' => $tenantKey,
                'workspace_id' => $workspaceId,
                'document_id' => $snapshot->id,
                'revision' => 0,
                'content_sha256' => $envelope['content_sha256'],
                'source_text' => $initialSource,
                'envelope_json' => CanonicalJson::encode($envelope),
                'source_blob_id' => null,
                'manifest_revision' => 0,
                'created_at' => $now,
                'updated_at' => $now,
            ]);
        });

        $loaded = $this->database->connection()
            ->table($headsTable)
            ->where('tenant_id', $tenantKey)
            ->where('workspace_id', $workspaceId)
            ->where('document_id', $snapshot->id)
            ->first(['revision', 'source_text', 'envelope_json', 'manifest_revision']);

        if ($loaded === null) {
            return [
                'revision' => 0,
                'source_text' => $initialSource,
                'envelope' => $envelope,
                'manifest_revision' => 0,
            ];
        }

        return self::mapHeadRow((array) $loaded);
    }

    /**
     * @param array<mixed, mixed> $row
     *
     * @throws JsonException
     *
     * @return array{revision: int, source_text: string, envelope: array<string, mixed>, manifest_revision: int}
     */
    private static function mapHeadRow(array $row): array
    {
        $sourceText = is_string($row['source_text'] ?? null) ? $row['source_text'] : '';
        $envelopeJson = is_string($row['envelope_json'] ?? null) ? $row['envelope_json'] : '{}';
        $decoded = json_decode($envelopeJson, true, 512, JSON_THROW_ON_ERROR);

        return [
            'revision' => is_numeric($row['revision'] ?? null) ? (int) $row['revision'] : 0,
            'source_text' => $sourceText,
            'envelope' => is_array($decoded) ? self::toStringKeyMap($decoded) : SourceEnvelope::inspect($sourceText),
            'manifest_revision' => is_numeric($row['manifest_revision'] ?? null) ? (int) $row['manifest_revision'] : 0,
        ];
    }

    /**
     * @param  array<mixed, mixed>  $raw
     * @return array<string, mixed>
     */
    private static function toStringKeyMap(array $raw): array
    {
        $out = [];
        foreach ($raw as $key => $value) {
            $out[(string) $key] = $value;
        }

        return $out;
    }

    private function readInitialDocumentSource(DriveContext $context, NodeSnapshot $snapshot): string
    {
        if (!$snapshot->kind->isDocument()) {
            return '';
        }

        $actor = $context->actor->authorizable();
        if ($actor === null) {
            return '';
        }

        try {
            $doc = $this->documents->in($this->vaulter->drive($context->drive)->actingAs($actor))->content($snapshot->id);
            $arr = $doc->content->toArray();

            return is_string($arr['source'] ?? null) ? $arr['source'] : '';
        } catch (Throwable) {
            return '';
        }
    }

    private function syncDocumentPayloadAndLinks(
        DriveContext $context,
        NodeSnapshot $snapshot,
        string $tenantId,
        string $workspaceId,
        string $profile,
        string $source,
        int $revision,
    ): void {
        $actor = $context->actor->authorizable();
        $docType = $snapshot->document?->type;
        if ($snapshot->kind->isDocument() && $actor !== null && in_array($docType, [HtmlDocumentType::KEY, MarkdownSourceDocumentType::KEY], true)) {
            $docProfile = $docType === MarkdownSourceDocumentType::KEY
                ? HtmlSourceContent::PROFILE_MARKDOWN
                : HtmlSourceContent::PROFILE_HTML;
            try {
                $this->documents->in($this->vaulter->drive($context->drive)->actingAs($actor))->update(
                    $snapshot->id,
                    HtmlSourceContent::fromSource($source, $docProfile)->toArray(),
                );
            } catch (Throwable) {
                // Keep authoritative head update even if document snapshot sync encounters a non-source document type.
            }
        }

        if ($profile === HtmlSourceContent::PROFILE_MARKDOWN) {
            $cursor = $this->markdownLinks->getCursor($tenantId, $workspaceId);
            $this->markdownLinks->indexDocument(
                tenantId: $tenantId,
                workspaceId: $workspaceId,
                sourceDocumentId: $snapshot->id,
                sourceRevision: $revision,
                markdown: $source,
                resolveTargetId: fn (string $_ws, string $title): ?string => $this->resolveNodeIdByTitle($context, $title),
                indexVersion: $cursor['active_index_version'],
            );
        }
    }

    private function resolveNodeIdByTitle(DriveContext $context, string $title): ?string
    {
        $nodesTable = $this->tables->table('nodes');
        $candidates = [$title, $title.'.md', $title.'.markdown'];

        $row = $this->database->connection()
            ->table($nodesTable)
            ->where('drive_id', $context->driveId())
            ->whereNull('trashed_at')
            ->whereIn('name', $candidates)
            ->first(['id']);

        if ($row === null) {
            return null;
        }

        $data = (array) $row;

        return isset($data['id']) && (is_string($data['id']) || is_int($data['id'])) ? (string) $data['id'] : null;
    }

    private function parseRequiredIfMatch(?string $ifMatch, string $nodeId): int
    {
        if ($ifMatch === null || trim($ifMatch) === '') {
            throw new HtmlProblem(
                problemCode: 'precondition_required',
                status: 428,
                detail: 'If-Match or X-Vaulter-If-Match header is required for conditional writes.',
            );
        }

        $parsed = StrongEtag::parsePosition($ifMatch, $nodeId, self::GENERATION);
        if ($parsed === null) {
            throw new HtmlProblem(
                problemCode: 'precondition_failed',
                status: 412,
                detail: 'If-Match header does not match the expected strong ETag format.',
            );
        }

        return $parsed;
    }

    private function profileFor(NodeSnapshot $snapshot): string
    {
        $docType = $snapshot->document?->type;
        if ($docType === MarkdownSourceDocumentType::KEY) {
            return HtmlSourceContent::PROFILE_MARKDOWN;
        }
        $ext = strtolower($snapshot->extension ?? '');
        $mime = strtolower($snapshot->mimeType ?? '');
        if ($mime === 'text/markdown' || $ext === 'md' || $ext === 'markdown') {
            return HtmlSourceContent::PROFILE_MARKDOWN;
        }

        return HtmlSourceContent::PROFILE_HTML;
    }

    private function defaultManagedCopyName(string $sourceName): string
    {
        $base = preg_replace('/\.(?:md|markdown)$/i', '', $sourceName) ?? $sourceName;

        return $base.' (Managed)';
    }

    private function tenantId(DriveContext $context): string
    {
        return (string) HostKeyIdentity::column($context->operation->tenant->id);
    }

    private function workspaceId(DriveContext $context): string
    {
        return (string) $context->driveId();
    }

    private function maxSourceBytes(): int
    {
        $configured = $this->config->get('vaulter-html.max_source_bytes', 4_194_304);

        return is_int($configured) && $configured > 0 ? $configured : 4_194_304;
    }

    private function maxManifestEntries(): int
    {
        $configured = $this->config->get('vaulter-html.max_manifest_entries', 512);

        return is_int($configured) && $configured > 0 ? $configured : 512;
    }

    private function maxBacklinksLimit(): int
    {
        $configured = $this->config->get('vaulter-html.max_backlinks_limit', 200);

        return is_int($configured) && $configured > 0 ? $configured : 200;
    }
}
