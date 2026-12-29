<?php

declare(strict_types=1);

namespace Vaulter\Html\Content;

use Illuminate\Contracts\Config\Repository;
use Packman\Attributes\Api;
use Vaulter\Documents\Contracts\DocumentCodec;
use Vaulter\Documents\Contracts\DocumentContent;
use Vaulter\Documents\Exceptions\InvalidDocumentContentException;
use Vaulter\Html\Support\SourceEnvelope;

#[Api(since: '1.0')]
final readonly class HtmlSourceCodec implements DocumentCodec
{
    public const int DEFAULT_MAX_BYTES = 4_194_304;

    public function __construct(
        private ?Repository $config = null,
        private string $defaultProfile = HtmlSourceContent::PROFILE_HTML,
    ) {}

    /** @param array<string, mixed> $raw */
    public function decode(array $raw, int $schemaVersion): DocumentContent
    {
        if ($schemaVersion < 1) {
            throw new InvalidDocumentContentException('HTML source schema version must be >= 1.');
        }

        $source = $raw['source'] ?? null;
        if (!is_string($source)) {
            throw new InvalidDocumentContentException('HTML source payload requires a string "source" field.');
        }

        $maxBytes = $this->maxSizeBytes();
        if (strlen($source) > $maxBytes) {
            throw new InvalidDocumentContentException(sprintf('Source payload exceeds max byte budget of %d bytes.', $maxBytes));
        }

        $envelope = SourceEnvelope::inspect($source);
        if ($envelope['encoding'] !== 'utf-8') {
            throw new InvalidDocumentContentException('Source payload must be valid UTF-8.');
        }

        $profile = $raw['profile'] ?? $this->defaultProfile;
        if ($profile !== HtmlSourceContent::PROFILE_HTML && $profile !== HtmlSourceContent::PROFILE_MARKDOWN) {
            throw new InvalidDocumentContentException('Unsupported source profile.');
        }

        return new HtmlSourceContent(
            source: $source,
            profile: $profile,
            bom: $envelope['bom'],
            lineEnding: $envelope['line_ending'],
            trailingNewline: $envelope['trailing_newline'],
            contentSha256: $envelope['content_sha256'],
        );
    }

    public function maxSizeBytes(): int
    {
        $configured = $this->config?->get('vaulter-html.max_source_bytes', self::DEFAULT_MAX_BYTES);

        return is_int($configured) && $configured > 0 ? $configured : self::DEFAULT_MAX_BYTES;
    }
}
