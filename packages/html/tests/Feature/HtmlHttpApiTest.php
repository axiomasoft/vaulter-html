<?php

declare(strict_types=1);

use Illuminate\Support\Facades\Auth;
use Vaulter\Documents\DocumentsManager;
use Vaulter\Drive\Testing\Drive\DriveTestHelpers;
use Vaulter\Html\Content\HtmlSourceContent;
use Vaulter\Html\Operations\ApplySourceMerge;
use Vaulter\Html\Types\HtmlDocumentType;
use Vaulter\Html\Types\MarkdownSourceDocumentType;

it('serves full HTML & Markdown Source v1 HTTP lifecycle with ETag, idempotency, RFC 9457, 404 masking, and managed conversion', function (): void {
    $drive = DriveTestHelpers::drive();
    $actor = DriveTestHelpers::actor($drive, 1);
    Auth::setUser($actor);

    $docs = app(DocumentsManager::class)->in($drive->actingAs($actor));

    $htmlNode = $docs->create(
        name: 'landing.html',
        type: HtmlDocumentType::KEY,
        content: HtmlSourceContent::fromSource("\xEF\xBB\xBF<p>Цена</p>\r\n", HtmlSourceContent::PROFILE_HTML)->toArray(),
    );

    // 1. GET /source returns content, envelope, ETag, and private no-store headers.
    $show = $this->getJson('/api/vaulter-html/v1/documents/'.$htmlNode->id.'/source');
    $show->assertOk()
        ->assertHeader('Cache-Control', 'no-store, private')
        ->assertHeader('X-Vaulter-Api-Version', '1');
    $etag0 = (string) $show->headers->get('ETag');
    expect($etag0)->toBe('"'.$htmlNode->id.'.1.0"');
    expect($show->json('data.envelope.bom'))->toBeTrue();
    expect($show->json('data.envelope.line_ending'))->toBe('crlf');

    // 2. PUT /source without If-Match returns 428 RFC 9457 problem+json.
    $missingPrecond = $this->putJson('/api/vaulter-html/v1/documents/'.$htmlNode->id.'/source', [
        'source' => '<p>Updated</p>',
    ]);
    $missingPrecond->assertStatus(428)
        ->assertHeader('Content-Type', 'application/problem+json')
        ->assertJsonPath('code', 'precondition_required')
        ->assertJsonPath('status', 428);
    expect($missingPrecond->json('detail'))->toBeString();

    // 3. PUT /source with X-Vaulter-If-Match + Idempotency-Key updates source & replays cleanly.
    $putHeaders = [
        'X-Vaulter-If-Match' => $etag0,
        'Idempotency-Key' => 'put-key-1',
    ];
    $put = $this->putJson(
        '/api/vaulter-html/v1/documents/'.$htmlNode->id.'/source',
        ['source' => "\xEF\xBB\xBF<p>Цена</p><p>100 ₽</p>\r\n"],
        $putHeaders,
    );
    $put->assertOk();
    $etag1 = (string) $put->headers->get('ETag');
    expect($etag1)->toBe('"'.$htmlNode->id.'.1.1"');
    expect($put->json('data.replayed'))->toBeFalse();

    // Same Idempotency-Key + same payload replays 200.
    $putReplay = $this->putJson(
        '/api/vaulter-html/v1/documents/'.$htmlNode->id.'/source',
        ['source' => "\xEF\xBB\xBF<p>Цена</p><p>100 ₽</p>\r\n"],
        $putHeaders,
    );
    $putReplay->assertOk()->assertJsonPath('data.replayed', true);

    // Same Idempotency-Key + different payload returns 409 idempotency_payload_mismatch.
    $putMismatch = $this->putJson(
        '/api/vaulter-html/v1/documents/'.$htmlNode->id.'/source',
        ['source' => '<p>Different</p>'],
        $putHeaders,
    );
    $putMismatch->assertStatus(409)
        ->assertHeader('Content-Type', 'application/problem+json')
        ->assertJsonPath('code', 'idempotency_payload_mismatch');

    // 4. POST /patches applies atomic byte-offset patch on Cyrillic text with BOM preserved.
    $patch = $this->postJson(
        '/api/vaulter-html/v1/documents/'.$htmlNode->id.'/patches',
        [
            'operation_id' => 'patch-op-1',
            'patches' => [
                ['from' => 3, 'to' => 11, 'expected' => 'Цена', 'text' => 'Сумма'],
            ],
        ],
        ['If-Match' => $etag1],
    );
    $patch->assertOk()
        ->assertJsonPath('data.revision', 2)
        ->assertJsonPath('data.inverse_patches.0.expected', 'Сумма')
        ->assertJsonPath('data.inverse_patches.0.text', 'Цена');
    $etag2 = (string) $patch->headers->get('ETag');
    expect($etag2)->toBe('"'.$htmlNode->id.'.1.2"');

    // 5. POST /merge commits conditional 3-way merge and rejects stale ETag with 412.
    $mergedSource = "\xEF\xBB\xBF<p>Сумма</p><p>120 ₽</p>\r\n";
    $planDigest = ApplySourceMerge::computePlanDigest($htmlNode->driveId, $htmlNode->id, 2, $mergedSource, ['a.png' => 'img2']);
    $merge = $this->postJson(
        '/api/vaulter-html/v1/documents/'.$htmlNode->id.'/merge',
        [
            'operation_id' => 'merge-op-1',
            'candidate_source' => $mergedSource,
            'merged_assets' => ['a.png' => 'img2'],
            'plan_digest' => $planDigest,
        ],
        ['If-Match' => $etag2],
    );
    $merge->assertOk()
        ->assertJsonPath('data.status', 'committed')
        ->assertJsonPath('data.revision', 3);

    $staleMerge = $this->postJson(
        '/api/vaulter-html/v1/documents/'.$htmlNode->id.'/merge',
        [
            'operation_id' => 'merge-op-2',
            'candidate_source' => '<p>Drift</p>',
            'merged_assets' => [],
        ],
        ['If-Match' => $etag2],
    );
    $staleMerge->assertStatus(412)->assertJsonPath('code', 'stale_remote');

    // 6. POST /assets/manifest + GET /assets/manifest.
    $pin = $this->postJson(
        '/api/vaulter-html/v1/documents/'.$htmlNode->id.'/assets/manifest',
        [
            'expected_revision' => 3,
            'entries' => [
                [
                    'assetId' => 'img-1',
                    'relativeName' => 'img/logo.png',
                    'blobRef' => 'blob-logo',
                    'digest' => hash('sha256', 'logo'),
                    'mime' => 'image/png',
                    'size' => 42,
                ],
            ],
        ],
        ['Idempotency-Key' => 'manifest-key-1'],
    );
    $pin->assertOk()->assertJsonPath('data.revision', 4)->assertJsonPath('data.pinnedCount', 1);

    $getManifest = $this->getJson('/api/vaulter-html/v1/documents/'.$htmlNode->id.'/assets/manifest?revision=4');
    $getManifest->assertOk()->assertJsonPath('data.manifest.entries.0.relativeName', 'img/logo.png');

    // 7. Markdown source backlinks + convert-managed creating a managed TipTap document copy.
    $targetMd = $docs->create(
        name: 'Смета.md',
        type: MarkdownSourceDocumentType::KEY,
        content: HtmlSourceContent::fromSource("# Смета\n\nОсновной расчёт.\n", HtmlSourceContent::PROFILE_MARKDOWN)->toArray(),
    );
    $sourceMd = $docs->create(
        name: 'Note.md',
        type: MarkdownSourceDocumentType::KEY,
        content: HtmlSourceContent::fromSource("# Заметка\n", HtmlSourceContent::PROFILE_MARKDOWN)->toArray(),
    );

    $sourceMdShow = $this->getJson('/api/vaulter-html/v1/documents/'.$sourceMd->id.'/source');
    $mdEtag = (string) $sourceMdShow->headers->get('ETag');
    $this->putJson(
        '/api/vaulter-html/v1/documents/'.$sourceMd->id.'/source',
        ['source' => "---\ntitle: Заметка\n---\n\n# Заголовок\n\nСм. [[Смета#Итог|проверить]] и **жирный** текст.\n"],
        ['If-Match' => $mdEtag],
    )->assertOk();

    $backlinks = $this->getJson('/api/vaulter-html/v1/documents/'.$targetMd->id.'/backlinks');
    $backlinks->assertOk()
        ->assertJsonPath('data.total', 1)
        ->assertJsonPath('data.items.0.source_document_id', $sourceMd->id);

    // Unconfirmed convert-managed reports losses without creating a managed copy.
    $previewConvert = $this->postJson('/api/vaulter-html/v1/documents/'.$sourceMd->id.'/convert-managed', [
        'confirmed' => false,
    ]);
    $previewConvert->assertOk()
        ->assertJsonPath('data.status', 'confirmation_required')
        ->assertJsonPath('data.managed_node', null);
    expect(array_column($previewConvert->json('data.losses'), 'kind'))->toContain('frontmatter', 'wiki-link');

    // Confirmed convert-managed creates a real vaulter/markdown TipTap copy in Drive!
    $confirmedConvert = $this->postJson('/api/vaulter-html/v1/documents/'.$sourceMd->id.'/convert-managed', [
        'confirmed' => true,
        'name' => 'Note Managed',
    ]);
    $confirmedConvert->assertCreated()
        ->assertJsonPath('data.status', 'created')
        ->assertJsonPath('data.managed_node.type', 'vaulter/markdown')
        ->assertJsonPath('data.managed_node.name', 'Note Managed');

    // 8. Missing node masked as 404 RFC 9457, and oversized payload rejected with 413.
    $missing = $this->getJson('/api/vaulter-html/v1/documents/99999999/source');
    $missing->assertNotFound()
        ->assertHeader('Content-Type', 'application/problem+json')
        ->assertJsonPath('code', 'resource_unavailable');

    config()->set('vaulter-html.max_source_bytes', 16);
    $tooLarge = $this->putJson(
        '/api/vaulter-html/v1/documents/'.$htmlNode->id.'/source',
        ['source' => str_repeat('a', 64)],
        ['If-Match' => '"'.$htmlNode->id.'.1.3"'],
    );
    $tooLarge->assertStatus(413)->assertJsonPath('code', 'payload_too_large');
});
