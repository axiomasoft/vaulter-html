CREATE TABLE v_html_document_heads (
    id BIGSERIAL PRIMARY KEY,
    tenant_id varchar(64) NOT NULL,
    workspace_id varchar(128) NOT NULL,
    document_id varchar(128) NOT NULL,
    revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
    content_sha256 char(64) NOT NULL,
    source_text text NOT NULL DEFAULT '',
    envelope_json jsonb NOT NULL,
    source_blob_id uuid NULL REFERENCES v_blobs(id) ON DELETE RESTRICT,
    manifest_revision integer NOT NULL DEFAULT 0 CHECK (manifest_revision >= 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, workspace_id, document_id)
);
CREATE INDEX v_html_document_heads_source_blob_fk_idx ON v_html_document_heads (source_blob_id);
CREATE INDEX v_html_document_heads_doc_idx ON v_html_document_heads (tenant_id, document_id);
