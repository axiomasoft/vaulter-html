CREATE TABLE v_markdown_links (
    id BIGSERIAL PRIMARY KEY,
    tenant_id varchar(64) NOT NULL,
    workspace_id varchar(128) NOT NULL,
    source_document_id varchar(128) NOT NULL,
    source_revision integer NOT NULL CHECK (source_revision >= 0),
    link_start integer NOT NULL CHECK (link_start >= 0),
    link_end integer NOT NULL CHECK (link_end >= link_start),
    target_document_id varchar(128) NULL,
    target_display_name varchar(512) NOT NULL,
    fragment varchar(255) NULL,
    alias varchar(512) NULL,
    index_version integer NOT NULL DEFAULT 1 CHECK (index_version >= 1),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, workspace_id, source_document_id, source_revision, link_start, link_end, target_display_name)
);
CREATE INDEX v_markdown_links_source_idx ON v_markdown_links (tenant_id, workspace_id, source_document_id, index_version);
CREATE INDEX v_markdown_links_target_idx ON v_markdown_links (tenant_id, workspace_id, target_document_id, index_version, source_document_id, link_start);
