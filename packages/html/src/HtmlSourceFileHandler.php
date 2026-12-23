<?php

declare(strict_types=1);

namespace Vaulter\Html;

final class HtmlSourceFileHandler
{
    public const KEY = HtmlModule::MODULE_KEY;

    public const DEFAULT_MAX_BYTES = 4_194_304; // 4 MiB

    public function key(): string
    {
        return self::KEY;
    }

    public function supports(string $mimeType): bool
    {
        return strtolower(trim($mimeType)) === 'text/html';
    }

    /**
     * @return array{
     *     allowed: bool,
     *     key: string,
     *     mimeType: string,
     *     encoding: string,
     *     byteLength: int,
     *     digest: string|null,
     *     exceedsBudget: bool,
     *     mode: string,
     *     reason: string|null
     * }
     */
    public function describe(string $bytes, string $mimeType, bool $authorized, int $maxBytes = self::DEFAULT_MAX_BYTES): array
    {
        if (! $authorized) {
            return [
                'allowed' => false,
                'key' => self::KEY,
                'mimeType' => $mimeType,
                'encoding' => 'unknown',
                'byteLength' => 0,
                'digest' => null,
                'exceedsBudget' => false,
                'mode' => 'denied',
                'reason' => 'Byte read authorization is required.',
            ];
        }

        $byteLength = strlen($bytes);
        $hasBom = str_starts_with($bytes, "\xEF\xBB\xBF");
        $content = $hasBom ? substr($bytes, 3) : $bytes;
        $isUtf8 = mb_check_encoding($content, 'UTF-8');
        $encoding = $isUtf8 ? 'utf-8' : 'unknown';
        $exceedsBudget = $byteLength > $maxBytes;

        $mode = 'isolated-preview';
        $reason = null;

        if (! $isUtf8) {
            $mode = 'convert-copy';
            $reason = 'Unknown encoding; offer UTF-8 conversion into a separate copy.';
        } elseif ($exceedsBudget) {
            $mode = 'text-only';
            $reason = 'Source exceeds interactive byte budget.';
        }

        return [
            'allowed' => true,
            'key' => self::KEY,
            'mimeType' => $mimeType,
            'encoding' => $encoding,
            'byteLength' => $byteLength,
            'digest' => hash('sha256', $bytes),
            'exceedsBudget' => $exceedsBudget,
            'mode' => $mode,
            'reason' => $reason,
        ];
    }
}
