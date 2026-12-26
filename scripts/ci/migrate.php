<?php

declare(strict_types=1);

use Illuminate\Foundation\Application as Laravel;
use Illuminate\Support\Facades\Artisan;
use Orchestra\Testbench\Foundation\Application;
use Vaulter\Documents\VaulterDocumentsServiceProvider;
use Vaulter\Drive\VaulterDriveServiceProvider;
use Vaulter\Html\VaulterHtmlServiceProvider;
use Vaulter\Media\VaulterMediaServiceProvider;
use Vaulter\Testing\Support\SuiteDatabaseConnection;
use Vaulter\VaulterServiceProvider;

require dirname(__DIR__, 2).'/vendor/autoload.php';

$driver = getenv('DB_CONNECTION') ?: 'pgsql';
$connection = $driver === 'sqlite'
    ? [
        'driver' => 'sqlite',
        'database' => getenv('DB_DATABASE') ?: ':memory:',
        'prefix' => '',
        'foreign_key_constraints' => true,
    ]
    : [
        'driver' => 'pgsql',
        'host' => getenv('DB_HOST') ?: '127.0.0.1',
        'port' => getenv('DB_PORT') ?: '5432',
        'database' => getenv('DB_DATABASE') ?: 'vaulter_html_test',
        'username' => getenv('DB_USERNAME') ?: 'vaulter',
        'password' => getenv('DB_PASSWORD') ?: 'vaulter',
        'charset' => 'utf8',
        'prefix' => '',
        'search_path' => 'public',
    ];

$configure = static function (Laravel $app) use ($connection): void {
    $app['config']->set('app.key', 'base64:'.base64_encode(str_repeat('a', 32)));
    $app['config']->set('database.default', 'testing');
    $app['config']->set('database.connections.testing', $connection);
    $app['config']->set('vaulter.database.connection', 'testing');
};

$fixture = new class($configure) extends Application
{
    public function __construct(private readonly Closure $configureApp)
    {
        parent::__construct();
    }

    protected function defineEnvironment($app): void
    {
        ($this->configureApp)($app);
    }
};

$app = $fixture->configure([
    'extra' => [
        'providers' => [
            VaulterServiceProvider::class,
            VaulterMediaServiceProvider::class,
            VaulterDriveServiceProvider::class,
            VaulterDocumentsServiceProvider::class,
            VaulterHtmlServiceProvider::class,
        ],
    ],
])->createApplication();

$exit = Artisan::call('migrate:fresh', [
    '--force' => true,
    '--realpath' => true,
    '--path' => SuiteDatabaseConnection::migrationPaths($app),
]);

echo Artisan::output();

exit($exit);
