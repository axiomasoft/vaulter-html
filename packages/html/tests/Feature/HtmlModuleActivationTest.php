<?php

declare(strict_types=1);

use Vaulter\Contracts\Routing\RouteLabelSource;
use Vaulter\Documents\Export\DocumentExporterRegistry;
use Vaulter\Documents\Types\DocumentTypeRegistry;
use Vaulter\Drive\Contracts\Handlers\FileHandlerRegistry;
use Vaulter\Drive\Enums\Handlers\Capability;
use Vaulter\Drive\ValueObjects\Handlers\FileDescriptor;
use Vaulter\Html\HtmlModule;
use Vaulter\Html\HtmlSourceFileHandler;
use Vaulter\Html\Http\HtmlRouteLabelSource;
use Vaulter\Html\MarkdownSourceFileHandler;
use Vaulter\Html\Types\HtmlDocumentType;
use Vaulter\Html\Types\MarkdownSourceDocumentType;
use Vaulter\Kernel;

it('registers HtmlModule slots for DocumentTypes, FileHandlers, and RouteLabelSource without colliding with vaulter/html exporter', function (): void {
    $types = app(DocumentTypeRegistry::class);
    expect($types->find(HtmlDocumentType::KEY))->toBeInstanceOf(HtmlDocumentType::class);
    expect($types->find(MarkdownSourceDocumentType::KEY))->toBeInstanceOf(MarkdownSourceDocumentType::class);
    expect($types->find('vaulter/markdown'))->not->toBeNull();

    // Exporter vaulter/html remains intact alongside HtmlDocumentType and HtmlSourceFileHandler.
    $exporters = app(DocumentExporterRegistry::class);
    expect($exporters->all())->toHaveKey('vaulter/html');

    $handlers = app(FileHandlerRegistry::class);
    $htmlFile = FileDescriptor::make('node-1', 'index.html', detectedMime: 'text/html');
    $mdFile = FileDescriptor::make('node-2', 'notes.md', detectedMime: 'text/markdown');

    $resolvedHtml = $handlers->resolve($htmlFile, Capability::Preview);
    expect($resolvedHtml)->toBeInstanceOf(HtmlSourceFileHandler::class);
    expect($resolvedHtml->key())->toBe('vaulter/html-source');
    expect($resolvedHtml->viewer($htmlFile)->props['sandbox'])->toBe('');
    expect($resolvedHtml->viewer($htmlFile)->props['inline_safe'])->toBeFalse();

    $resolvedMd = $handlers->resolve($mdFile, Capability::Edit);
    expect($resolvedMd)->toBeInstanceOf(MarkdownSourceFileHandler::class);
    expect($resolvedMd->key())->toBe('vaulter/markdown-source');

    $tagged = iterator_to_array(app()->tagged('vaulter-drive.handlers'));
    $taggedClasses = array_map(static fn (object $handler): string => $handler::class, $tagged);
    expect($taggedClasses)->toContain(HtmlSourceFileHandler::class)
        ->toContain(MarkdownSourceFileHandler::class);

    $routeSources = app(Kernel::class)->extensions()->resolve(RouteLabelSource::class);
    $routeSourceClasses = array_map(static fn (object $source): string => $source::class, $routeSources);
    expect($routeSourceClasses)->toContain(HtmlRouteLabelSource::class);

    expect(HtmlModule::descriptor()['inlineMimeExpansion'])->toBeFalse();
});
