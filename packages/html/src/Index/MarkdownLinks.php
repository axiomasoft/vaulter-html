<?php

declare(strict_types=1);

namespace Vaulter\Html\Index;

use Carbon\CarbonImmutable;
use Illuminate\Database\Connection;
use Illuminate\Database\Query\Builder;
use Packman\Attributes\Api;
use Vaulter\Configuration\DatabaseOptions;
use Vaulter\Database\VaulterDatabase;
use Vaulter\Html\Support\HostKeyIdentity;

/**
 * Recoverable tenant- and workspace-scoped index for Markdown wiki links and backlinks.
 *
 * Key invariants:
 * - Scoped strictly by `tenant_id` and `workspace_id`.
 * - Tracks stable `target_document_id` separately from `target_display_name`.
 * - Ignores fenced code blocks and inline code spans when extracting links.
 * - Filters visibility of BOTH target and distinct source documents BEFORE SQL COUNT and LIMIT/OFFSET/keyset pagination.
 * - Never reveals hidden document names, tags, or hidden counts.
 */
#[Api(since: '1.0')]
final readonly class MarkdownLinks
{
    public const string UNAVAILABLE_MESSAGE = 'Ссылка недоступна';

    private const int SOURCE_ID_BATCH_SIZE = 500;

    public function __construct(
        private VaulterDatabase $database,
        private DatabaseOptions $tables,
    ) {}

    /**
     * Extract `[[target#fragment|alias]]` links while ignoring code blocks and inline code.
     *
     * @return list<array{target: string, fragment: ?string, alias: ?string, start: int, end: int}>
     */
    public static function extractWikiTargets(string $markdown): array
    {
        $results = [];
        $len = strlen($markdown);
        $i = 0;
        $inFence = null;
        $atLineStart = true;

        while ($i < $len) {
            if ($atLineStart) {
                $ws = $i;
                while ($ws < $len && ($markdown[$ws] === ' ' || $markdown[$ws] === "\t")) {
                    $ws++;
                }
                if ($ws - $i <= 3 && $ws < $len && ($markdown[$ws] === '`' || $markdown[$ws] === '~')) {
                    $ch = $markdown[$ws];
                    $runEnd = $ws;
                    while ($runEnd < $len && $markdown[$runEnd] === $ch) {
                        $runEnd++;
                    }
                    if ($runEnd - $ws >= 3) {
                        $fence = substr($markdown, $ws, $runEnd - $ws);
                        if ($inFence === null) {
                            $inFence = $fence;
                        } elseif ($fence[0] === $inFence[0] && strlen($fence) >= strlen($inFence)) {
                            $inFence = null;
                        }
                        $nl = strpos($markdown, "\n", $runEnd);
                        $i = $nl === false ? $len : $nl + 1;
                        $atLineStart = true;

                        continue;
                    }
                }
                $atLineStart = false;
            }

            $ch = $markdown[$i];
            if ($ch === "\n") {
                $i++;
                $atLineStart = true;

                continue;
            }

            if ($inFence !== null) {
                $i++;

                continue;
            }

            if ($ch === '`') {
                $tickEnd = $i;
                while ($tickEnd < $len && $markdown[$tickEnd] === '`') {
                    $tickEnd++;
                }
                $needle = str_repeat('`', $tickEnd - $i);
                $searchFrom = $tickEnd;
                $closed = false;
                while ($searchFrom < $len) {
                    $found = strpos($markdown, $needle, $searchFrom);
                    if ($found === false) {
                        break;
                    }
                    $after = $found + strlen($needle);
                    if ($after >= $len || $markdown[$after] !== '`') {
                        $i = $after;
                        $closed = true;
                        break;
                    }
                    $searchFrom = $after + 1;
                }
                if (!$closed) {
                    $i = $tickEnd;
                }

                continue;
            }

            if ($ch === '[' && $i + 1 < $len && $markdown[$i + 1] === '[') {
                $closeIdx = strpos($markdown, ']]', $i + 2);
                if ($closeIdx !== false) {
                    $inner = substr($markdown, $i + 2, $closeIdx - ($i + 2));
                    if (!str_contains($inner, "\n")) {
                        $parsed = self::parseWikiInner($inner);
                        if ($parsed['target'] !== '') {
                            $results[] = [
                                'target' => $parsed['target'],
                                'fragment' => $parsed['fragment'],
                                'alias' => $parsed['alias'],
                                'start' => $i,
                                'end' => $closeIdx + 2,
                            ];
                        }
                        $i = $closeIdx + 2;

                        continue;
                    }
                }
            }

            $i++;
        }

        return $results;
    }

    /**
     * @return array{target: string, fragment: ?string, alias: ?string}
     */
    private static function parseWikiInner(string $inner): array
    {
        $targetPart = $inner;
        $alias = null;

        $pipeIdx = strpos($inner, '|');
        if ($pipeIdx !== false) {
            $targetPart = substr($inner, 0, $pipeIdx);
            $trimmedAlias = trim(substr($inner, $pipeIdx + 1));
            $alias = $trimmedAlias !== '' ? $trimmedAlias : null;
        }

        $target = $targetPart;
        $fragment = null;

        $hashIdx = strpos($targetPart, '#');
        if ($hashIdx !== false) {
            $target = substr($targetPart, 0, $hashIdx);
            $trimmedFragment = trim(substr($targetPart, $hashIdx + 1));
            $fragment = $trimmedFragment !== '' ? $trimmedFragment : null;
        }

        return [
            'target' => trim($target),
            'fragment' => $fragment,
            'alias' => $alias,
        ];
    }

    /**
     * Index a single source document revision. Safe for repeated delivery.
     *
     * @param callable(string, string): (?string) $resolveTargetId
     */
    public function indexDocument(
        string $tenantId,
        string $workspaceId,
        string $sourceDocumentId,
        int $sourceRevision,
        string $markdown,
        callable $resolveTargetId,
        int $indexVersion = 1,
    ): void {
        $tenantKey = HostKeyIdentity::column($tenantId);
        $links = self::extractWikiTargets($markdown);
        $now = CarbonImmutable::now('UTC')->toDateTimeString();

        $this->database->transaction(function (Connection $db) use (
            $tenantKey,
            $workspaceId,
            $sourceDocumentId,
            $sourceRevision,
            $links,
            $resolveTargetId,
            $indexVersion,
            $now,
        ): void {
            $table = $this->tables->table('markdown_links');

            $db->table($table)
                ->where('tenant_id', $tenantKey)
                ->where('workspace_id', $workspaceId)
                ->where('source_document_id', $sourceDocumentId)
                ->where('index_version', $indexVersion)
                ->delete();

            $rows = [];
            foreach ($links as $link) {
                $targetId = $resolveTargetId($workspaceId, $link['target']);
                $rows[] = [
                    'tenant_id' => $tenantKey,
                    'workspace_id' => $workspaceId,
                    'source_document_id' => $sourceDocumentId,
                    'source_revision' => $sourceRevision,
                    'link_start' => $link['start'],
                    'link_end' => $link['end'],
                    'target_document_id' => $targetId,
                    'target_display_name' => $link['target'],
                    'fragment' => $link['fragment'],
                    'alias' => $link['alias'],
                    'index_version' => $indexVersion,
                    'updated_at' => $now,
                ];
            }

            if ($rows !== []) {
                $db->table($table)->upsert(
                    $rows,
                    ['tenant_id', 'workspace_id', 'source_document_id', 'source_revision', 'link_start', 'link_end', 'target_display_name'],
                    ['target_document_id', 'fragment', 'alias', 'updated_at'],
                );
            }
        });
    }

    /**
     * Handle document deletion before advancing the event cursor.
     */
    public function deleteDocument(
        string $tenantId,
        string $workspaceId,
        string $documentId,
        int $indexVersion = 1,
    ): void {
        $tenantKey = HostKeyIdentity::column($tenantId);

        $this->database->transaction(function (Connection $db) use ($tenantKey, $workspaceId, $documentId, $indexVersion): void {
            $db->table($this->tables->table('markdown_links'))
                ->where('tenant_id', $tenantKey)
                ->where('workspace_id', $workspaceId)
                ->where('index_version', $indexVersion)
                ->where(static function (Builder $query) use ($documentId): void {
                    $query->where('source_document_id', $documentId)
                        ->orWhere('target_document_id', $documentId);
                })
                ->delete();
        });
    }

    /**
     * Handle rename by matching stable target document ID and updating display name only.
     */
    public function renameTarget(
        string $tenantId,
        string $workspaceId,
        string $targetDocumentId,
        string $newDisplayName,
        int $indexVersion = 1,
    ): void {
        $tenantKey = HostKeyIdentity::column($tenantId);
        $now = CarbonImmutable::now('UTC')->toDateTimeString();

        $this->database->transaction(function (Connection $db) use (
            $tenantKey,
            $workspaceId,
            $targetDocumentId,
            $newDisplayName,
            $indexVersion,
            $now,
        ): void {
            $db->table($this->tables->table('markdown_links'))
                ->where('tenant_id', $tenantKey)
                ->where('workspace_id', $workspaceId)
                ->where('target_document_id', $targetDocumentId)
                ->where('index_version', $indexVersion)
                ->update([
                    'target_display_name' => $newDisplayName,
                    'updated_at' => $now,
                ]);
        });
    }

    /**
     * Return active index version and last processed event ID for a tenant workspace.
     *
     * @return array{last_event_id: int, active_index_version: int}
     */
    public function getCursor(string $tenantId, string $workspaceId): array
    {
        $tenantKey = HostKeyIdentity::column($tenantId);

        $row = $this->database->connection()
            ->table($this->tables->table('markdown_link_cursors'))
            ->where('tenant_id', $tenantKey)
            ->where('workspace_id', $workspaceId)
            ->first(['last_event_id', 'active_index_version']);

        if ($row === null) {
            return ['last_event_id' => 0, 'active_index_version' => 1];
        }

        $data = (array) $row;

        return [
            'last_event_id' => is_numeric($data['last_event_id'] ?? null) ? (int) $data['last_event_id'] : 0,
            'active_index_version' => is_numeric($data['active_index_version'] ?? null) ? (int) $data['active_index_version'] : 1,
        ];
    }

    /**
     * Advance the cursor monotonically only after the event has been applied.
     */
    public function advanceCursor(
        string $tenantId,
        string $workspaceId,
        int $eventId,
        int $activeVersion = 1,
    ): void {
        $tenantKey = HostKeyIdentity::column($tenantId);
        $now = CarbonImmutable::now('UTC')->toDateTimeString();

        $this->database->transaction(function (Connection $db) use ($tenantKey, $workspaceId, $eventId, $activeVersion, $now): void {
            $table = $this->tables->table('markdown_link_cursors');

            $existing = $db->table($table)
                ->where('tenant_id', $tenantKey)
                ->where('workspace_id', $workspaceId)
                ->first(['last_event_id']);

            if ($existing === null) {
                $db->table($table)->insert([
                    'tenant_id' => $tenantKey,
                    'workspace_id' => $workspaceId,
                    'last_event_id' => $eventId,
                    'active_index_version' => $activeVersion,
                    'updated_at' => $now,
                ]);

                return;
            }

            $existingData = (array) $existing;
            $existingEventId = is_numeric($existingData['last_event_id'] ?? null) ? (int) $existingData['last_event_id'] : 0;
            $nextEventId = max($existingEventId, $eventId);

            $db->table($table)
                ->where('tenant_id', $tenantKey)
                ->where('workspace_id', $workspaceId)
                ->update([
                    'last_event_id' => $nextEventId,
                    'active_index_version' => $activeVersion,
                    'updated_at' => $now,
                ]);
        });
    }

    /**
     * Rebuild an authorized subtree into a new index version and swap the cursor atomically.
     *
     * @param list<array{document_id: string, revision: int, markdown: string}> $documents
     * @param callable(string, string): (?string)                               $resolveTargetId
     */
    public function rebuildWorkspace(
        string $tenantId,
        string $workspaceId,
        array $documents,
        callable $resolveTargetId,
        int $newEventId,
    ): int {
        $tenantKey = HostKeyIdentity::column($tenantId);

        return $this->database->transaction(function (Connection $db) use (
            $tenantId,
            $tenantKey,
            $workspaceId,
            $documents,
            $resolveTargetId,
            $newEventId,
        ): int {
            $cursor = $this->getCursor($tenantId, $workspaceId);
            $nextVersion = $cursor['active_index_version'] + 1;

            $db->table($this->tables->table('markdown_links'))
                ->where('tenant_id', $tenantKey)
                ->where('workspace_id', $workspaceId)
                ->where('index_version', $nextVersion)
                ->delete();

            foreach ($documents as $doc) {
                $this->indexDocument(
                    $tenantId,
                    $workspaceId,
                    $doc['document_id'],
                    $doc['revision'],
                    $doc['markdown'],
                    $resolveTargetId,
                    $nextVersion,
                );
            }

            $this->advanceCursor($tenantId, $workspaceId, $newEventId, $nextVersion);

            return $nextVersion;
        });
    }

    /**
     * Query paginated visible backlinks for a target document, pushing visibility filtering
     * and COUNT/LIMIT/keyset pagination into SQL instead of loading all backlinks into PHP RAM.
     *
     * @param callable(string): bool $canReadDocument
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
    public function backlinksFor(
        string $tenantId,
        string $workspaceId,
        string $targetDocumentId,
        callable $canReadDocument,
        int $limit = 50,
        int $offset = 0,
        ?string $cursor = null,
    ): array {
        if (!$canReadDocument($targetDocumentId)) {
            return ['total' => 0, 'items' => [], 'next_cursor' => null];
        }

        $safeLimit = max(1, min($limit, 200));
        $safeOffset = max(0, $offset);
        $tenantKey = HostKeyIdentity::column($tenantId);
        $activeVersion = $this->getCursor($tenantId, $workspaceId)['active_index_version'];
        $table = $this->tables->table('markdown_links');
        $db = $this->database->connection();

        // Collect distinct candidate source document IDs in keyset batches and authorize each unique ID once.
        /** @var list<string> $visibleSourceIds */
        $visibleSourceIds = [];
        $lastSeenSourceId = null;

        while (true) {
            $distinctQuery = $db->table($table)
                ->select('source_document_id')
                ->distinct()
                ->where('tenant_id', $tenantKey)
                ->where('workspace_id', $workspaceId)
                ->where('target_document_id', $targetDocumentId)
                ->where('index_version', $activeVersion)
                ->orderBy('source_document_id')
                ->limit(self::SOURCE_ID_BATCH_SIZE);

            if ($lastSeenSourceId !== null) {
                $distinctQuery->where('source_document_id', '>', $lastSeenSourceId);
            }

            /** @var list<mixed> $batch */
            $batch = $distinctQuery->pluck('source_document_id')->all();
            if ($batch === []) {
                break;
            }

            foreach ($batch as $rawId) {
                $sourceId = is_string($rawId) || is_int($rawId) ? (string) $rawId : '';
                if ($sourceId === '') {
                    continue;
                }
                $lastSeenSourceId = $sourceId;
                if ($canReadDocument($sourceId)) {
                    $visibleSourceIds[] = $sourceId;
                }
            }

            if (count($batch) < self::SOURCE_ID_BATCH_SIZE) {
                break;
            }
        }

        if ($visibleSourceIds === []) {
            return ['total' => 0, 'items' => [], 'next_cursor' => null];
        }

        $total = 0;
        foreach (array_chunk($visibleSourceIds, self::SOURCE_ID_BATCH_SIZE) as $chunk) {
            $total += $db->table($table)
                ->where('tenant_id', $tenantKey)
                ->where('workspace_id', $workspaceId)
                ->where('target_document_id', $targetDocumentId)
                ->where('index_version', $activeVersion)
                ->whereIn('source_document_id', $chunk)
                ->count();
        }

        $decodedCursor = self::decodeCursor($cursor);
        $pageQuery = $db->table($table)
            ->select([
                'source_document_id',
                'source_revision',
                'link_start',
                'link_end',
                'target_document_id',
                'target_display_name',
                'fragment',
                'alias',
            ])
            ->where('tenant_id', $tenantKey)
            ->where('workspace_id', $workspaceId)
            ->where('target_document_id', $targetDocumentId)
            ->where('index_version', $activeVersion)
            ->where(static function (Builder $query) use ($visibleSourceIds): void {
                foreach (array_chunk($visibleSourceIds, self::SOURCE_ID_BATCH_SIZE) as $chunk) {
                    $query->orWhereIn('source_document_id', $chunk);
                }
            })
            ->orderBy('source_document_id')
            ->orderBy('link_start')
            ->limit($safeLimit + 1);

        if ($decodedCursor !== null) {
            $afterSource = $decodedCursor['source_document_id'];
            $afterStart = $decodedCursor['link_start'];
            $pageQuery->where(static function (Builder $query) use ($afterSource, $afterStart): void {
                $query->where('source_document_id', '>', $afterSource)
                    ->orWhere(static function (Builder $nested) use ($afterSource, $afterStart): void {
                        $nested->where('source_document_id', $afterSource)
                            ->where('link_start', '>', $afterStart);
                    });
            });
        } elseif ($safeOffset > 0) {
            $pageQuery->offset($safeOffset);
        }

        $rawRows = $pageQuery->get()->all();
        $hasMore = count($rawRows) > $safeLimit;
        if ($hasMore) {
            array_pop($rawRows);
        }

        $items = [];
        foreach ($rawRows as $row) {
            $sourceDocId = isset($row->source_document_id) && (is_string($row->source_document_id) || is_int($row->source_document_id))
                ? (string) $row->source_document_id
                : '';
            $sourceRev = isset($row->source_revision) && is_numeric($row->source_revision) ? (int) $row->source_revision : 0;
            $linkStart = isset($row->link_start) && is_numeric($row->link_start) ? (int) $row->link_start : 0;
            $linkEnd = isset($row->link_end) && is_numeric($row->link_end) ? (int) $row->link_end : 0;
            $targetDocId = isset($row->target_document_id) && (is_string($row->target_document_id) || is_int($row->target_document_id))
                ? (string) $row->target_document_id
                : '';
            $targetDisplay = isset($row->target_display_name) && is_string($row->target_display_name)
                ? $row->target_display_name
                : '';
            $fragment = isset($row->fragment) && is_string($row->fragment) ? $row->fragment : null;
            $alias = isset($row->alias) && is_string($row->alias) ? $row->alias : null;

            $items[] = [
                'source_document_id' => $sourceDocId,
                'source_revision' => $sourceRev,
                'link_start' => $linkStart,
                'link_end' => $linkEnd,
                'target_document_id' => $targetDocId,
                'target_display_name' => $targetDisplay,
                'fragment' => $fragment,
                'alias' => $alias,
            ];
        }

        $nextCursor = null;
        if ($hasMore && $items !== []) {
            $last = $items[count($items) - 1];
            $nextCursor = self::encodeCursor($last['source_document_id'], $last['link_start']);
        }

        return [
            'total' => $total,
            'items' => $items,
            'next_cursor' => $nextCursor,
        ];
    }

    private static function encodeCursor(string $sourceDocumentId, int $linkStart): string
    {
        $json = json_encode(['s' => $sourceDocumentId, 'p' => $linkStart]);

        return is_string($json) ? rtrim(strtr(base64_encode($json), '+/', '-_'), '=') : '';
    }

    /**
     * @return array{source_document_id: string, link_start: int}|null
     */
    private static function decodeCursor(?string $cursor): ?array
    {
        if ($cursor === null || $cursor === '') {
            return null;
        }

        $padded = strtr($cursor, '-_', '+/');
        $mod = strlen($padded) % 4;
        if ($mod !== 0) {
            $padded .= str_repeat('=', 4 - $mod);
        }

        $decoded = base64_decode($padded, true);
        if (!is_string($decoded)) {
            return null;
        }

        $data = json_decode($decoded, true);
        if (!is_array($data) || !isset($data['s'], $data['p']) || !is_string($data['s']) || !is_int($data['p']) || $data['p'] < 0) {
            return null;
        }

        return [
            'source_document_id' => $data['s'],
            'link_start' => $data['p'],
        ];
    }
}
