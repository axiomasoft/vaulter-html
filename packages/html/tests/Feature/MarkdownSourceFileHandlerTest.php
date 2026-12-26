<?php

declare(strict_types=1);

use Vaulter\Drive\ValueObjects\Handlers\FileDescriptor;
use Vaulter\Html\HtmlModule;
use Vaulter\Html\MarkdownSourceFileHandler;

it('registers vaulter/markdown-source separately from vaulter/markdown', function (): void {
    $descriptor = HtmlModule::descriptor();

    expect($descriptor['markdown']['id'])->toBe('vaulter/markdown-source');
    expect($descriptor['markdown']['separateFrom'])->toBe('vaulter/markdown');
    expect($descriptor['markdown']['mimeTypes'])->toBe(['text/markdown']);
    expect($descriptor['markdown']['inlineMimeExpansion'])->toBeFalse();

    $handler = app(MarkdownSourceFileHandler::class);
    $file = FileDescriptor::make('n-2', 'note.md', detectedMime: 'text/markdown');
    expect($handler->mimeTypes())->toBe(['text/markdown']);
    expect($handler->extensions())->toBe(['md', 'markdown']);
    expect($handler->capabilities($file)->editable)->toBeTrue();
    expect($handler->viewer($file)->key)->toBe('vaulter/markdown-source');
});

it('requires authorization before exposing markdown metadata or digest', function (): void {
    $handler = new MarkdownSourceFileHandler;
    $result = $handler->describe("# Secret\n", 'text/markdown', false);

    expect($result['allowed'])->toBeFalse();
    expect($result['digest'])->toBeNull();
    expect($result['mode'])->toBe('denied');
});

it('supports text/markdown and preserves BOM digest for UTF-8 source', function (): void {
    $handler = new MarkdownSourceFileHandler;
    $bytes = "\xEF\xBB\xBF---\ntitle: Test\n---\r\n\r\n# Hello\n";
    $result = $handler->describe($bytes, 'text/markdown', true, 'note.md');

    expect($handler->supports('text/markdown'))->toBeTrue();
    expect($handler->supports('text/plain'))->toBeFalse();
    expect($result['allowed'])->toBeTrue();
    expect($result['encoding'])->toBe('utf-8');
    expect($result['hasBom'])->toBeTrue();
    expect($result['digest'])->toBe(hash('sha256', $bytes));
    expect($result['mode'])->toBe('markdown-source');
});

it('offers explicit open-as-markdown only for valid UTF-8 .md/.markdown with text/plain', function (): void {
    $handler = new MarkdownSourceFileHandler;
    $bytes = "# Heading\n";

    $defaultTab = $handler->describe($bytes, 'text/plain', true, 'readme.md', false);
    $markdownTab = $handler->describe($bytes, 'text/plain', true, 'readme.md', true);
    $neighborPlain = $handler->describe("plain text\n", 'text/plain', true, 'notes.txt', false);

    expect($defaultTab['offerMarkdownMode'])->toBeTrue();
    expect($defaultTab['mode'])->toBe('plain-text');
    expect($markdownTab['mode'])->toBe('markdown-source');
    expect($neighborPlain['offerMarkdownMode'])->toBeFalse();
    expect($neighborPlain['mode'])->toBe('plain-text');
});

it('falls back to convert-copy for invalid UTF-8 bytes', function (): void {
    $handler = new MarkdownSourceFileHandler;
    $result = $handler->describe("\xFF\xFE# bad\n", 'text/plain', true, 'broken.md', true);

    expect($result['encoding'])->toBe('unknown');
    expect($result['offerMarkdownMode'])->toBeFalse();
    expect($result['mode'])->toBe('convert-copy');
});

it('falls back to text-only when exceeding interactive byte budget', function (): void {
    $handler = new MarkdownSourceFileHandler;
    $result = $handler->describe("# 1234567890\n", 'text/markdown', true, 'big.md', false, 8);

    expect($result['exceedsBudget'])->toBeTrue();
    expect($result['mode'])->toBe('text-only');
});
