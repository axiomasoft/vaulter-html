<?php

declare(strict_types=1);

namespace Vaulter\Html\Conversion;

use Packman\Attributes\Api;
use Vaulter\Documents\Content\TipTap\LinkSchemeValidator;
use Vaulter\Documents\Content\TipTap\TipTapCodec;
use Vaulter\Documents\Content\TipTap\TipTapSchema;
use Vaulter\Html\Support\SourceEnvelope;

/**
 * Converts Markdown source bytes into a schema-validated TipTap ProseMirror JSON document
 * (`TipTapSchema::markdown()`) accompanied by an explicit lossless conversion loss report.
 */
#[Api(since: '1.0')]
final readonly class MarkdownToManagedConverter
{
    /**
     * Convert Markdown source into a validated TipTap JSON document and structured loss report.
     *
     * @return array{
     *     document: array<string, mixed>,
     *     losses: list<array{kind: string, line: int, reason: string}>
     * }
     */
    public function convert(string $markdownSource): array
    {
        $content = str_starts_with($markdownSource, SourceEnvelope::UTF8_BOM)
            ? substr($markdownSource, 3)
            : $markdownSource;

        $normalized = str_replace(["\r\n", "\r"], "\n", $content);
        $lines = explode("\n", $normalized);
        $lineCount = count($lines);

        $blocks = [];
        $losses = [];
        $i = 0;

        // 1. Optional YAML frontmatter at line 1.
        if (trim($lines[0]) === '---') {
            $closeIdx = -1;
            for ($j = 1; $j < $lineCount; $j++) {
                $trimmed = trim($lines[$j]);
                if ($trimmed === '---' || $trimmed === '...') {
                    $closeIdx = $j;
                    break;
                }
            }
            if ($closeIdx !== -1) {
                $losses[] = [
                    'kind' => 'frontmatter',
                    'line' => 1,
                    'reason' => 'YAML frontmatter is excluded from managed TipTap documents.',
                ];
                $i = $closeIdx + 1;
            }
        }

        while ($i < $lineCount) {
            $line = $lines[$i];
            $trimmed = trim($line);

            if ($trimmed === '') {
                $i++;

                continue;
            }

            // Fenced code blocks.
            if (preg_match('/^\s*(`{3,}|~{3,})(.*)$/', $line, $fenceMatch) === 1) {
                $marker = $fenceMatch[1];
                $langParts = preg_split('/\s+/', trim($fenceMatch[2]));
                $language = is_array($langParts) && isset($langParts[0]) && $langParts[0] !== '' ? $langParts[0] : null;
                $startLine = $i + 1;
                $codeLines = [];
                $i++;
                $closePattern = '/^\s*'.preg_quote($marker[0], '/').'{'.strlen($marker).',}\s*$/';
                while ($i < $lineCount) {
                    if (preg_match($closePattern, $lines[$i]) === 1) {
                        $i++;
                        break;
                    }
                    $codeLines[] = $lines[$i];
                    $i++;
                }

                if ($language !== null && in_array(strtolower($language), ['mermaid', 'plantuml', 'graphviz'], true)) {
                    $losses[] = [
                        'kind' => 'diagram',
                        'line' => $startLine,
                        'reason' => sprintf('Diagram fence (%s) is preserved as plain code block in managed copy.', $language),
                    ];
                }

                $codeText = implode("\n", $codeLines);
                $codeBlock = [
                    'type' => 'codeBlock',
                    'attrs' => ['language' => $language],
                ];
                if ($codeText !== '') {
                    $codeBlock['content'] = [['type' => 'text', 'text' => $codeText]];
                }
                $blocks[] = $codeBlock;

                continue;
            }

            // Display math block ($$ ... $$).
            if (str_starts_with($trimmed, '$$')) {
                $startLine = $i + 1;
                if ($trimmed === '$$' || !str_ends_with($trimmed, '$$') || strlen($trimmed) === 2) {
                    $i++;
                    while ($i < $lineCount) {
                        if (str_ends_with(trim($lines[$i]), '$$')) {
                            $i++;
                            break;
                        }
                        $i++;
                    }
                } else {
                    $i++;
                }
                $losses[] = [
                    'kind' => 'math-block',
                    'line' => $startLine,
                    'reason' => 'Math block is not part of the fixed TipTap Markdown schema.',
                ];

                continue;
            }

            // GFM table.
            if (
                str_contains($line, '|')
                && $i + 1 < $lineCount
                && preg_match('/^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/', $lines[$i + 1]) === 1
            ) {
                $startLine = $i + 1;
                $i += 2;
                while ($i < $lineCount && str_contains($lines[$i], '|') && trim($lines[$i]) !== '') {
                    $i++;
                }
                $losses[] = [
                    'kind' => 'table',
                    'line' => $startLine,
                    'reason' => 'Tables are not part of the fixed TipTap Markdown schema.',
                ];

                continue;
            }

            // Raw HTML block.
            if (preg_match('/^\s*<(?:[a-zA-Z][a-zA-Z0-9-]*|!--)/', $line) === 1) {
                $losses[] = [
                    'kind' => 'raw-html',
                    'line' => $i + 1,
                    'reason' => 'Raw HTML fragment is not represented in the fixed TipTap Markdown schema.',
                ];
                $i++;

                continue;
            }

            // Horizontal rule.
            if (preg_match('/^\s{0,3}(?:[-*_]\s*){3,}$/', $line) === 1) {
                $blocks[] = ['type' => 'horizontalRule'];
                $i++;

                continue;
            }

            // ATX Heading.
            if (preg_match('/^\s{0,3}(#{1,6})\s+(.*)$/', $line, $headMatch) === 1) {
                $level = strlen($headMatch[1]);
                $text = rtrim(preg_replace('/\s+#+\s*$/', '', $headMatch[2]) ?? $headMatch[2]);
                $inline = self::parseInline($text, $i + 1, $losses);
                $heading = [
                    'type' => 'heading',
                    'attrs' => ['level' => $level],
                ];
                if ($inline !== []) {
                    $heading['content'] = $inline;
                }
                $blocks[] = $heading;
                $i++;

                continue;
            }

            // Blockquote.
            if (preg_match('/^\s{0,3}>\s?(.*)$/', $line) === 1) {
                $quoteLines = [];
                $quoteStartLine = $i + 1;
                while ($i < $lineCount && preg_match('/^\s{0,3}>\s?(.*)$/', $lines[$i], $qMatch) === 1) {
                    $quoteLines[] = $qMatch[1];
                    $i++;
                }
                $quoteText = trim(implode("\n", $quoteLines));
                $inline = self::parseInline($quoteText, $quoteStartLine, $losses);
                $para = ['type' => 'paragraph'];
                if ($inline !== []) {
                    $para['content'] = $inline;
                }
                $blocks[] = [
                    'type' => 'blockquote',
                    'content' => [$para],
                ];

                continue;
            }

            // Bullet list.
            if (preg_match('/^\s*[-*+]\s+(.*)$/', $line) === 1) {
                $items = [];
                while ($i < $lineCount && preg_match('/^\s*[-*+]\s+(.*)$/', $lines[$i], $liMatch) === 1) {
                    $inline = self::parseInline($liMatch[1], $i + 1, $losses);
                    $para = ['type' => 'paragraph'];
                    if ($inline !== []) {
                        $para['content'] = $inline;
                    }
                    $items[] = [
                        'type' => 'listItem',
                        'content' => [$para],
                    ];
                    $i++;
                }
                $blocks[] = [
                    'type' => 'bulletList',
                    'content' => $items,
                ];

                continue;
            }

            // Ordered list.
            if (preg_match('/^\s*(\d+)[.)]\s+(.*)$/', $line, $olStart) === 1) {
                $startNum = (int) $olStart[1];
                $items = [];
                while ($i < $lineCount && preg_match('/^\s*\d+[.)]\s+(.*)$/', $lines[$i], $liMatch) === 1) {
                    $inline = self::parseInline($liMatch[1], $i + 1, $losses);
                    $para = ['type' => 'paragraph'];
                    if ($inline !== []) {
                        $para['content'] = $inline;
                    }
                    $items[] = [
                        'type' => 'listItem',
                        'content' => [$para],
                    ];
                    $i++;
                }
                $blocks[] = [
                    'type' => 'orderedList',
                    'attrs' => ['start' => $startNum, 'type' => null],
                    'content' => $items,
                ];

                continue;
            }

            // Reference link definitions (skip silently as non-content or keep).
            if (preg_match('/^\s*\[[^\]]+\]:\s+\S+/', $line) === 1) {
                $i++;

                continue;
            }

            // Paragraph (collect consecutive plain lines).
            $paraStartLine = $i + 1;
            $paraLines = [];
            while ($i < $lineCount) {
                $cur = $lines[$i];
                if (
                    trim($cur) === ''
                    || preg_match('/^\s*(`{3,}|~{3,})/', $cur) === 1
                    || preg_match('/^\s{0,3}#{1,6}\s+/', $cur) === 1
                    || preg_match('/^\s{0,3}>\s?/', $cur) === 1
                    || preg_match('/^\s*[-*+]\s+/', $cur) === 1
                    || preg_match('/^\s*\d+[.)]\s+/', $cur) === 1
                    || str_starts_with(trim($cur), '$$')
                ) {
                    break;
                }
                $paraLines[] = $cur;
                $i++;
            }

            $paraText = implode(' ', $paraLines);
            $inline = self::parseInline($paraText, $paraStartLine, $losses);
            if ($inline !== []) {
                $blocks[] = [
                    'type' => 'paragraph',
                    'content' => $inline,
                ];
            }
        }

        if ($blocks === []) {
            $blocks[] = ['type' => 'paragraph'];
        }

        $rawDoc = [
            'type' => 'doc',
            'content' => $blocks,
        ];

        // Validate against Vaulter's canonical TipTap Markdown schema before returning.
        $codec = new TipTapCodec(TipTapSchema::markdown());
        $validated = $codec->decode($rawDoc, 1);

        return [
            'document' => $validated->toArray(),
            'losses' => $losses,
        ];
    }

    /**
     * Parse inline Markdown marks (`code`, `**bold**`, `*italic*`, `~~strike~~`, `[text](url)`, `[[wiki]]`, `![img](url)`).
     *
     * @param  list<array{kind: string, line: int, reason: string}> $losses
     * @return list<array<string, mixed>>
     */
    private static function parseInline(string $text, int $lineNumber, array &$losses): array
    {
        if ($text === '') {
            return [];
        }

        $nodes = [];
        $pattern = '/(!\[[^\]]*\]\([^)]+\))|(\[\[[^\n\]]+\]\])|(`[^`]+`)|(\*\*[^*]+\*\*)|(~~[^~]+~~)|(\*[^*]+\*)|(\[[^\]]+\]\([^)]+\))/';
        $offset = 0;
        $len = strlen($text);

        while ($offset < $len && preg_match($pattern, $text, $match, PREG_OFFSET_CAPTURE, $offset) === 1) {
            $token = $match[0][0];
            $matchPos = $match[0][1];

            if ($matchPos > $offset) {
                $plain = substr($text, $offset, $matchPos - $offset);
                if ($plain !== '') {
                    $nodes[] = ['type' => 'text', 'text' => $plain];
                }
            }

            if (str_starts_with($token, '![')) {
                $losses[] = [
                    'kind' => 'image',
                    'line' => $lineNumber,
                    'reason' => 'Images are not part of the fixed TipTap Markdown schema.',
                ];
            } elseif (str_starts_with($token, '[[')) {
                $inner = substr($token, 2, -2);
                $pipePos = strpos($inner, '|');
                $label = $pipePos !== false ? trim(substr($inner, $pipePos + 1)) : trim($inner);
                $losses[] = [
                    'kind' => 'wiki-link',
                    'line' => $lineNumber,
                    'reason' => 'Wiki link downgraded to plain text in managed TipTap document.',
                ];
                if ($label !== '') {
                    $nodes[] = ['type' => 'text', 'text' => $label];
                }
            } elseif (str_starts_with($token, '`')) {
                $codeText = substr($token, 1, -1);
                if ($codeText !== '') {
                    $nodes[] = ['type' => 'text', 'text' => $codeText, 'marks' => [['type' => 'code']]];
                }
            } elseif (str_starts_with($token, '**')) {
                $boldText = substr($token, 2, -2);
                if ($boldText !== '') {
                    $nodes[] = ['type' => 'text', 'text' => $boldText, 'marks' => [['type' => 'bold']]];
                }
            } elseif (str_starts_with($token, '~~')) {
                $strikeText = substr($token, 2, -2);
                if ($strikeText !== '') {
                    $nodes[] = ['type' => 'text', 'text' => $strikeText, 'marks' => [['type' => 'strike']]];
                }
            } elseif (str_starts_with($token, '*')) {
                $italicText = substr($token, 1, -1);
                if ($italicText !== '') {
                    $nodes[] = ['type' => 'text', 'text' => $italicText, 'marks' => [['type' => 'italic']]];
                }
            } elseif (preg_match('/^\[([^\]]+)\]\(([^)]+)\)$/', $token, $linkMatch) === 1) {
                $label = $linkMatch[1];
                $rawHref = trim($linkMatch[2]);
                $sanitized = LinkSchemeValidator::sanitize($rawHref);
                if ($sanitized !== null) {
                    $nodes[] = [
                        'type' => 'text',
                        'text' => $label,
                        'marks' => [[
                            'type' => 'link',
                            'attrs' => [
                                'href' => $sanitized,
                                'target' => null,
                                'rel' => null,
                                'class' => null,
                                'title' => null,
                            ],
                        ]],
                    ];
                } else {
                    $nodes[] = ['type' => 'text', 'text' => $label];
                }
            }

            $offset = $matchPos + strlen($token);
        }

        if ($offset < $len) {
            $tail = substr($text, $offset);
            $nodes[] = ['type' => 'text', 'text' => $tail];
        }

        return $nodes;
    }
}
