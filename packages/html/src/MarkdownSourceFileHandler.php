<?php

declare(strict_types=1);

namespace Vaulter\Html;

use Packman\Attributes\Api;
use Vaulter\Drive\Contracts\Handlers\FileHandler;
use Vaulter\Drive\ValueObjects\Handlers\ContentCapabilities;
use Vaulter\Drive\ValueObjects\Handlers\FileDescriptor;
use Vaulter\Drive\ValueObjects\Handlers\ViewerDescriptor;

#[Api(since: '1.0')]
final class MarkdownSourceFileHandler implements FileHandler
{
    public const string KEY = HtmlModule::MARKDOWN_MODULE_KEY;

    public const int PRIORITY = 90;

    /** @var list<string> */
    public const array MIME_TYPES = HtmlModule::MARKDOWN_MIME_TYPES;

    public const int DEFAULT_MAX_BYTES = 4_194_304; // 4 MiB

    public function key(): string
    {
        return self::KEY;
    }

    /** @return list<string> */
    public function mimeTypes(): array
    {
        return self::MIME_TYPES;
    }

    /** @return list<string> */
    public function extensions(): array
    {
        return ['md', 'markdown'];
    }

    public function priority(): int
    {
        return self::PRIORITY;
    }

    public function capabilities(FileDescriptor $file): ContentCapabilities
    {
        return new ContentCapabilities(
            editable: true,
            previewable: true,
            downloadable: true,
            thumbnailable: false,
            collaborative: false,
        );
    }

    public function viewer(FileDescriptor $file): ViewerDescriptor
    {
        return new ViewerDescriptor(
            key: self::KEY,
            props: [
                'mode' => 'markdown-source',
                'inline_safe' => false,
                'offer_markdown_mode' => $file->canonicalMime() === 'text/plain' && $this->isMarkdownExtension($file->filename),
            ],
        );
    }

    public function supports(string $mimeType): bool
    {
        return in_array(strtolower(trim($mimeType)), self::MIME_TYPES, true);
    }

    public function isMarkdownExtension(?string $filename): bool
    {
        if ($filename === null || $filename === '') {
            return false;
        }

        $lower = strtolower($filename);

        return str_ends_with($lower, '.md') || str_ends_with($lower, '.markdown');
    }

    public function canOfferMarkdownMode(string $mimeType, ?string $filename, string $bytes): bool
    {
        if (strtolower(trim($mimeType)) !== 'text/plain') {
            return false;
        }

        if (!$this->isMarkdownExtension($filename)) {
            return false;
        }

        $content = str_starts_with($bytes, "\xEF\xBB\xBF") ? substr($bytes, 3) : $bytes;

        return mb_check_encoding($content, 'UTF-8');
    }

    /**
     * @return array{
     *     allowed: bool,
     *     key: string,
     *     mimeType: string,
     *     encoding: string,
     *     hasBom: bool,
     *     byteLength: int,
     *     digest: string|null,
     *     exceedsBudget: bool,
     *     mode: string,
     *     offerMarkdownMode: bool,
     *     reason: string|null
     * }
     */
    public function describe(
        string $bytes,
        string $mimeType,
        bool $authorized,
        ?string $filename = null,
        bool $openAsMarkdown = false,
        int $maxBytes = self::DEFAULT_MAX_BYTES,
    ): array {
        if (!$authorized) {
            return [
                'allowed' => false,
                'key' => self::KEY,
                'mimeType' => $mimeType,
                'encoding' => 'unknown',
                'hasBom' => false,
                'byteLength' => 0,
                'digest' => null,
                'exceedsBudget' => false,
                'mode' => 'denied',
                'offerMarkdownMode' => false,
                'reason' => 'Byte read authorization is required.',
            ];
        }

        $normalizedMime = strtolower(trim($mimeType));
        $byteLength = strlen($bytes);
        $hasBom = str_starts_with($bytes, "\xEF\xBB\xBF");
        $content = $hasBom ? substr($bytes, 3) : $bytes;
        $isUtf8 = mb_check_encoding($content, 'UTF-8');
        $encoding = $isUtf8 ? 'utf-8' : 'unknown';
        $exceedsBudget = $byteLength > $maxBytes;
        $offerMarkdownMode = $isUtf8 && $this->canOfferMarkdownMode($normalizedMime, $filename, $bytes);

        $mode = 'markdown-source';
        $reason = null;

        if (!$isUtf8) {
            $mode = 'convert-copy';
            $reason = 'Unknown encoding; offer UTF-8 conversion into a separate copy.';
        } elseif ($normalizedMime === 'text/plain' && !$openAsMarkdown) {
            $mode = 'plain-text';
            $reason = $offerMarkdownMode
                ? 'Valid UTF-8 Markdown extension detected; offer explicit open-as-Markdown for this tab.'
                : null;
        } elseif ($exceedsBudget) {
            $mode = 'text-only';
            $reason = 'Source exceeds interactive byte budget.';
        }

        return [
            'allowed' => true,
            'key' => self::KEY,
            'mimeType' => $mimeType,
            'encoding' => $encoding,
            'hasBom' => $hasBom,
            'byteLength' => $byteLength,
            'digest' => hash('sha256', $bytes),
            'exceedsBudget' => $exceedsBudget,
            'mode' => $mode,
            'offerMarkdownMode' => $offerMarkdownMode,
            'reason' => $reason,
        ];
    }
}
