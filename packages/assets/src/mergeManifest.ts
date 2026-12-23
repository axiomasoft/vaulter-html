export interface AssetConflict {
  code: 'asset_diverged';
  path: string;
}

export type AssetMergeResult =
  | {
      ok: true;
      assets: Record<string, string>;
      changedFromRemote: boolean;
    }
  | {
      ok: false;
      decision: 'blocked';
      reason: 'missing_asset';
      conflicts: [];
      losses: [];
    }
  | {
      ok: false;
      decision: 'conflict';
      reason: 'asset_diverged';
      conflicts: AssetConflict[];
      losses: [];
    };

/**
 * Three-way merge of an asset manifest map (relative name -> opaque object id / digest).
 * Never mutates the input maps.
 */
export function mergeAssetManifest(
  base: Readonly<Record<string, string>>,
  local: Readonly<Record<string, string>>,
  remote: Readonly<Record<string, string>>,
): AssetMergeResult {
  const keys = Array.from(
    new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)]),
  ).sort();

  const merged: Record<string, string> = {};
  const conflicts: AssetConflict[] = [];
  let changedFromRemote = false;

  for (const key of keys) {
    const hasBase = Object.prototype.hasOwnProperty.call(base, key);
    const hasLocal = Object.prototype.hasOwnProperty.call(local, key);
    const hasRemote = Object.prototype.hasOwnProperty.call(remote, key);

    // If an asset existed in base and is missing in one of the branches, block.
    if (hasBase && (!hasLocal || !hasRemote)) {
      return {
        ok: false,
        decision: 'blocked',
        reason: 'missing_asset',
        conflicts: [],
        losses: [],
      };
    }

    const b = hasBase ? base[key] : undefined;
    const l = hasLocal ? local[key] : undefined;
    const r = hasRemote ? remote[key] : undefined;

    if (l === r || l === b) {
      if (r !== undefined) {
        merged[key] = r;
      }
    } else if (r === b) {
      if (l !== undefined) {
        merged[key] = l;
      }
      changedFromRemote = true;
    } else {
      conflicts.push({
        code: 'asset_diverged',
        path: `/assets/${key}`,
      });
    }
  }

  if (conflicts.length > 0) {
    return {
      ok: false,
      decision: 'conflict',
      reason: conflicts[0].code,
      conflicts,
      losses: [],
    };
  }

  return {
    ok: true,
    assets: merged,
    changedFromRemote,
  };
}
