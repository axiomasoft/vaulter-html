<?php

declare(strict_types=1);

namespace Vaulter\Html\Read;

use Dom\Element;
use Dom\HTMLDocument;
use Dom\Node;
use Packman\Attributes\Api;
use Vaulter\Configuration\DatabaseOptions;
use Vaulter\Database\VaulterDatabase;
use Vaulter\Html\Support\HostKeyIdentity;
use Vaulter\Html\Support\SourceEnvelope;

/**
 * Provides authorized HTML section projections and search match citations matching
 * the contract expected by `vaulter-ai-html` (`HtmlSectionReader` and `HtmlCitations`).
 *
 * Uses PHP 8.5's HTML5-compliant `\Dom\HTMLDocument` parser, never regex, and excludes
 * hidden elements (`script`, `style`, `template`, `noscript`, `hidden`, `aria-hidden="true"`,
 * `display:none`, `visibility:hidden`) and ancestors with hidden descendants.
 */
#[Api(since: '1.0')]
final readonly class HtmlSectionSourceProvider
{
    public const int MAX_SNIPPET_LENGTH = 1024;

    /** @var list<string> */
    private const array HIDDEN_TAGS = ['script', 'style', 'template', 'noscript'];

    public function __construct(
        private VaulterDatabase $database,
        private DatabaseOptions $tables,
    ) {}

    /**
     * Resolve an authorized section selection in the exact shape expected by `Vaulter\Ai\Html\Read\HtmlSectionReader`.
     *
     * @return array{
     *     text: string,
     *     revision_id: string,
     *     section_id: string,
     *     subject: string,
     *     resource_id: string,
     *     truncated: bool,
     *     loss_report_ref: ?string,
     *     generation: int,
     *     position: int,
     *     boundaries_reliable: bool
     * }|null
     */
    public function resolveSelection(
        string $tenantId,
        string $workspaceId,
        string $resourceId,
        string $effectiveSubject,
        string $sectionId,
        string $revisionId,
        string $selectionId,
        bool $authorized,
    ): ?array {
        if (!$authorized || $selectionId === '' || $sectionId === '' || $revisionId === '') {
            return null;
        }

        $head = $this->loadHead($tenantId, $workspaceId, $resourceId);
        if ($head === null) {
            return null;
        }

        $expectedRevisionId = 'rev-'.$head['revision'];
        if ($revisionId !== $expectedRevisionId && $revisionId !== (string) $head['revision']) {
            return null;
        }

        $envelope = SourceEnvelope::inspect($head['source_text']);
        if ($envelope['encoding'] !== 'utf-8') {
            return null;
        }

        $sections = self::extractVisibleSections($head['source_text']);
        $section = $sections[$sectionId] ?? null;
        if ($section === null) {
            return null;
        }

        return [
            'text' => $section['text'],
            'revision_id' => $revisionId,
            'section_id' => $sectionId,
            'subject' => $effectiveSubject,
            'resource_id' => $resourceId,
            'truncated' => false,
            'loss_report_ref' => null,
            'generation' => 1,
            'position' => $head['revision'],
            'boundaries_reliable' => true,
        ];
    }

    /**
     * Search visible sections and return normalized citation descriptors matching `Vaulter\Ai\Html\Read\HtmlCitations`.
     *
     * @return list<array{
     *     section_id: string,
     *     snippet: string,
     *     revision_id: string,
     *     selection_id: string,
     *     byte_start: int,
     *     byte_end: int
     * }>
     */
    public function searchCitations(
        string $tenantId,
        string $workspaceId,
        string $resourceId,
        string $query,
        bool $authorized,
        int $maxMatches = 10,
    ): array {
        $trimmed = trim($query);
        if (!$authorized || $trimmed === '' || $maxMatches < 1) {
            return [];
        }

        $head = $this->loadHead($tenantId, $workspaceId, $resourceId);
        if ($head === null) {
            return [];
        }

        $envelope = SourceEnvelope::inspect($head['source_text']);
        if ($envelope['encoding'] !== 'utf-8') {
            return [];
        }

        $revisionId = 'rev-'.$head['revision'];
        $sections = self::extractVisibleSections($head['source_text']);
        $needleLower = mb_strtolower($trimmed, 'UTF-8');
        $citations = [];

        foreach ($sections as $sectionId => $section) {
            $text = $section['text'];
            if ($text === '') {
                continue;
            }

            $textLower = mb_strtolower($text, 'UTF-8');
            $charPos = mb_strpos($textLower, $needleLower, 0, 'UTF-8');
            if ($charPos === false) {
                continue;
            }

            $prefix = mb_substr($text, 0, $charPos, 'UTF-8');
            $matchedSlice = mb_substr($text, $charPos, mb_strlen($trimmed, 'UTF-8'), 'UTF-8');
            $byteStart = strlen($prefix);
            $byteEnd = $byteStart + strlen($matchedSlice);

            $snippetStart = max(0, $charPos - 80);
            $snippet = mb_substr($text, $snippetStart, self::MAX_SNIPPET_LENGTH, 'UTF-8');

            $citations[] = [
                'section_id' => $sectionId,
                'snippet' => $snippet,
                'revision_id' => $revisionId,
                'selection_id' => 'sel-'.substr(hash('sha256', $resourceId.':'.$revisionId.':'.$sectionId), 0, 16),
                'byte_start' => $byteStart,
                'byte_end' => $byteEnd,
            ];

            if (count($citations) >= $maxMatches) {
                break;
            }
        }

        return $citations;
    }

    /**
     * Extract visible HTML sections keyed by deterministic structural sectionId (`/tag[idx]/...`).
     * Excludes hidden nodes and any ancestor containing a hidden descendant.
     *
     * @return array<string, array{tag: string, text: string}>
     */
    public static function extractVisibleSections(string $htmlSource): array
    {
        $content = str_starts_with($htmlSource, SourceEnvelope::UTF8_BOM)
            ? substr($htmlSource, 3)
            : $htmlSource;

        $wrapped = '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>'.$content.'</body></html>';
        $dom = HTMLDocument::createFromString($wrapped, LIBXML_NOERROR);
        $body = $dom->body;
        if ($body === null) {
            return [];
        }

        /** @var array<string, array{tag: string, text: string}> $sections */
        $sections = [];
        $rootIndex = 0;

        foreach ($body->childNodes as $child) {
            if (!$child instanceof Element) {
                continue;
            }
            self::walkElement($child, '', $rootIndex, $sections);
            $rootIndex++;
        }

        return $sections;
    }

    /**
     * @param  array<string, array{tag: string, text: string}> $sections
     * @return bool                                            true if this subtree contains any hidden node
     */
    private static function walkElement(Element $element, string $parentPath, int $siblingIndex, array &$sections): bool
    {
        $tag = strtolower($element->localName);
        $path = $parentPath.'/'.$tag.'['.$siblingIndex.']';
        $isHidden = self::isHiddenElement($element, $tag);

        $hasHiddenDescendant = false;
        $childIndex = 0;
        foreach ($element->childNodes as $child) {
            if ($child instanceof Element) {
                $childHidden = self::walkElement($child, $path, $childIndex, $sections);
                if ($childHidden) {
                    $hasHiddenDescendant = true;
                }
                $childIndex++;
            }
        }

        if ($isHidden || $hasHiddenDescendant) {
            return true;
        }

        $text = self::collectText($element);
        $sections[$path] = [
            'tag' => $tag,
            'text' => $text,
        ];

        return false;
    }

    private static function isHiddenElement(Element $element, string $tag): bool
    {
        if (in_array($tag, self::HIDDEN_TAGS, true)) {
            return true;
        }

        if ($element->hasAttribute('hidden')) {
            return true;
        }

        $ariaHidden = $element->getAttribute('aria-hidden');
        if ($ariaHidden !== null && strtolower(trim($ariaHidden)) === 'true') {
            return true;
        }

        $style = $element->getAttribute('style');
        if ($style !== null) {
            $normalizedStyle = strtolower((string) preg_replace('/\s+/', '', $style));
            if (str_contains($normalizedStyle, 'display:none') || str_contains($normalizedStyle, 'visibility:hidden')) {
                return true;
            }
        }

        return false;
    }

    private static function collectText(Node $node): string
    {
        return $node->textContent ?? '';
    }

    /**
     * @return array{revision: int, source_text: string}|null
     */
    private function loadHead(string $tenantId, string $workspaceId, string $resourceId): ?array
    {
        $tenantKey = HostKeyIdentity::column($tenantId);

        $row = $this->database->connection()
            ->table($this->tables->table('html_document_heads'))
            ->where('tenant_id', $tenantKey)
            ->where('workspace_id', $workspaceId)
            ->where('document_id', $resourceId)
            ->first(['revision', 'source_text']);

        if ($row === null) {
            return null;
        }

        $data = (array) $row;

        return [
            'revision' => is_numeric($data['revision'] ?? null) ? (int) $data['revision'] : 0,
            'source_text' => is_string($data['source_text'] ?? null) ? $data['source_text'] : '',
        ];
    }
}
