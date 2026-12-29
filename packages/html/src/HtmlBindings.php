<?php

declare(strict_types=1);

namespace Vaulter\Html;

use Closure;
use Illuminate\Contracts\Foundation\Application;
use Vaulter\Html\Content\HtmlSourceCodec;
use Vaulter\Html\Conversion\MarkdownToManagedConverter;
use Vaulter\Html\Index\MarkdownLinks;
use Vaulter\Html\Operations\ApplySourceMerge;
use Vaulter\Html\Operations\HtmlSourceOperations;
use Vaulter\Html\Operations\PinManifest;
use Vaulter\Html\Read\HtmlSectionSourceProvider;
use Vaulter\Html\Schema\HtmlSchema;
use Vaulter\Html\Types\HtmlDocumentType;
use Vaulter\Html\Types\MarkdownSourceDocumentType;
use Vaulter\Modules\ModuleBindings;

final class HtmlBindings implements ModuleBindings
{
    public function register(Application $app): void
    {
        self::bindScopedDefault($app, HtmlSchema::class, HtmlSchema::class);
        self::bindScopedDefault($app, HtmlSourceCodec::class, HtmlSourceCodec::class);
        self::bindScopedDefault($app, HtmlDocumentType::class, HtmlDocumentType::class);
        self::bindScopedDefault($app, MarkdownSourceDocumentType::class, MarkdownSourceDocumentType::class);
        self::bindScopedDefault($app, HtmlSourceFileHandler::class, HtmlSourceFileHandler::class);
        self::bindScopedDefault($app, MarkdownSourceFileHandler::class, MarkdownSourceFileHandler::class);
        self::bindScopedDefault($app, PinManifest::class, PinManifest::class);
        self::bindScopedDefault($app, ApplySourceMerge::class, ApplySourceMerge::class);
        self::bindScopedDefault($app, MarkdownLinks::class, MarkdownLinks::class);
        self::bindScopedDefault($app, HtmlSectionSourceProvider::class, HtmlSectionSourceProvider::class);
        self::bindScopedDefault($app, MarkdownToManagedConverter::class, MarkdownToManagedConverter::class);
        self::bindScopedDefault($app, HtmlSourceOperations::class, HtmlSourceOperations::class);

        $app->tag([HtmlSourceFileHandler::class, MarkdownSourceFileHandler::class], 'vaulter-drive.handlers');
        $app->tag([HtmlSourceFileHandler::class, MarkdownSourceFileHandler::class], 'vaulter.file_handlers');
    }

    /**
     * @param class-string                              $contract
     * @param class-string|Closure(Application): object $concrete
     */
    private static function bindScopedDefault(Application $app, string $contract, string|Closure $concrete): void
    {
        if (!$app->bound($contract)) {
            $app->scoped($contract, $concrete);
        }
    }

    public function boot(Application $app): void {}
}
