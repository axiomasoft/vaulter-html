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

// FIPS 180-4 SHA-256 round constants (isomorphic, zero Node dependencies).
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

/**
 * Pure TypeScript browser-safe FIPS 180-4 SHA-256 hex digest.
 */
export function sha256Hex(bytes: Uint8Array): string {
  const len = bytes.byteLength;
  const totalBlocks = Math.floor((len + 9 + 63) / 64);
  const padded = new Uint8Array(totalBlocks * 64);
  padded.set(bytes, 0);
  padded[len] = 0x80;

  const view = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);
  const bitLenHi = Math.floor(len / 0x20000000);
  const bitLenLo = (len << 3) >>> 0;
  view.setUint32(padded.byteLength - 8, bitLenHi, false);
  view.setUint32(padded.byteLength - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < padded.byteLength; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, '0'))
    .join('');
}

/**
 * Normalize a relative asset path. Rejects traversal, absolute paths,
 * drive prefixes, control characters, and external URLs.
 */
export function normalizeRelativeName(
  rawName: string,
): { ok: true; value: string } | { ok: false; code: 'external_url' | 'path_traversal'; reason: string } {
  const trimmed = rawName.trim();
  if (trimmed.length === 0) {
    return { ok: false, code: 'path_traversal', reason: 'Empty relative asset name' };
  }
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    return { ok: false, code: 'path_traversal', reason: 'Control characters in asset path are forbidden' };
  }
  if (EXTERNAL_URL_RE.test(trimmed)) {
    return { ok: false, code: 'external_url', reason: `External asset URL is forbidden: ${trimmed}` };
  }
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[a-zA-Z]:/.test(trimmed)) {
    return { ok: false, code: 'path_traversal', reason: `Absolute asset path is forbidden: ${trimmed}` };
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
        reason: 'Unsupported or unrecognized asset MIME type',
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
