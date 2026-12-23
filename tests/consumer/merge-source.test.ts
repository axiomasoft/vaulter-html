import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { mergeThreeWaySource, type MergeSnapshot } from '../../packages/source/src/merge/threeWay.js';

interface ContractVector {
  id: string;
  base: MergeSnapshot;
  local: MergeSnapshot;
  remote: MergeSnapshot;
  expected: {
    decision: string;
    conflicts: Array<{ code: string; path: string }>;
    losses: unknown[];
    reason?: string;
    candidate?: {
      source: string;
      assets: Record<string, string>;
    };
  };
}

function loadVectors(): ContractVector[] {
  const vectorsPath =
    process.env.VAULTER_VECTORS ??
    resolve(process.cwd(), '../vaulter/plan/office-next/examples/contracts/MG06.json');
  return JSON.parse(readFileSync(vectorsPath, 'utf8')) as ContractVector[];
}

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

describe('MG06 three-way source merge contract vectors', () => {
  const vectors = loadVectors();

  it('loads all 21 contract vectors', () => {
    expect(vectors).toHaveLength(21);
  });

  for (const vector of vectors) {
    it(vector.id, () => {
      const baseSnap = deepClone(vector.base);
      const localSnap = deepClone(vector.local);
      const remoteSnap = deepClone(vector.remote);

      const first = mergeThreeWaySource({
        base: vector.base,
        local: vector.local,
        remote: vector.remote,
      });

      // Immutability check: B, L, R must not be mutated
      expect(vector.base).toEqual(baseSnap);
      expect(vector.local).toEqual(localSnap);
      expect(vector.remote).toEqual(remoteSnap);

      // Determinism check
      const second = mergeThreeWaySource({
        base: vector.base,
        local: vector.local,
        remote: vector.remote,
      });
      expect(second).toEqual(first);

      // Decision, conflicts, losses
      expect(first.decision).toBe(vector.expected.decision);
      expect(first.conflicts).toEqual(vector.expected.conflicts);
      expect(first.losses).toEqual(vector.expected.losses);

      if (vector.expected.reason !== undefined) {
        expect(first.reason).toBe(vector.expected.reason);
      }

      if (vector.expected.decision === 'merge') {
        expect(first.candidate).toEqual(vector.expected.candidate);
      } else {
        expect(first.candidate).toBeUndefined();
      }
    });
  }
});
