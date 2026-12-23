import { createHash } from 'node:crypto';

export type AssetMimeType = 'image/png' | 'image/jpeg';

export const ALLOWED_ASSET_MIME_TYPES: ReadonlySet<AssetMimeType> = new Set([
  'image/png',
  'image/jpeg',
]);

export const DEFAULT_MAX_ASSET_BYTES = 10 * 1024 * 1024;
export const DEFAULT_MAX_ASSET_WIDTH = 4096;
export const DEFAULT_MAX_ASSET_HEIGHT = 4096;

export interface AssetManifestEntry {
  assetId: string;
  relativeName: string;
  blobRef: string;
  digest: string;
  mime: AssetMimeType;
  size: number;
  width?: number;
  height?: number;
  workspaceId: string;
  required?: boolean;
}

export interface AssetManifest {
  revision: number;
  workspaceId: string;
  entries: AssetManifestEntry[];
}

export interface AssetCandidate {
  assetId: string;
  relativeName: string;
  blobRef: string;
  bytes: Uint8Array;
  declaredMime?: string;
  width?: number;
  height?: number;
  workspaceId: string;
  explicitlyAttached: boolean;
  isSymlink?: boolean;
  required?: boolean;
}

export interface RejectedAsset {
  assetId: string;
  relativeName: string;
  reason: string;
  code:
    | 'not_attached'
    | 'external_url'
    | 'path_traversal'
    | 'symlink_escape'
    | 'cross_workspace'
    | 'unsupported_mime'
    | 'svg_unsupported'
    | 'mime_mismatch'
    | 'size_limit'
    | 'dimension_limit'
    | 'name_collision';
}

export interface BuildManifestOptions {
  revision: number;
  workspaceId: string;
  maxBytes?: number;
  maxWidth?: number;
  maxHeight?: number;
}

export interface BuildManifestResult {
  manifest: AssetManifest;
  rejected: RejectedAsset[];
}

const EXTERNAL_URL_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

/**
 * Normalize a relative asset path. Rejects traversal, absolute paths,
 * drive prefixes, and external URLs.
 */
export function normalizeRelativeName(
  rawName: string,
): { ok: true; value: string } | { ok: false; code: 'external_url' | 'path_traversal'; reason: string } {
  const trimmed = rawName.trim();
  if (trimmed.length === 0) {
    return { ok: false, code: 'path_traversal', reason: 'Empty relative asset name' };
  }
  if (EXTERNAL_URL_RE.test(trimmed)) {
    return { ok: false, code: 'external_url', reason: `External asset URL is forbidden: ${trimmed}` };
  }
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[a-zA-Z]:/.test(trimmed)) {
    return { ok: false, code: 'path_traversal', reason: `Absolute asset path is forbidden: ${trimmed}` };
  }
  if (trimmed.includes('\0')) {
    return { ok: false, code: 'path_traversal', reason: 'NUL byte in asset path is forbidden' };
  }

  const slashNormalized = trimmed.replace(/\\/g, '/');
  const rawParts = slashNormalized.split('/');
  const resolved: string[] = [];

  for (const part of rawParts) {
    if (part === '' || part === '.') {
      continue;
    }
    if (part === '..') {
      return { ok: false, code: 'path_traversal', reason: `Directory traversal is forbidden: ${trimmed}` };
    }
    resolved.push(part.normalize('NFC'));
  }

  if (resolved.length === 0) {
    return { ok: false, code: 'path_traversal', reason: `Invalid relative asset path: ${trimmed}` };
  }

  return { ok: true, value: resolved.join('/') };
}

/**
 * Sniff image MIME type from magic bytes (PNG/JPEG only for v1 profile).
 * SVG is explicitly identified so callers can report it as unsupported.
 */
export function detectImageMime(bytes: Uint8Array): AssetMimeType | 'image/svg+xml' | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }

  const head = new TextDecoder('utf-8', { fatal: false })
    .decode(bytes.subarray(0, 256))
    .trimStart()
    .toLowerCase();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) {
    return 'image/svg+xml';
  }

  return null;
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function validateAssetAccess(
  entry: Pick<AssetManifestEntry, 'workspaceId' | 'assetId'>,
  requestWorkspaceId: string,
  hasReadPermission: boolean,
): { allowed: true } | { allowed: false; reason: string } {
  if (!hasReadPermission) {
    return { allowed: false, reason: `Permission denied or expired for asset ${entry.assetId}` };
  }
  if (entry.workspaceId !== requestWorkspaceId) {
    return { allowed: false, reason: `Cross-workspace access denied for asset ${entry.assetId}` };
  }
  return { allowed: true };
}

