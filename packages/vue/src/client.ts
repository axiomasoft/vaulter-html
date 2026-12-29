import type { BytePatch } from '@vaulter/html-source';

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  code: string;
  detail: string;
  retryable: boolean;
  request_id: string;
  meta: Record<string, unknown>;
}

export class HtmlApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly detail: string;
  public readonly retryable: boolean;
  public readonly requestId: string;
  public readonly meta: Record<string, unknown>;

  constructor(problem: ProblemDetails) {
    super(problem.detail);
    this.name = 'HtmlApiError';
    this.status = problem.status;
    this.code = problem.code;
    this.detail = problem.detail;
    this.retryable = problem.retryable;
    this.requestId = problem.request_id;
    this.meta = problem.meta;
  }
}

export interface HtmlClientOptions {
  baseUrl?: string;
  headers?: Record<string, string> | (() => Record<string, string>);
  fetch?: typeof globalThis.fetch;
  credentials?: RequestCredentials;
}

export interface SourceEnvelopeDto {
  encoding: 'utf-8' | 'unknown';
  bom: boolean;
  line_ending: 'lf' | 'crlf' | 'cr' | 'mixed' | 'none';
  trailing_newline: boolean;
  byte_length: number;
  content_sha256: string;
}

export interface ReadSourceResponse {
  node_id: string;
  workspace_id: string;
  profile: string;
  revision: number;
  etag: string;
  source: string;
  envelope: SourceEnvelopeDto;
  manifest_revision: number;
}

export interface UpdateSourceResponse {
  node_id: string;
  workspace_id: string;
  profile: string;
  revision: number;
  etag: string;
  replayed: boolean;
  envelope: SourceEnvelopeDto;
}

export interface ApplyPatchesResponse {
  node_id: string;
  workspace_id: string;
  operation_id: string;
  revision: number;
  etag: string;
  replayed: boolean;
  inverse_patches: BytePatch[];
  envelope: SourceEnvelopeDto;
}

export interface CommitMergeResponse {
  status: string;
  httpStatus: number;
  revision: number | null;
  etag: string | null;
  manifestId: number | null;
  operationId: string;
  planDigest: string;
}

export interface ManifestEntryInput {
  assetId: string;
  relativeName: string;
  blobRef: string;
  blobId?: string | number;
  digest: string;
  mime: string;
  size: number;
  required?: boolean;
}

export interface ReadManifestResponse {
  node_id: string;
  manifest: {
    id: number;
    revision: number;
    payloadDigest: string;
    entries: ManifestEntryInput[];
  } | null;
}

export interface PinManifestResponse {
  status: string;
  httpStatus: number;
  committed: boolean;
  pinnedCount: number;
  revision: number | null;
  manifestId: number | null;
  replayed: boolean;
  payloadDigest: string;
}

export interface BacklinkRecord {
  source_document_id: string;
  source_revision: number;
  link_start: number;
  link_end: number;
  target_document_id: string;
  target_display_name: string;
  fragment: string | null;
  alias: string | null;
}

export interface ListBacklinksResponse {
  total: number;
  items: BacklinkRecord[];
  next_cursor: string | null;
}

export interface ConvertManagedResponse {
  status: 'confirmation_required' | 'created';
  source_node_id: string;
  source_revision: number;
  losses: Array<{ kind: string; line: number; reason: string }>;
  managed_node: { id: string; name: string; type: string } | null;
}

export interface HtmlClient {
  getSource(nodeId: string): Promise<ReadSourceResponse>;
  updateSource(
    nodeId: string,
    payload: { source: string; ifMatch: string; idempotencyKey?: string },
  ): Promise<UpdateSourceResponse>;
  applyPatches(
    nodeId: string,
    payload: { operationId: string; patches: BytePatch[]; ifMatch: string },
  ): Promise<ApplyPatchesResponse>;
  commitMerge(
    nodeId: string,
    payload: {
      operationId: string;
      candidateSource: string;
      mergedAssets?: Record<string, string>;
      ifMatch?: string;
      expectedRemote?: number;
      planDigest?: string;
    },
  ): Promise<CommitMergeResponse>;
  getAssetManifest(nodeId: string, revision?: number): Promise<ReadManifestResponse>;
  pinAssetManifest(
    nodeId: string,
    payload: { expectedRevision: number; entries: ManifestEntryInput[]; idempotencyKey: string },
  ): Promise<PinManifestResponse>;
  listBacklinks(
    nodeId: string,
    params?: { limit?: number; offset?: number; cursor?: string | null },
  ): Promise<ListBacklinksResponse>;
  convertManaged(
    nodeId: string,
    payload?: { confirmed?: boolean; name?: string; parentId?: string },
  ): Promise<ConvertManagedResponse>;
}

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

