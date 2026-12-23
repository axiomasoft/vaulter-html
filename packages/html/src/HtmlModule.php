<?php

declare(strict_types=1);

namespace Vaulter\Html;

final class HtmlModule
{
    public const MODULE_KEY = 'vaulter/html-source';

    /** @var list<string> */
    public const MIME_TYPES = ['text/html'];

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
            ],
        ];
    }
}
