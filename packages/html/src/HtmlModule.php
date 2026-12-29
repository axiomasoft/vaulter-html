<?php

declare(strict_types=1);

namespace Vaulter\Html;

use Packman\Attributes\Api;
use Packman\Extensions\Concerns\Composition\ContributesToSlots;
use Packman\Extensions\Contracts\Composition\WithSlots;
use Packman\Extensions\Contracts\Persistence\WithSchema;
use Packman\Plugins\Contracts\Registry\ExtensionPlugin;
use Packman\Plugins\Data\Plugin\PluginManifest;
use Packman\Plugins\Laravel\PluginRegistrar;
use Vaulter\Contracts\Routing\RouteLabelSource;
use Vaulter\Documents\Contracts\DocumentType;
use Vaulter\Drive\Contracts\Handlers\FileHandler;
use Vaulter\Html\Http\HtmlRouteLabelSource;
use Vaulter\Html\Index\MarkdownLinks;
use Vaulter\Html\Operations\ApplySourceMerge;
use Vaulter\Html\Operations\PinManifest;
use Vaulter\Html\Schema\HtmlSchema;
use Vaulter\Html\Schema\HtmlSchemaSets;
use Vaulter\Html\Types\HtmlDocumentType;
use Vaulter\Html\Types\MarkdownSourceDocumentType;
use Vaulter\Modules\Activation;
use Vaulter\Modules\ModuleId;
use Vaulter\Modules\PluginModuleSpec;
use Vaulter\Modules\WithModuleRuntime;

#[Api(since: '1.0')]
final class HtmlModule implements ExtensionPlugin, WithModuleRuntime, WithSchema, WithSlots
{
    use ContributesToSlots;

    public const string MODULE_KEY = 'vaulter/html-source';

    public const string MARKDOWN_MODULE_KEY = 'vaulter/markdown-source';

    /** @var list<string> */
    public const array MIME_TYPES = ['text/html'];

    /** @var list<string> */
    public const array MARKDOWN_MIME_TYPES = ['text/markdown'];

    public function manifest(): PluginManifest
    {
        return new PluginManifest(
            id: 'vaulter.'.$this->id()->value,
            version: '1.0.0',
            requires: array_map(
                static fn (string $id): string => 'vaulter.'.$id,
                array_keys($this->requires()),
            ),
        );
    }

    public function register(PluginRegistrar $registrar): void {}

    public function moduleRuntime(): PluginModuleSpec
    {
        return new PluginModuleSpec(
            plugin: self::class,
            protocolVersion: $this->version(),
            requires: $this->requires(),
            routes: [dirname(__DIR__).'/routes/html.php'],
            bindings: [HtmlBindings::class],
        );
    }

    public function id(): ModuleId
    {
        return new ModuleId('html');
    }

    public function version(): string
    {
        return '1.0';
    }

    public function activation(): Activation
    {
        return Activation::Auto;
    }

    /** @return array<string, string> */
    public function requires(): array
    {
        return ['core' => '^1.0', 'drive' => '^1.0', 'documents' => '^1.0', 'media' => '^1.0'];
    }

    public function migrationPath(): string
    {
        return dirname(__DIR__).'/database/migrations';
    }

    public function tablePrefix(): string
    {
        return 'v_';
    }

    /** @return list<string> */
    public function tableNouns(): array
    {
        return app(HtmlSchema::class)->entities();
    }

    /** @return list<class-string> */
    public function schemaSetProviders(): array
    {
        return [HtmlSchemaSets::class];
    }

    /** @return list<class-string> */
    public function schemaComponents(): array
    {
        return [HtmlSchema::class];
    }

    /** @return list<array{slot: class-string, id: string, implementation: class-string, key?: string}> */
    public function slotContributions(): array
    {
        return [
            [
                'slot' => DocumentType::class,
                'id' => 'html.type.html',
                'implementation' => HtmlDocumentType::class,
                'key' => HtmlDocumentType::KEY,
            ],
            [
                'slot' => DocumentType::class,
                'id' => 'html.type.markdown-source',
                'implementation' => MarkdownSourceDocumentType::class,
                'key' => MarkdownSourceDocumentType::KEY,
            ],
            [
                'slot' => FileHandler::class,
                'id' => 'html.file-handler.html-source',
                'implementation' => HtmlSourceFileHandler::class,
                'key' => HtmlSourceFileHandler::KEY,
            ],
            [
                'slot' => FileHandler::class,
                'id' => 'html.file-handler.markdown-source',
                'implementation' => MarkdownSourceFileHandler::class,
                'key' => MarkdownSourceFileHandler::KEY,
            ],
            [
                'slot' => RouteLabelSource::class,
                'id' => 'html.routes',
                'implementation' => HtmlRouteLabelSource::class,
            ],
        ];
    }

    /**
     * Static summary descriptor for HTML and Markdown source capabilities.
     *
     * @return array<string, mixed>
     */
    public static function descriptor(): array
    {
        return [
            'id' => self::MODULE_KEY,
            'mimeTypes' => self::MIME_TYPES,
            'separateFrom' => 'vaulter/html',
            'inlineMimeExpansion' => false,
            'handler' => HtmlSourceFileHandler::class,
            'operations' => [
                'pinManifest' => PinManifest::class,
                'applySourceMerge' => ApplySourceMerge::class,
            ],
            'markdown' => [
                'id' => self::MARKDOWN_MODULE_KEY,
                'mimeTypes' => self::MARKDOWN_MIME_TYPES,
                'separateFrom' => 'vaulter/markdown',
                'inlineMimeExpansion' => false,
                'handler' => MarkdownSourceFileHandler::class,
                'index' => [
                    'markdownLinks' => MarkdownLinks::class,
                ],
            ],
        ];
    }
}
