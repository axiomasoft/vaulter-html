<?php

declare(strict_types=1);

return new class {
    public function up(\PDO $pdo): void
    {
        $pdo->exec(<<<'SQL'
CREATE TABLE IF NOT EXISTS markdown_links (
    id BIGSERIAL PRIMARY KEY,
    workspace_id VARCHAR(128) NOT NULL,
    source_document_id VARCHAR(128) NOT NULL,
    source_revision INTEGER NOT NULL,
    link_start INTEGER NOT NULL,
    link_end INTEGER NOT NULL,
    target_document_id VARCHAR(128) NULL,
    target_display_name VARCHAR(512) NOT NULL,
    fragment VARCHAR(255) NULL,
    alias VARCHAR(512) NULL,
    index_version INTEGER NOT NULL DEFAULT 1,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (workspace_id, source_document_id, source_revision, link_start, link_end, target_display_name)
);

CREATE INDEX IF NOT EXISTS idx_markdown_links_target
    ON markdown_links (workspace_id, target_document_id, index_version);

CREATE TABLE IF NOT EXISTS markdown_link_cursors (
    workspace_id VARCHAR(128) PRIMARY KEY,
    last_event_id BIGINT NOT NULL DEFAULT 0,
    active_index_version INTEGER NOT NULL DEFAULT 1,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
SQL);
    }

    public function down(\PDO $pdo): void
    {
        $pdo->exec('DROP TABLE IF EXISTS markdown_link_cursors;');
        $pdo->exec('DROP TABLE IF EXISTS markdown_links;');
    }
};
