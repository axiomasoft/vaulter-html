<?php

declare(strict_types=1);

use Illuminate\Container\Container;
use Vaulter\Html\Schema\HtmlSchema;
use Vaulter\Schema\VaulterMigration;

return new class extends VaulterMigration
{
    public function up(): void
    {
        Container::getInstance()->make(HtmlSchema::class)->create('markdown_link_cursors');
    }

    public function down(): void
    {
        Container::getInstance()->make(HtmlSchema::class)->drop('markdown_link_cursors');
    }
};