export function createHtmlClient(options: HtmlClientOptions = {}): HtmlClient {
  const baseUrl = trimTrailingSlash(options.baseUrl ?? '/api/vaulter-html/v1');
  const fetchImpl = options.fetch ?? globalThis.fetch;

  function buildHeaders(extra: Record<string, string | undefined> = {}): Record<string, string> {
    const resolvedBase =
      typeof options.headers === 'function' ? options.headers() : (options.headers ?? {});
    const merged: Record<string, string> = {
      Accept: 'application/json',
      ...resolvedBase,
    };
    for (const [key, value] of Object.entries(extra)) {
      if (value !== undefined && value !== '') {
        merged[key] = value;
      }
    }
    return merged;
  }

  async function request<T>(
    path: string,
    init: {
      method: string;
      headers?: Record<string, string | undefined>;
      body?: unknown;
    },
  ): Promise<T> {
    const hasBody = init.body !== undefined;
    const headers = buildHeaders({
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers ?? {}),
    });

    const response = await fetchImpl(`${baseUrl}${path}`, {
      method: init.method,
      headers,
      credentials: options.credentials,
      body: hasBody ? JSON.stringify(init.body) : undefined,
    });

    const text = await response.text();
    const parsed = text.length > 0 ? (JSON.parse(text) as Record<string, unknown>) : {};

    if (!response.ok) {
      const problem: ProblemDetails = {
        type: typeof parsed.type === 'string' ? parsed.type : 'about:blank',
        title: typeof parsed.title === 'string' ? parsed.title : response.statusText || 'Error',
        status: typeof parsed.status === 'number' ? parsed.status : response.status,
        code: typeof parsed.code === 'string' ? parsed.code : 'http_error',
        detail: typeof parsed.detail === 'string' ? parsed.detail : `HTTP ${response.status}`,
        retryable: parsed.retryable === true,
        request_id: typeof parsed.request_id === 'string' ? parsed.request_id : '',
        meta:
          typeof parsed.meta === 'object' && parsed.meta !== null && !Array.isArray(parsed.meta)
            ? (parsed.meta as Record<string, unknown>)
            : {},
      };
      throw new HtmlApiError(problem);
    }

    return parsed.data as T;
  }

  return {
    getSource(nodeId) {
      return request<ReadSourceResponse>(`/documents/${encodeURIComponent(nodeId)}/source`, {
        method: 'GET',
      });
    },

    updateSource(nodeId, payload) {
      return request<UpdateSourceResponse>(`/documents/${encodeURIComponent(nodeId)}/source`, {
        method: 'PUT',
        headers: {
          'If-Match': payload.ifMatch,
          'X-Vaulter-If-Match': payload.ifMatch,
          'Idempotency-Key': payload.idempotencyKey,
        },
        body: { source: payload.source },
      });
    },

    applyPatches(nodeId, payload) {
      return request<ApplyPatchesResponse>(`/documents/${encodeURIComponent(nodeId)}/patches`, {
        method: 'POST',
        headers: {
          'If-Match': payload.ifMatch,
          'X-Vaulter-If-Match': payload.ifMatch,
          'Idempotency-Key': payload.operationId,
        },
        body: {
          operation_id: payload.operationId,
          patches: payload.patches,
        },
      });
    },

    commitMerge(nodeId, payload) {
      return request<CommitMergeResponse>(`/documents/${encodeURIComponent(nodeId)}/merge`, {
        method: 'POST',
        headers: {
          'If-Match': payload.ifMatch,
          'X-Vaulter-If-Match': payload.ifMatch,
          'Idempotency-Key': payload.operationId,
        },
        body: {
          operation_id: payload.operationId,
          candidate_source: payload.candidateSource,
          merged_assets: payload.mergedAssets ?? {},
          ...(payload.expectedRemote !== undefined ? { expected_remote: payload.expectedRemote } : {}),
          ...(payload.planDigest !== undefined ? { plan_digest: payload.planDigest } : {}),
        },
      });
    },

    getAssetManifest(nodeId, revision) {
      const query = revision !== undefined ? `?revision=${encodeURIComponent(String(revision))}` : '';
      return request<ReadManifestResponse>(
        `/documents/${encodeURIComponent(nodeId)}/assets/manifest${query}`,
        { method: 'GET' },
      );
    },

    pinAssetManifest(nodeId, payload) {
      return request<PinManifestResponse>(
        `/documents/${encodeURIComponent(nodeId)}/assets/manifest`,
        {
          method: 'POST',
          headers: {
            'Idempotency-Key': payload.idempotencyKey,
          },
          body: {
            expected_revision: payload.expectedRevision,
            entries: payload.entries,
          },
        },
      );
    },

    listBacklinks(nodeId, params = {}) {
      const search = new URLSearchParams();
      if (params.limit !== undefined) search.set('limit', String(params.limit));
      if (params.offset !== undefined) search.set('offset', String(params.offset));
      if (params.cursor) search.set('cursor', params.cursor);
      const qs = search.toString();
      return request<ListBacklinksResponse>(
        `/documents/${encodeURIComponent(nodeId)}/backlinks${qs ? `?${qs}` : ''}`,
        { method: 'GET' },
      );
    },

    convertManaged(nodeId, payload = {}) {
      return request<ConvertManagedResponse>(
        `/documents/${encodeURIComponent(nodeId)}/convert-managed`,
        {
          method: 'POST',
          body: {
            confirmed: payload.confirmed === true,
            ...(payload.name !== undefined ? { name: payload.name } : {}),
            ...(payload.parentId !== undefined ? { parent_id: payload.parentId } : {}),
          },
        },
      );
    },
  };
}
