<?php

declare(strict_types=1);

namespace Vaulter\Html;

/**
 * Registers the standalone `vaulter/html-source` handler without modifying
 * Drive DownloadsOptions or Documents `vaulter/html` exporter key.
 */
final class HtmlServiceProvider
{
    /**
     * @param array<string, object> $handlers
     * @return array<string, object>
     */
    public function registerHandlers(array $handlers): array
    {
        $handlers[HtmlModule::MODULE_KEY] = new HtmlSourceFileHandler();

        return $handlers;
    }

    /**
     * @return array<string, mixed>
     */
    public function provides(): array
    {
        return HtmlModule::manifest();
    }
}
