<?php

declare(strict_types=1);

namespace Vaulter\Html\Http;

use Packman\Attributes\Internal;
use Vaulter\Contracts\Routing\RouteLabelSource;

/**
 * Metric labels for Vaulter HTML & Markdown Source v1 HTTP routes.
 */
#[Internal]
final class HtmlRouteLabelSource implements RouteLabelSource
{
    /** @return array<string, string> */
    public function operations(): array
    {
        return [
            'vaulter.html.v1.source.show' => 'html_source_read',
            'vaulter.html.v1.source.update' => 'html_source_write',
            'vaulter.html.v1.patches.apply' => 'html_patch_apply',
            'vaulter.html.v1.merge.commit' => 'html_merge_commit',
            'vaulter.html.v1.assets.manifest.show' => 'html_manifest_read',
            'vaulter.html.v1.assets.manifest.store' => 'html_manifest_pin',
            'vaulter.html.v1.backlinks.index' => 'html_backlinks_read',
            'vaulter.html.v1.convert_managed' => 'html_convert_managed',
        ];
    }

    /** @return list<array{methods: list<string>, pattern: string, operation: string}> */
    public function operationPaths(): array
    {
        return [
            ['methods' => ['GET'], 'pattern' => 'documents/{id}/source', 'operation' => 'html_source_read'],
            ['methods' => ['PUT'], 'pattern' => 'documents/{id}/source', 'operation' => 'html_source_write'],
            ['methods' => ['POST'], 'pattern' => 'documents/{id}/patches', 'operation' => 'html_patch_apply'],
            ['methods' => ['POST'], 'pattern' => 'documents/{id}/merge', 'operation' => 'html_merge_commit'],
            ['methods' => ['GET'], 'pattern' => 'documents/{id}/assets/manifest', 'operation' => 'html_manifest_read'],
            ['methods' => ['POST'], 'pattern' => 'documents/{id}/assets/manifest', 'operation' => 'html_manifest_pin'],
            ['methods' => ['GET'], 'pattern' => 'documents/{id}/backlinks', 'operation' => 'html_backlinks_read'],
            ['methods' => ['POST'], 'pattern' => 'documents/{id}/convert-managed', 'operation' => 'html_convert_managed'],
        ];
    }

    /** @return array<string, string> */
    public function throttled(): array
    {
        return [
            'vaulter.html.v1.source.update' => 'html_source_write',
            'vaulter.html.v1.patches.apply' => 'html_patch_apply',
            'vaulter.html.v1.merge.commit' => 'html_merge_commit',
            'vaulter.html.v1.assets.manifest.store' => 'html_manifest_pin',
            'vaulter.html.v1.convert_managed' => 'html_convert_managed',
        ];
    }
}
