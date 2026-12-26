<?php

declare(strict_types=1);

namespace Vaulter\Html\Types;

use Packman\Attributes\Api;
use Vaulter\Documents\Contracts\DocumentCodec;
use Vaulter\Documents\Contracts\DocumentContent;
use Vaulter\Documents\Contracts\DocumentType;
use Vaulter\Documents\Data\Types\DocumentFeatures;
use Vaulter\Documents\Data\Types\DocumentViewer;
use Vaulter\Html\Content\HtmlSourceCodec;
use Vaulter\Html\Content\HtmlSourceContent;

#[Api(since: '1.0')]
final readonly class HtmlDocumentType implements DocumentType
{
    public const string KEY = 'vaulter/html';

    public function __construct(private HtmlSourceCodec $codec) {}

    public function key(): string
    {
        return self::KEY;
    }

    public function label(): string
    {
        return 'HTML Source';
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
        return HtmlSourceContent::blank(HtmlSourceContent::PROFILE_HTML);
    }

    public function viewer(): DocumentViewer
    {
        return new DocumentViewer(
            key: 'vaulter/html-source',
            props: [
                'mode' => 'isolated-preview',
                'sandbox' => '',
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
