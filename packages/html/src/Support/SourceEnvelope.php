<?php

declare(strict_types=1);

namespace Vaulter\Html\Support;

use Packman\Attributes\Internal;

/**
 * UTF-8 source envelope metadata inspection and atomic byte-range patch application.
 *
 * Enforces UTF-8 codepoint boundaries, indivisible CRLF pairs, indivisible HTML entities,
 * expected-slice verification, non-overlapping spans, and output byte budgets.
 */
#[Internal]
final class SourceEnvelope
{
    public const string UTF8_BOM = "\xEF\xBB\xBF";

    /**
     * Inspect source bytes for UTF-8 validity, BOM, line ending style, trailing newline, and SHA-256.
     *
     * @return array{
     *     encoding: 'utf-8'|'unknown',
     *     bom: bool,
     *     line_ending: 'lf'|'crlf'|'cr'|'mixed'|'none',
     *     trailing_newline: bool,
     *     byte_length: int,
     *     content_sha256: string
     * }
     */
    public static function inspect(string $bytes): array
    {
        $bom = str_starts_with($bytes, self::UTF8_BOM);
        $content = $bom ? substr($bytes, 3) : $bytes;
        $isUtf8 = mb_check_encoding($content, 'UTF-8');

        $seenLf = false;
        $seenCrlf = false;
        $seenCr = false;
        $len = strlen($content);
        $i = 0;
        while ($i < $len) {
            $ch = $content[$i];
            if ($ch === "\r") {
                if ($i + 1 < $len && $content[$i + 1] === "\n") {
                    $seenCrlf = true;
                    $i += 2;

                    continue;
                }
                $seenCr = true;
            } elseif ($ch === "\n") {
                $seenLf = true;
            }
            $i++;
        }

        $styles = (int) $seenLf + (int) $seenCrlf + (int) $seenCr;
        $lineEnding = match (true) {
            $styles > 1 => 'mixed',
            $seenCrlf => 'crlf',
            $seenLf => 'lf',
            $seenCr => 'cr',
            default => 'none',
        };

        $trailingNewline = $len > 0 && ($content[$len - 1] === "\n" || $content[$len - 1] === "\r");

        return [
            'encoding' => $isUtf8 ? 'utf-8' : 'unknown',
            'bom' => $bom,
            'line_ending' => $lineEnding,
            'trailing_newline' => $trailingNewline,
            'byte_length' => strlen($bytes),
            'content_sha256' => hash('sha256', $bytes),
        ];
    }

