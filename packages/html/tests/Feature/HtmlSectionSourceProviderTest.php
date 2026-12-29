<?php

declare(strict_types=1);

use Carbon\CarbonImmutable;
use Vaulter\Configuration\DatabaseOptions;
use Vaulter\Database\VaulterDatabase;
use Vaulter\Html\Read\HtmlSectionSourceProvider;
use Vaulter\Html\Support\CanonicalJson;
use Vaulter\Html\Support\HostKeyIdentity;
use Vaulter\Html\Support\SourceEnvelope;

it('resolves visible HTML sections and search citations in vaulter-ai-html contract shape while blocking hidden nodes', function (): void {
    $database = app(VaulterDatabase::class);
    $tables = app(DatabaseOptions::class);
    $provider = app(HtmlSectionSourceProvider::class);

    $html = '<section><p>Цена договора: 100 ₽</p></section><div><p>Visible child</p><span hidden>Secret</span></div><script>alert(1)</script>';
    $envelope = SourceEnvelope::inspect($html);
    $now = CarbonImmutable::now('UTC')->toDateTimeString();

    $database->transaction(static function ($db) use ($tables, $html, $envelope, $now): void {
        $db->table($tables->table('html_document_heads'))->insert([
            'tenant_id' => HostKeyIdentity::column('tenant-1'),
            'workspace_id' => 'ws-1',
            'document_id' => 'doc-ai-1',
            'revision' => 3,
            'content_sha256' => $envelope['content_sha256'],
            'source_text' => $html,
            'envelope_json' => CanonicalJson::encode($envelope),
            'source_blob_id' => null,
            'manifest_revision' => 0,
            'created_at' => $now,
            'updated_at' => $now,
        ]);
    });

    // Authorized visible section returns exact HtmlSectionReader shape.
    $resolved = $provider->resolveSelection(
        tenantId: 'tenant-1',
        workspaceId: 'ws-1',
        resourceId: 'doc-ai-1',
        effectiveSubject: 'user:42',
        sectionId: '/section[0]/p[0]',
        revisionId: 'rev-3',
        selectionId: 'sel-1',
        authorized: true,
    );
    expect($resolved)->not->toBeNull();
    expect($resolved['text'])->toBe('Цена договора: 100 ₽');
    expect($resolved['resource_id'])->toBe('doc-ai-1');
    expect($resolved['subject'])->toBe('user:42');
    expect($resolved['revision_id'])->toBe('rev-3');
    expect($resolved['section_id'])->toBe('/section[0]/p[0]');
    expect($resolved['boundaries_reliable'])->toBeTrue();
    expect($resolved['position'])->toBe(3);

    // Hidden node, script, and ancestor with hidden descendant are blocked.
    expect($provider->resolveSelection('tenant-1', 'ws-1', 'doc-ai-1', 'user:42', '/div[1]/span[1]', 'rev-3', 'sel-2', true))->toBeNull();
    expect($provider->resolveSelection('tenant-1', 'ws-1', 'doc-ai-1', 'user:42', '/div[1]', 'rev-3', 'sel-3', true))->toBeNull();
    expect($provider->resolveSelection('tenant-1', 'ws-1', 'doc-ai-1', 'user:42', '/script[2]', 'rev-3', 'sel-4', true))->toBeNull();

    // Unauthorized or stale revision returns null.
    expect($provider->resolveSelection('tenant-1', 'ws-1', 'doc-ai-1', 'user:42', '/section[0]/p[0]', 'rev-3', 'sel-1', false))->toBeNull();
    expect($provider->resolveSelection('tenant-1', 'ws-1', 'doc-ai-1', 'user:42', '/section[0]/p[0]', 'rev-2', 'sel-1', true))->toBeNull();

    // Citations match visible Cyrillic query with valid UTF-8 byte offsets and never leak hidden "Secret".
    $citations = $provider->searchCitations('tenant-1', 'ws-1', 'doc-ai-1', 'договора', true);
    expect($citations)->not->toBeEmpty();
    expect($citations[0]['revision_id'])->toBe('rev-3');
    expect($citations[0]['byte_start'])->toBe(strlen('Цена '));
    expect($citations[0]['byte_end'])->toBe(strlen('Цена договора'));

    expect($provider->searchCitations('tenant-1', 'ws-1', 'doc-ai-1', 'Secret', true))->toBe([]);
    expect($provider->searchCitations('tenant-1', 'ws-1', 'doc-ai-1', 'договора', false))->toBe([]);
});
