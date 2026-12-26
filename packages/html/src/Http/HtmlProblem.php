<?php

declare(strict_types=1);

namespace Vaulter\Html\Http;

use Packman\Attributes\Internal;
use RuntimeException;

#[Internal]
final class HtmlProblem extends RuntimeException
{
    /**
     * @param array<string, mixed> $meta
     */
    public function __construct(
        public readonly string $problemCode,
        public readonly int $status,
        public readonly string $detail,
        public readonly bool $retryable = false,
        public readonly array $meta = [],
    ) {
        parent::__construct($detail, $status);
    }

    public function title(): string
    {
        return match ($this->status) {
            400 => 'Bad Request',
            403 => 'Forbidden',
            404 => 'Resource Unavailable',
            409 => 'Conflict',
            412 => 'Precondition Failed',
            413 => 'Payload Too Large',
            422 => 'Unprocessable Entity',
            428 => 'Precondition Required',
            default => 'Internal Error',
        };
    }
}
