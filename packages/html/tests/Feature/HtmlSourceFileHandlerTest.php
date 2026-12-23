<?php

declare(strict_types=1);

use Vaulter\Html\HtmlModule;
use Vaulter\Html\HtmlServiceProvider;
use Vaulter\Html\HtmlSourceFileHandler;

it('registers independent vaulter/html-source key without touching vaulter/html', function (): void {
    $provider = new HtmlServiceProvider();
    $handlers = $provider->registerHandlers(['vaulter/html' => new stdClass()]);

    expect(array_keys($handlers))->toContain('vaulter/html')
        ->toContain('vaulter/html-source');
    expect(HtmlModule::manifest()['inlineMimeExpansion'])->toBeFalse();
});

it('requires authorization before exposing source metadata or digest', function (): void {
    $handler = new HtmlSourceFileHandler();
    $result = $handler->describe('<p>secret</p>', 'text/html', false);

    expect($result['allowed'])->toBeFalse();
    expect($result['digest'])->toBeNull();
    expect($result['mode'])->toBe('denied');
});

it('supports text/html and preserves digest for UTF-8 source', function (): void {
    $handler = new HtmlSourceFileHandler();
    $bytes = "\xEF\xBB\xBF<p>ok</p>\r\n";
    $result = $handler->describe($bytes, 'text/html', true);

    expect($handler->supports('text/html'))->toBeTrue();
    expect($handler->supports('application/pdf'))->toBeFalse();
    expect($result['allowed'])->toBeTrue();
    expect($result['encoding'])->toBe('utf-8');
    expect($result['digest'])->toBe(hash('sha256', $bytes));
    expect($result['mode'])->toBe('isolated-preview');
});

it('falls back to convert-copy for invalid UTF-8 bytes', function (): void {
    $handler = new HtmlSourceFileHandler();
    $result = $handler->describe("\xFF\xFE<p>bad</p>", 'text/html', true);

    expect($result['encoding'])->toBe('unknown');
    expect($result['mode'])->toBe('convert-copy');
});

it('falls back to text-only when exceeding interactive byte budget', function (): void {
    $handler = new HtmlSourceFileHandler();
    $result = $handler->describe('<p>1234567890</p>', 'text/html', true, 8);

    expect($result['exceedsBudget'])->toBeTrue();
    expect($result['mode'])->toBe('text-only');
});
