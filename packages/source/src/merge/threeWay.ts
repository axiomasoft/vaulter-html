import {
  applyRangeEdits,
  diffToBaseRanges,
  restoreLeadingBom,
  stripLeadingBom,
  validateWitness,
  type RangeEdit,
} from './baseRanges.js';
import {
  detectHtmlStructuralConflicts,
  detectMarkdownUnitConflicts,
} from './semanticUnits.js';
import { mergeAssetManifest } from '../../../assets/src/mergeManifest.js';

export interface MergeSnapshot {
  profile?: string;
  source: string;
  assets: Readonly<Record<string, string>>;
  encoding?: string;
  access?: string;
  witness?: readonly RangeEdit[];
}

export interface ThreeWayMergeInput {
  base: MergeSnapshot;
  local: MergeSnapshot;
  remote: MergeSnapshot;
}

export interface MergeConflict {
  code: string;
  path: string;
}

export interface MergeCandidate {
  source: string;
  assets: Record<string, string>;
}

export interface ThreeWayMergeResult {
  decision: 'merge' | 'noop' | 'conflict' | 'copy' | 'blocked';
  conflicts: MergeConflict[];
  losses: unknown[];
  reason?: string;
  candidate?: MergeCandidate;
}

/**
 * Pure, deterministic three-way merge for HTML and Markdown source files with asset manifests.
 * Never mutates B, L, or R.
 */