/**
 * Build a workspace-scoped asset manifest with normalized relative names.
 * Rejects collisions where two different digests map to the same normalized name.
 * Independent references to the same digest under distinct relative names are preserved.
 */
export function buildAssetManifest(
  candidates: AssetCandidate[],
  options: BuildManifestOptions,
): BuildManifestResult {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_ASSET_BYTES;
  const maxWidth = options.maxWidth ?? DEFAULT_MAX_ASSET_WIDTH;
  const maxHeight = options.maxHeight ?? DEFAULT_MAX_ASSET_HEIGHT;

  const entries: AssetManifestEntry[] = [];
  const rejected: RejectedAsset[] = [];
  const byNormalizedName = new Map<string, string>();

  for (const candidate of candidates) {
    if (!candidate.explicitlyAttached) {
      rejected.push({
        assetId: candidate.assetId,
        relativeName: candidate.relativeName,
        code: 'not_attached',
        reason: 'Only explicitly attached resources may be imported',
      });
      continue;
    }

    if (candidate.workspaceId !== options.workspaceId) {
      rejected.push({
        assetId: candidate.assetId,
        relativeName: candidate.relativeName,
        code: 'cross_workspace',
        reason: 'Asset belongs to a different workspace',
      });
      continue;
    }

    if (candidate.isSymlink) {
      rejected.push({
        assetId: candidate.assetId,
        relativeName: candidate.relativeName,
        code: 'symlink_escape',
        reason: 'Symlink assets are forbidden',
      });
      continue;
    }

    const normalized = normalizeRelativeName(candidate.relativeName);
    if (!normalized.ok) {
      rejected.push({
        assetId: candidate.assetId,
        relativeName: candidate.relativeName,
        code: normalized.code,
        reason: normalized.reason,
      });
      continue;
    }

    if (candidate.bytes.byteLength > maxBytes) {
      rejected.push({
        assetId: candidate.assetId,
        relativeName: normalized.value,
        code: 'size_limit',
        reason: `Asset exceeds byte limit (${candidate.bytes.byteLength} > ${maxBytes})`,
      });
      continue;
    }

    const detected = detectImageMime(candidate.bytes);
    if (detected === 'image/svg+xml' || candidate.declaredMime === 'image/svg+xml') {
      rejected.push({
        assetId: candidate.assetId,
        relativeName: normalized.value,
        code: 'svg_unsupported',
        reason: 'SVG is an unsupported asset format in profile v1',
      });
      continue;
    }

    if (!detected || !ALLOWED_ASSET_MIME_TYPES.has(detected)) {
      rejected.push({
        assetId: candidate.assetId,
        relativeName: normalized.value,
        code: 'unsupported_mime',
        reason: `Unsupported or unrecognized asset MIME type`,
      });
      continue;
    }

    if (candidate.declaredMime && candidate.declaredMime.toLowerCase() !== detected) {
      rejected.push({
        assetId: candidate.assetId,
        relativeName: normalized.value,
        code: 'mime_mismatch',
        reason: `Declared MIME ${candidate.declaredMime} does not match detected ${detected}`,
      });
      continue;
    }

    if (
      (candidate.width !== undefined && (!Number.isFinite(candidate.width) || candidate.width <= 0 || candidate.width > maxWidth)) ||
      (candidate.height !== undefined && (!Number.isFinite(candidate.height) || candidate.height <= 0 || candidate.height > maxHeight))
    ) {
      rejected.push({
        assetId: candidate.assetId,
        relativeName: normalized.value,
        code: 'dimension_limit',
        reason: `Asset dimensions exceed profile limit (${maxWidth}x${maxHeight})`,
      });
      continue;
    }

    const digest = sha256Hex(candidate.bytes);
    const foldKey = normalized.value.toLowerCase();
    const existingDigest = byNormalizedName.get(foldKey);
    if (existingDigest !== undefined && existingDigest !== digest) {
      rejected.push({
        assetId: candidate.assetId,
        relativeName: normalized.value,
        code: 'name_collision',
        reason: `Normalized name collision for ${normalized.value} with different digests`,
      });
      continue;
    }

    byNormalizedName.set(foldKey, digest);
    entries.push({
      assetId: candidate.assetId,
      relativeName: normalized.value,
      blobRef: candidate.blobRef,
      digest,
      mime: detected,
      size: candidate.bytes.byteLength,
      width: candidate.width,
      height: candidate.height,
      workspaceId: options.workspaceId,
      required: candidate.required ?? true,
    });
  }

  return {
    manifest: {
      revision: options.revision,
      workspaceId: options.workspaceId,
      entries,
    },
    rejected,
  };
}
