<?php

declare(strict_types=1);

return new class {
    public function up(\PDO $pdo): void
    {
        $pdo->exec(<<<'SQL'
CREATE TABLE IF NOT EXISTS html_asset_manifests (
    id BIGSERIAL PRIMARY KEY,
    document_id VARCHAR(128) NOT NULL,
    workspace_id VARCHAR(128) NOT NULL,
    revision INTEGER NOT NULL,
    entries_json JSONB NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (workspace_id, document_id, revision)
);

CREATE TABLE IF NOT EXISTS html_asset_pins (
    id BIGSERIAL PRIMARY KEY,
    workspace_id VARCHAR(128) NOT NULL,
    document_id VARCHAR(128) NOT NULL,
    revision INTEGER NOT NULL,
    blob_ref VARCHAR(255) NOT NULL,
    idempotency_key VARCHAR(255) NOT NULL,
    pinned_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (workspace_id, blob_ref, idempotency_key)
);
SQL);
    }

    public function down(\PDO $pdo): void
    {
        $pdo->exec('DROP TABLE IF EXISTS html_asset_pins;');
        $pdo->exec('DROP TABLE IF EXISTS html_asset_manifests;');
    }
};
