<?php

declare(strict_types=1);

use Illuminate\Support\Facades\Route;
use Vaulter\Configuration\RoutesOptions;
use Vaulter\Html\Http\HtmlDocumentController;

$prefix = config('vaulter-html.prefix', 'api/vaulter-html/v1');

Route::prefix(is_string($prefix) ? $prefix : 'api/vaulter-html/v1')
    ->name('vaulter.html.v1.')
    ->middleware(app(RoutesOptions::class)->authenticatedMiddleware())
    ->where([
        'node' => '[A-Za-z0-9_-]+',
    ])
    ->group(static function (): void {
        Route::get('documents/{node}/source', [HtmlDocumentController::class, 'showSource'])->name('source.show');
        Route::put('documents/{node}/source', [HtmlDocumentController::class, 'updateSource'])->name('source.update');
        Route::post('documents/{node}/patches', [HtmlDocumentController::class, 'applyPatches'])->name('patches.apply');
        Route::post('documents/{node}/merge', [HtmlDocumentController::class, 'commitMerge'])->name('merge.commit');
        Route::get('documents/{node}/assets/manifest', [HtmlDocumentController::class, 'showManifest'])->name('assets.manifest.show');
        Route::post('documents/{node}/assets/manifest', [HtmlDocumentController::class, 'storeManifest'])->name('assets.manifest.store');
        Route::get('documents/{node}/backlinks', [HtmlDocumentController::class, 'listBacklinks'])->name('backlinks.index');
        Route::post('documents/{node}/convert-managed', [HtmlDocumentController::class, 'convertManaged'])->name('convert_managed');
    });
