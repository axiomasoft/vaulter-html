CREATE TABLE v_markdown_link_cursors (
    tenant_id varchar(64) NOT NULL,
    workspace_id varchar(128) NOT NULL,
    last_event_id bigint NOT NULL DEFAULT 0 CHECK (last_event_id >= 0),
    active_index_version integer NOT NULL DEFAULT 1 CHECK (active_index_version >= 1),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, workspace_id)
);
