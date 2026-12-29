<?php

declare(strict_types=1);

namespace Vaulter\Html\Support;

use JsonException;
use Packman\Attributes\Internal;

#[Internal]
final class CanonicalJson
{
    /**
     * Deterministically encode any JSON-compatible value with recursively sorted object keys.
     *
     * @throws JsonException
     */
    public static function encode(mixed $value): string
    {
        return json_encode(
            self::normalize($value),
            JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES,
        );
    }

    /**
     * Compute a lowercase hex SHA-256 digest of the canonical JSON representation.
     *
     * @throws JsonException
     */
    public static function sha256(mixed $value): string
    {
        return hash('sha256', self::encode($value));
    }

    private static function normalize(mixed $value): mixed
    {
        if (!is_array($value)) {
            return $value;
        }

        if (array_is_list($value)) {
            return array_map(self::normalize(...), $value);
        }

        ksort($value, SORT_STRING);
        $sorted = [];
        foreach ($value as $key => $item) {
            $sorted[(string) $key] = self::normalize($item);
        }

        return $sorted;
    }
}
