<?php

declare(strict_types=1);

namespace Vaulter\Html\Schema;

use InvalidArgumentException;
use LogicException;
use RuntimeException;
use Vaulter\Schema\HostKeyColumns;
use Vaulter\Schema\ModuleSchema;
use Vaulter\Schema\SchemaHelpers;
use Vaulter\Schema\ValueObjects\KeyColumnExpectation;

final readonly class HtmlSchema implements ModuleSchema
{
    public function __construct(private SchemaHelpers $schema) {}

    /** @return list<string> */
    public function entities(): array
    {
        return [
            'html_document_heads',
            'html_asset_manifests',
            'html_asset_pins',
            'html_merge_operations',
            'markdown_links',
            'markdown_link_cursors',
        ];
    }

    /** @return list<KeyColumnExpectation> */
    public function keyColumns(): array
    {
        return [
            new KeyColumnExpectation('html_document_heads', 'tenant_id', 'HK'),
            new KeyColumnExpectation('html_document_heads', 'source_blob_id', 'REF'),
            new KeyColumnExpectation('html_asset_manifests', 'tenant_id', 'HK'),
            new KeyColumnExpectation('html_asset_pins', 'tenant_id', 'HK'),
            new KeyColumnExpectation('html_asset_pins', 'blob_id', 'REF'),
            new KeyColumnExpectation('html_merge_operations', 'tenant_id', 'HK'),
            new KeyColumnExpectation('markdown_links', 'tenant_id', 'HK'),
            new KeyColumnExpectation('markdown_link_cursors', 'tenant_id', 'HK'),
        ];
    }

    public function create(string $entity): void
    {
        if (!in_array($entity, $this->entities(), true)) {
            throw new InvalidArgumentException('Unknown HTML schema table '.$entity);
        }

        $db = $this->schema->dbConnection();
        $rawSql = file_get_contents(dirname(__DIR__, 2).'/database/sql/'.$entity.'.sql');
        if ($rawSql === false) {
            throw new RuntimeException('Missing HTML SQL definition '.$entity);
        }

        $sql = $rawSql;
        $driver = $db->getDriverName();

        if ($driver === 'pgsql') {
            $db->statement("SET LOCAL lock_timeout = '2s'");
            $db->statement("SET LOCAL statement_timeout = '15s'");

            foreach (['source_blob_id' => 'blobs', 'blob_id' => 'blobs'] as $field => $owner) {
                if (str_contains($sql, $field.' uuid')) {
                    /** @var object{type?: mixed}|null $column */
                    $column = $db->selectOne(
                        'SELECT format_type(atttypid, atttypmod) AS type FROM pg_attribute WHERE attrelid = to_regclass(?) AND attname = ?',
                        [$this->schema->table($owner), 'id'],
                    );
                    $type = $column !== null && isset($column->type) && is_string($column->type) ? $column->type : '';
                    if (preg_match('/^(?:uuid|bigint|character(?: varying)?\(\d+\))$/D', $type) !== 1) {
                        throw new LogicException('Unsupported Vaulter owner key type '.$type);
                    }
                    $sql = str_replace($field.' uuid', $field.' '.$type, $sql);
                }
            }

            $hostKeyType = HostKeyColumns::sqlType('pgsql');
            $sql = str_replace('tenant_id varchar(64)', 'tenant_id '.$hostKeyType, $sql);
        } elseif ($driver === 'sqlite') {
            $sql = str_replace(
                ['BIGSERIAL PRIMARY KEY', 'DEFAULT now()', 'timestamptz', 'jsonb'],
                ['INTEGER PRIMARY KEY AUTOINCREMENT', 'DEFAULT CURRENT_TIMESTAMP', 'text', 'text'],
                $sql,
            );
        } else {
            throw new LogicException('Vaulter HTML requires PostgreSQL or SQLite.');
        }

        $replaced = preg_replace_callback('/\bv_(\w+)/', fn (array $match): string => $this->schema->table($match[1]), $sql);
        $sql = is_string($replaced) ? $replaced : $sql;

        foreach (array_filter(array_map(trim(...), explode(';', $sql)), static fn (string $statement): bool => $statement !== '') as $statement) {
            $db->statement($statement);
        }
    }

    public function drop(string $entity): void
    {
        $this->schema->schemaConnection()->dropIfExists($this->schema->table($entity));
    }
}
