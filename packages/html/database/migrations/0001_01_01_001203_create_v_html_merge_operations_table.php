<?php

declare(strict_types=1);

use Illuminate\Container\Container;
use Vaulter\Html\Schema\HtmlSchema;
use Vaulter\Schema\VaulterMigration;

return new class extends VaulterMigration
{
    public function up(): void
    {
        Container::getInstance()->make(HtmlSchema::class)->create('html_merge_operations');
    }

    public function down(): void
    {
        Container::getInstance()->make(HtmlSchema::class)->drop('html_merge_operations');
    }
};