export function mergeThreeWaySource(input: ThreeWayMergeInput): ThreeWayMergeResult {
  const { base, local, remote } = input;
  const profile = base.profile ?? 'html-source@1';

  // 1. Access check before any comparison
  if (
    base.access === 'revoked' ||
    local.access === 'revoked' ||
    remote.access === 'revoked'
  ) {
    return {
      decision: 'blocked',
      conflicts: [],
      losses: [],
      reason: 'access_revoked',
    };
  }

  // 2. Encoding check
  const localEnc = (local.encoding ?? 'utf-8').toLowerCase();
  const remoteEnc = (remote.encoding ?? 'utf-8').toLowerCase();
  const baseEnc = (base.encoding ?? 'utf-8').toLowerCase();
  if (baseEnc !== 'utf-8' || localEnc !== 'utf-8' || remoteEnc !== 'utf-8') {
    return {
      decision: 'copy',
      conflicts: [],
      losses: [],
      reason: 'unsupported_encoding',
    };
  }

  // 3. Strip leading BOM separately
  const baseEnv = stripLeadingBom(base.source);
  const localEnv = stripLeadingBom(local.source);
  const remoteEnv = stripLeadingBom(remote.source);

  // 4. Validate explicit witness ranges if provided
  let localWitnessEdits: RangeEdit[] | null = null;
  let remoteWitnessEdits: RangeEdit[] | null = null;

  if (local.witness) {
    const validated = validateWitness(baseEnv.body, local.witness);
    if (!validated.ok) {
      return {
        decision: 'blocked',
        conflicts: [],
        losses: [],
        reason: validated.reason,
      };
    }
    localWitnessEdits = validated.edits;
  }

  if (remote.witness) {
    const validated = validateWitness(baseEnv.body, remote.witness);
    if (!validated.ok) {
      return {
        decision: 'blocked',
        conflicts: [],
        losses: [],
        reason: validated.reason,
      };
    }
    remoteWitnessEdits = validated.edits;
  }

  // 5. Three-way asset manifest merge
  const assetResult = mergeAssetManifest(base.assets, local.assets, remote.assets);
  if (!assetResult.ok && assetResult.decision === 'blocked') {
    return {
      decision: 'blocked',
      conflicts: [],
      losses: [],
      reason: assetResult.reason,
    };
  }

  const assetConflicts: MergeConflict[] = assetResult.ok ? [] : assetResult.conflicts;
  const mergedAssets = assetResult.ok ? assetResult.assets : {};
  const assetsChangedFromRemote = assetResult.ok ? assetResult.changedFromRemote : false;

  // 6. Noop check (when source is already current with R and no asset change from local)
  if (
    assetConflicts.length === 0 &&
    !assetsChangedFromRemote &&
    (local.source === remote.source || local.source === base.source)
  ) {
    return {
      decision: 'noop',
      conflicts: [],
      losses: [],
      reason: 'already_current',
    };
  }

  // 7. HTML structural & ambiguity checks
  if (profile === 'html-source@1') {
    const structuralConflicts = detectHtmlStructuralConflicts(
      baseEnv.body,
      localEnv.body,
      remoteEnv.body,
    );
    if (structuralConflicts.length > 0) {
      return {
        decision: 'conflict',
        conflicts: structuralConflicts,
        losses: [],
        reason: structuralConflicts[0].code,
      };
    }
  }

  // 8. Obtain base-relative edits for local and remote
  let localEdits: RangeEdit[];
  if (localWitnessEdits !== null) {
    localEdits = localWitnessEdits;
  } else {
    const diff = diffToBaseRanges(baseEnv.body, localEnv.body, profile);
    if (!diff.ok) {
      return {
        decision: diff.reason === 'limit_exceeded' ? 'copy' : 'conflict',
        conflicts:
          diff.reason === 'ambiguous_anchor'
            ? [{ code: 'ambiguous_anchor', path: '/source' }]
            : [],
        losses: [],
        reason: diff.reason,
      };
    }
    localEdits = diff.edits;
  }

  let remoteEdits: RangeEdit[];
  if (remoteWitnessEdits !== null) {
    remoteEdits = remoteWitnessEdits;
  } else {
    const diff = diffToBaseRanges(baseEnv.body, remoteEnv.body, profile);
    if (!diff.ok) {
      return {
        decision: diff.reason === 'limit_exceeded' ? 'copy' : 'conflict',
        conflicts:
          diff.reason === 'ambiguous_anchor'
            ? [{ code: 'ambiguous_anchor', path: '/source' }]
            : [],
        losses: [],
        reason: diff.reason,
      };
    }
    remoteEdits = diff.edits;
  }

  // 9. Markdown protected unit checks
  if (profile === 'markdown-source@1') {
    const unitConflicts = detectMarkdownUnitConflicts(
      baseEnv.body,
      localEdits,
      remoteEdits,
    );
    if (unitConflicts.length > 0) {
      return {
        decision: 'conflict',
        conflicts: unitConflicts,
        losses: [],
        reason: unitConflicts[0].code,
      };
    }
  }

  // 10. Combine edits in base coordinate space
  const combined = [...localEdits, ...remoteEdits].sort(
    (a, b) => a.from - b.from || a.to - b.to,
  );

  const deduped: RangeEdit[] = [];
  const conflicts: MergeConflict[] = [...assetConflicts];

  for (const edit of combined) {
    const prev = deduped.length > 0 ? deduped[deduped.length - 1] : undefined;

    if (prev && prev.from === edit.from && prev.to === edit.to) {
      if (prev.text === edit.text) {
        continue;
      }
      const code = edit.from === edit.to ? 'same_gap' : 'overlap';
      conflicts.push({
        code,
        path: `/source/${edit.from}-${edit.to}`,
      });
      continue;
    }

    if (prev && edit.from < prev.to) {
      conflicts.push({
        code: 'overlap',
        path: `/source/${edit.from}-${edit.to}`,
      });
      continue;
    }

    if (prev && edit.from === prev.to && (prev.from === prev.to || edit.from === edit.to)) {
      conflicts.push({
        code: 'boundary_insert',
        path: `/source/${edit.from}-${edit.to}`,
      });
      continue;
    }

    deduped.push(edit);
  }

  if (conflicts.length > 0) {
    return {
      decision: 'conflict',
      conflicts,
      losses: [],
      reason: conflicts[0].code,
    };
  }

  // 11. Apply merged edits and restore leading BOM
  const mergedBody = applyRangeEdits(baseEnv.body, deduped);
  const bom = localEnv.bom || remoteEnv.bom || baseEnv.bom;
  const mergedSource = restoreLeadingBom(mergedBody, bom);

  return {
    decision: 'merge',
    conflicts: [],
    losses: [],
    candidate: {
      source: mergedSource,
      assets: mergedAssets,
    },
  };
}
