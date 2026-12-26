CREATE TABLE v_html_merge_operations (
    id BIGSERIAL PRIMARY KEY,
    tenant_id varchar(64) NOT NULL,
    workspace_id varchar(128) NOT NULL,
    document_id varchar(128) NOT NULL,
    operation_id varchar(255) NOT NULL,
    fingerprint char(64) NOT NULL,
    plan_digest char(64) NOT NULL,
    base_revision integer NOT NULL CHECK (base_revision >= 0),
    result_revision integer NOT NULL CHECK (result_revision >= 0),
    manifest_id bigint NULL REFERENCES v_html_asset_manifests(id) ON DELETE SET NULL,
    status varchar(32) NOT NULL CHECK (status IN ('committed', 'replayed', 'rejected')),
    receipt_json jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, workspace_id, document_id, operation_id)
);
CREATE INDEX v_html_merge_operations_manifest_fk_idx ON v_html_merge_operations (manifest_id);
CREATE INDEX v_html_merge_operations_doc_idx ON v_html_merge_operations (tenant_id, workspace_id, document_id, result_revision);
