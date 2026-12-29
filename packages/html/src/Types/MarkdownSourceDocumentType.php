<?php

declare(strict_types=1);

namespace Vaulter\Html\Types;

use Illuminate\Contracts\Config\Repository;
use Packman\Attributes\Api;
use Vaulter\Documents\Contracts\DocumentCodec;
use Vaulter\Documents\Contracts\DocumentContent;
use Vaulter\Documents\Contracts\DocumentType;
use Vaulter\Documents\Data\Types\DocumentFeatures;
use Vaulter\Documents\Data\Types\DocumentViewer;
use Vaulter\Html\Content\HtmlSourceCodec;
use Vaulter\Html\Content\HtmlSourceContent;

#[Api(since: '1.0')]
final readonly class MarkdownSourceDocumentType implements DocumentType
{
    public const string KEY = 'vaulter/markdown-source';

    private HtmlSourceCodec $codec;

    public function __construct(?Repository $config = null)
    {
        $this->codec = new HtmlSourceCodec($config, HtmlSourceContent::PROFILE_MARKDOWN);
    }

    public function key(): string
    {
        return self::KEY;
    }

    public function label(): string
    {
        return 'Markdown Source';
    }

    public function schemaVersion(): int
    {
        return 1;
    }

    public function codec(): DocumentCodec
    {
        return $this->codec;
    }

    public function defaultContent(): DocumentContent
    {
        return HtmlSourceContent::blank(HtmlSourceContent::PROFILE_MARKDOWN);
    }

    public function viewer(): DocumentViewer
    {
        return new DocumentViewer(
            key: 'vaulter/markdown-source',
            props: [
                'mode' => 'markdown-source',
                'inline_safe' => false,
            ],
        );
    }

    public function features(): DocumentFeatures
    {
        return new DocumentFeatures(
            editable: true,
            previewable: true,
            thumbnailable: false,
            downloadable: true,
        );
    }
}
