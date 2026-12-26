CREATE TABLE v_html_asset_manifests (
    id BIGSERIAL PRIMARY KEY,
    tenant_id varchar(64) NOT NULL,
    workspace_id varchar(128) NOT NULL,
    document_id varchar(128) NOT NULL,
    revision integer NOT NULL CHECK (revision >= 0),
    idempotency_key varchar(255) NOT NULL,
    payload_digest char(64) NOT NULL,
    entries_json jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, workspace_id, document_id, revision),
    UNIQUE (tenant_id, workspace_id, document_id, idempotency_key)
);
CREATE INDEX v_html_asset_manifests_doc_idx ON v_html_asset_manifests (tenant_id, document_id, revision);