    /**
     * Atomically validate and apply byte-offset patches relative to BOM-stripped UTF-8 content.
     *
     * @param list<array{from: int, to: int, expected: string, text: string}> $patches
     * @return array{
     *     ok: true,
     *     source: string,
     *     inverse_patches: list<array{from: int, to: int, expected: string, text: string}>
     * }|array{
     *     ok: false,
     *     code: string,
     *     detail: string,
     *     command_index: ?int
     * }
     */
    public static function applyPatches(string $sourceBytes, array $patches, int $maxOutputBytes): array
    {
        $hasBom = str_starts_with($sourceBytes, self::UTF8_BOM);
        $content = $hasBom ? substr($sourceBytes, 3) : $sourceBytes;
        $contentLen = strlen($content);

        if (!mb_check_encoding($content, 'UTF-8')) {
            return [
                'ok' => false,
                'code' => 'unsupported_encoding',
                'detail' => 'Source bytes are not valid UTF-8.',
                'command_index' => null,
            ];
        }

        $indivisible = self::collectIndivisibleSpans($content);

        /** @var list<array{index: int, from: int, to: int, expected: string, text: string}> $indexed */
        $indexed = [];
        $deltaBytes = 0;

        foreach ($patches as $index => $patch) {
            $from = $patch['from'];
            $to = $patch['to'];
            $expected = $patch['expected'];
            $text = $patch['text'];

            if ($from < 0 || $to < 0 || $from > $contentLen || $to > $contentLen) {
                return [
                    'ok' => false,
                    'code' => 'out_of_bounds',
                    'detail' => sprintf('Patch %d range [%d, %d) is out of bounds.', $index, $from, $to),
                    'command_index' => $index,
                ];
            }
            if ($from > $to) {
                return [
                    'ok' => false,
                    'code' => 'invalid_range',
                    'detail' => sprintf('Patch %d has from > to ([%d, %d)).', $index, $from, $to),
                    'command_index' => $index,
                ];
            }
            if (!self::isValidBoundary($content, $contentLen, $from, $indivisible)
                || !self::isValidBoundary($content, $contentLen, $to, $indivisible)) {
                return [
                    'ok' => false,
                    'code' => 'invalid_boundary',
                    'detail' => sprintf('Patch %d splits a UTF-8 character, CRLF sequence, or HTML entity.', $index),
                    'command_index' => $index,
                ];
            }
            if (!mb_check_encoding($text, 'UTF-8')) {
                return [
                    'ok' => false,
                    'code' => 'invalid_utf8',
                    'detail' => sprintf('Patch %d replacement text is not valid UTF-8.', $index),
                    'command_index' => $index,
                ];
            }

            $actual = substr($content, $from, $to - $from);
            if ($actual !== $expected) {
                return [
                    'ok' => false,
                    'code' => 'expected_mismatch',
                    'detail' => sprintf('Expected slice mismatch at patch %d.', $index),
                    'command_index' => $index,
                ];
            }

            $deltaBytes += strlen($text) - ($to - $from);
            $indexed[] = [
                'index' => $index,
                'from' => $from,
                'to' => $to,
                'expected' => $expected,
                'text' => $text,
            ];
        }

        $projectedTotal = ($hasBom ? 3 : 0) + $contentLen + $deltaBytes;
        if ($projectedTotal > $maxOutputBytes) {
            return [
                'ok' => false,
                'code' => 'exceeds_byte_budget',
                'detail' => sprintf('Patched source (%d bytes) exceeds budget (%d bytes).', $projectedTotal, $maxOutputBytes),
                'command_index' => null,
            ];
        }

        usort($indexed, static fn (array $a, array $b): int => $a['from'] !== $b['from'] ? $a['from'] <=> $b['from'] : $a['to'] <=> $b['to']);

        $count = count($indexed);
        for ($i = 1; $i < $count; $i++) {
            $prev = $indexed[$i - 1];
            $curr = $indexed[$i];

            if ($prev['to'] > $curr['from']) {
                return [
                    'ok' => false,
                    'code' => 'overlapping_patches',
                    'detail' => sprintf('Patch %d overlaps patch %d.', $curr['index'], $prev['index']),
                    'command_index' => $curr['index'],
                ];
            }

            if ($prev['from'] === $curr['from'] && $prev['to'] === $prev['from'] && $curr['to'] === $curr['from']) {
                return [
                    'ok' => false,
                    'code' => 'ambiguous_insert',
                    'detail' => sprintf('Ambiguous multiple insertions at byte offset %d.', $curr['from']),
                    'command_index' => $curr['index'],
                ];
            }
        }

        $chunks = [];
        $inverse = [];
        $cursor = 0;
        $runningDelta = 0;

        foreach ($indexed as $patch) {
            if ($patch['from'] > $cursor) {
                $chunks[] = substr($content, $cursor, $patch['from'] - $cursor);
            }
            $chunks[] = $patch['text'];
            $invFrom = $patch['from'] + $runningDelta;
            $invTo = $invFrom + strlen($patch['text']);
            $inverse[] = [
                'from' => $invFrom,
                'to' => $invTo,
                'expected' => $patch['text'],
                'text' => $patch['expected'],
            ];
            $runningDelta += strlen($patch['text']) - ($patch['to'] - $patch['from']);
            $cursor = $patch['to'];
        }

        if ($cursor < $contentLen) {
            $chunks[] = substr($content, $cursor);
        }

        $newContent = implode('', $chunks);
        $out = $hasBom ? self::UTF8_BOM.$newContent : $newContent;

        return [
            'ok' => true,
            'source' => $out,
            'inverse_patches' => $inverse,
        ];
    }

    /**
     * @return list<array{from: int, to: int}>
     */
    private static function collectIndivisibleSpans(string $content): array
    {
        $spans = [];
        $len = strlen($content);

        for ($i = 0; $i < $len - 1; $i++) {
            if ($content[$i] === "\r" && $content[$i + 1] === "\n") {
                $spans[] = ['from' => $i, 'to' => $i + 2];
                $i++;
            }
        }

        if (preg_match_all('/&(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/', $content, $matches, PREG_OFFSET_CAPTURE) > 0) {
            foreach ($matches[0] as $match) {
                $start = $match[1];
                $spans[] = ['from' => $start, 'to' => $start + strlen($match[0])];
            }
        }

        return $spans;
    }

    /**
     * @param list<array{from: int, to: int}> $indivisible
     */
    private static function isValidBoundary(string $content, int $len, int $offset, array $indivisible): bool
    {
        if ($offset > 0 && $offset < $len && (ord($content[$offset]) & 0xC0) === 0x80) {
            return false;
        }

        return array_all($indivisible, fn (array $span): bool => $offset <= $span['from'] || $offset >= $span['to']);
    }
}
