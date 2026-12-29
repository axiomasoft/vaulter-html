<?php

declare(strict_types=1);

return [
    'prefix' => env('VAULTER_HTML_PREFIX', 'api/vaulter-html/v1'),
    'max_source_bytes' => (int) env('VAULTER_HTML_MAX_SOURCE_BYTES', 4_194_304),
    'max_patch_body_bytes' => (int) env('VAULTER_HTML_MAX_PATCH_BODY_BYTES', 1_048_576),
    'max_manifest_entries' => (int) env('VAULTER_HTML_MAX_MANIFEST_ENTRIES', 512),
    'max_backlinks_limit' => (int) env('VAULTER_HTML_MAX_BACKLINKS_LIMIT', 200),
];
