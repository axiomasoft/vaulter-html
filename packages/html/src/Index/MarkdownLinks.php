<?php

declare(strict_types=1);

namespace Vaulter\Html\Index;

use PDO;

/**
 * Recoverable PostgreSQL-backed index for Markdown wiki links and backlinks.
 *
 * Key invariants:
 * - Scoped strictly by `workspace_id`.
 * - Tracks stable `target_document_id` separately from `target_display_name`.
 * - Ignores fenced code blocks and inline code spans when extracting links.
 * - Filters visibility of BOTH source and target BEFORE sorting, counting, and pagination.
 * - Never reveals hidden document names, tags, or hidden counts.
 */
final class MarkdownLinks
{
    public const UNAVAILABLE_MESSAGE = 'Ссылка недоступна';

    public function __construct(private readonly PDO $pdo)
    {
    }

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
        string $workspaceId,
        string $sourceDocumentId,
        int $sourceRevision,
        string $markdown,
        callable $resolveTargetId,
        int $indexVersion = 1,
    ): void {
        $del = $this->pdo->prepare(
            'DELETE FROM markdown_links WHERE workspace_id = :ws AND source_document_id = :src AND index_version = :ver'
        );
        $del->execute([
            ':ws' => $workspaceId,
            ':src' => $sourceDocumentId,
            ':ver' => $indexVersion,
        ]);

        $ins = $this->pdo->prepare(
            'INSERT INTO markdown_links (
                workspace_id, source_document_id, source_revision,
                link_start, link_end, target_document_id, target_display_name,
                fragment, alias, index_version
            ) VALUES (
                :ws, :src, :rev, :lstart, :lend, :tid, :tname, :frag, :alias, :ver
            ) ON CONFLICT (workspace_id, source_document_id, source_revision, link_start, link_end, target_display_name)
              DO UPDATE SET target_document_id = EXCLUDED.target_document_id,
                            fragment = EXCLUDED.fragment,
                            alias = EXCLUDED.alias'
        );

        foreach (self::extractWikiTargets($markdown) as $link) {
            $targetId = $resolveTargetId($workspaceId, $link['target']);
            $ins->execute([
                ':ws' => $workspaceId,
                ':src' => $sourceDocumentId,
                ':rev' => $sourceRevision,
                ':lstart' => $link['start'],
                ':lend' => $link['end'],
                ':tid' => $targetId,
                ':tname' => $link['target'],
                ':frag' => $link['fragment'],
                ':alias' => $link['alias'],
                ':ver' => $indexVersion,
            ]);
        }
    }

    /**
     * Handle document deletion before advancing the event cursor.
     */
    public function deleteDocument(string $workspaceId, string $documentId, int $indexVersion = 1): void
    {
        $stmt = $this->pdo->prepare(
            'DELETE FROM markdown_links
             WHERE workspace_id = :ws
               AND index_version = :ver
               AND (source_document_id = :doc OR target_document_id = :doc)'
        );
        $stmt->execute([
            ':ws' => $workspaceId,
            ':ver' => $indexVersion,
            ':doc' => $documentId,
        ]);
    }

    /**
     * Handle rename by matching stable target document ID and updating display name only.
     */
    public function renameTarget(
        string $workspaceId,
        string $targetDocumentId,
        string $newDisplayName,
        int $indexVersion = 1,
    ): void {
        $stmt = $this->pdo->prepare(
            'UPDATE markdown_links
             SET target_display_name = :name
             WHERE workspace_id = :ws
               AND target_document_id = :tid
               AND index_version = :ver'
        );
        $stmt->execute([
            ':name' => $newDisplayName,
            ':ws' => $workspaceId,
            ':tid' => $targetDocumentId,
            ':ver' => $indexVersion,
        ]);
    }

    /**
     * Return active index version and last processed event ID for a workspace.
     *
     * @return array{last_event_id: int, active_index_version: int}
     */
    public function getCursor(string $workspaceId): array
    {
        $stmt = $this->pdo->prepare(
            'SELECT last_event_id, active_index_version FROM markdown_link_cursors WHERE workspace_id = :ws'
        );
        $stmt->execute([':ws' => $workspaceId]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if (!$row) {
            return ['last_event_id' => 0, 'active_index_version' => 1];
        }

        return [
            'last_event_id' => (int) $row['last_event_id'],
            'active_index_version' => (int) $row['active_index_version'],
        ];
    }

    /**
     * Advance the cursor only after the event has been applied.
     */
    public function advanceCursor(string $workspaceId, int $eventId, int $activeVersion = 1): void
    {
        $stmt = $this->pdo->prepare(
            'INSERT INTO markdown_link_cursors (workspace_id, last_event_id, active_index_version)
             VALUES (:ws, :eid, :ver)
             ON CONFLICT (workspace_id)
             DO UPDATE SET last_event_id = GREATEST(markdown_link_cursors.last_event_id, EXCLUDED.last_event_id),
                           active_index_version = EXCLUDED.active_index_version,
                           updated_at = CURRENT_TIMESTAMP'
        );
        $stmt->execute([
            ':ws' => $workspaceId,
            ':eid' => $eventId,
            ':ver' => $activeVersion,
        ]);
    }

    /**
     * Rebuild an authorized subtree into a temporary index version and swap atomically.
     *
     * @param list<array{document_id: string, revision: int, markdown: string}> $documents
     * @param callable(string, string): (?string) $resolveTargetId
     */
    public function rebuildWorkspace(
        string $workspaceId,
        array $documents,
        callable $resolveTargetId,
        int $newEventId,
    ): int {
        $cursor = $this->getCursor($workspaceId);
        $nextVersion = $cursor['active_index_version'] + 1;

        $this->pdo->beginTransaction();
        try {
            $cleanup = $this->pdo->prepare(
                'DELETE FROM markdown_links WHERE workspace_id = :ws AND index_version = :ver'
            );
            $cleanup->execute([':ws' => $workspaceId, ':ver' => $nextVersion]);

            foreach ($documents as $doc) {
                $this->indexDocument(
                    $workspaceId,
                    $doc['document_id'],
                    $doc['revision'],
                    $doc['markdown'],
                    $resolveTargetId,
                    $nextVersion,
                );
            }

            $this->advanceCursor($workspaceId, $newEventId, $nextVersion);
            $this->pdo->commit();
        } catch (\Throwable $e) {
            $this->pdo->rollBack();
            throw $e;
        }

        return $nextVersion;
    }

    /**
     * Query backlinks for a target document, filtering BOTH source and target
     * visibility BEFORE sorting, counting, and pagination.
     *
     * @param callable(string): bool $canReadDocument
     * @return array{total: int, items: list<array<string, mixed>>}
     */
    public function backlinksFor(
        string $workspaceId,
        string $targetDocumentId,
        callable $canReadDocument,
        int $limit = 50,
        int $offset = 0,
    ): array {
        if (!$canReadDocument($targetDocumentId)) {
            return ['total' => 0, 'items' => []];
        }

        $cursor = $this->getCursor($workspaceId);
        $stmt = $this->pdo->prepare(
            'SELECT source_document_id, source_revision, link_start, link_end,
                    target_document_id, target_display_name, fragment, alias
             FROM markdown_links
             WHERE workspace_id = :ws
               AND target_document_id = :tid
               AND index_version = :ver
             ORDER BY source_document_id ASC, link_start ASC'
        );
        $stmt->execute([
            ':ws' => $workspaceId,
            ':tid' => $targetDocumentId,
            ':ver' => $cursor['active_index_version'],
        ]);

        $visible = [];
        while ($row = $stmt->fetch(PDO::FETCH_ASSOC)) {
            if ($canReadDocument((string) $row['source_document_id'])) {
                $visible[] = $row;
            }
        }

        $total = count($visible);
        $items = array_slice($visible, $offset, $limit);

        return [
            'total' => $total,
            'items' => array_values($items),
        ];
    }
}
