<?php

declare(strict_types=1);

namespace Vaulter\Html;

use Illuminate\Support\ServiceProvider;
use Override;
use Packman\Attributes\Api;
use Vaulter\Modules\OffersModules;

/**
 * Vaulter HTML — registers the HTML & Markdown Source module with Vaulter's kernel.
 */
#[Api(since: '1.0')]
final class VaulterHtmlServiceProvider extends ServiceProvider
{
    use OffersModules;

    #[Override]
    public function register(): void
    {
        if ($this->moduleProviderRegistered()) {
            return;
        }

        $this->mergeConfigFrom(dirname(__DIR__).'/config/vaulter-html.php', 'vaulter-html');
        $this->offerModule(HtmlModule::class);
    }

    public function boot(): void
    {
        if ($this->moduleProviderBooted()) {
            return;
        }

        $this->markModuleProviderBooted();
    }
}
