CREATE TABLE v_html_asset_pins (
    id BIGSERIAL PRIMARY KEY,
    tenant_id varchar(64) NOT NULL,
    workspace_id varchar(128) NOT NULL,
    document_id varchar(128) NOT NULL,
    revision integer NOT NULL CHECK (revision >= 0),
    manifest_id bigint NOT NULL REFERENCES v_html_asset_manifests(id) ON DELETE CASCADE,
    blob_id uuid NULL REFERENCES v_blobs(id) ON DELETE RESTRICT,
    blob_ref varchar(255) NOT NULL,
    idempotency_key varchar(255) NOT NULL,
    pinned_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, workspace_id, document_id, blob_ref, idempotency_key)
);
CREATE INDEX v_html_asset_pins_manifest_fk_idx ON v_html_asset_pins (manifest_id);
CREATE INDEX v_html_asset_pins_blob_fk_idx ON v_html_asset_pins (blob_id);
CREATE INDEX v_html_asset_pins_doc_rev_idx ON v_html_asset_pins (tenant_id, workspace_id, document_id, revision);
