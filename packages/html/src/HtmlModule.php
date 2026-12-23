<?php

declare(strict_types=1);

namespace Vaulter\Html;

final class HtmlModule
{
    public const MODULE_KEY = 'vaulter/html-source';

    public const MARKDOWN_MODULE_KEY = 'vaulter/markdown-source';

    /** @var list<string> */
    public const MIME_TYPES = ['text/html'];

    /** @var list<string> */
    public const MARKDOWN_MIME_TYPES = ['text/markdown'];

    /**
     * @return array<string, mixed>
     */
    public static function manifest(): array
    {
        return [
            'id' => self::MODULE_KEY,
            'mimeTypes' => self::MIME_TYPES,
            'separateFrom' => 'vaulter/html',
            'inlineMimeExpansion' => false,
            'handler' => HtmlSourceFileHandler::class,
            'operations' => [
                'pinManifest' => Operations\PinManifest::class,
                'applySourceMerge' => Operations\ApplySourceMerge::class,
            ],
            'markdown' => [
                'id' => self::MARKDOWN_MODULE_KEY,
                'mimeTypes' => self::MARKDOWN_MIME_TYPES,
                'separateFrom' => 'vaulter/markdown',
                'inlineMimeExpansion' => false,
                'handler' => MarkdownSourceFileHandler::class,
                'index' => [
                    'markdownLinks' => Index\MarkdownLinks::class,
                ],
            ],
        ];
    }
}
