<?php

declare(strict_types=1);

namespace Vaulter\Html\Content;

use JsonException;
use Packman\Attributes\Api;
use Vaulter\Documents\Contracts\DocumentContent;
use Vaulter\Html\Support\CanonicalJson;
use Vaulter\Html\Support\SourceEnvelope;

#[Api(since: '1.0')]
final readonly class HtmlSourceContent implements DocumentContent
{
    public const string PROFILE_HTML = 'html-source@1';

    public const string PROFILE_MARKDOWN = 'markdown-source@1';

    /**
     * @param 'html-source@1'|'markdown-source@1' $profile
     * @param 'lf'|'crlf'|'cr'|'mixed'|'none'     $lineEnding
     */
    public function __construct(
        public string $source,
        public string $profile,
        public bool $bom,
        public string $lineEnding,
        public bool $trailingNewline,
        public string $contentSha256,
    ) {}

    /**
     * @param 'html-source@1'|'markdown-source@1' $profile
     */
    public static function fromSource(string $source, string $profile = self::PROFILE_HTML): self
    {
        $envelope = SourceEnvelope::inspect($source);

        return new self(
            source: $source,
            profile: $profile,
            bom: $envelope['bom'],
            lineEnding: $envelope['line_ending'],
            trailingNewline: $envelope['trailing_newline'],
            contentSha256: $envelope['content_sha256'],
        );
    }

    /**
     * @param 'html-source@1'|'markdown-source@1' $profile
     */
    public static function blank(string $profile = self::PROFILE_HTML): self
    {
        return self::fromSource('', $profile);
    }

    /** @return array<string, mixed> */
    public function toArray(): array
    {
        return [
            'profile' => $this->profile,
            'source' => $this->source,
            'encoding' => 'utf-8',
            'bom' => $this->bom,
            'line_ending' => $this->lineEnding,
            'trailing_newline' => $this->trailingNewline,
            'content_sha256' => $this->contentSha256,
        ];
    }

    public function contentHash(): string
    {
        try {
            return CanonicalJson::sha256($this->toArray());
        } catch (JsonException) {
            return hash('sha256', $this->source);
        }
    }

    public function sizeInBytes(): int
    {
        try {
            return strlen(CanonicalJson::encode($this->toArray()));
        } catch (JsonException) {
            return strlen($this->source);
        }
    }
}
