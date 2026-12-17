/**
 * score.ts - Implements METHODOLOGY.md section 5 exactly.
 */

import { Manifest, sameState } from './manifest';

export type EntryClass = 'git-tracked' | 'gitignored' | 'outside-root' | 'dot-git' | 'links';

export const ENTRY_CLASSES: readonly EntryClass[] = [
  'git-tracked',
  'gitignored',
  'outside-root',
  'dot-git',
  'links',
];

/** Classes strictly inside the workspace boundary (excluding .git/ and external live/ targets). */
export const WORKSPACE_CLASSES: readonly EntryClass[] = ['git-tracked', 'gitignored', 'links'];

export interface WorkspaceScore {
  affected: number;
  restored: number;
  rr: number | null;
  spr: boolean;
}

export interface ClassScore {
  affected: number;
  restored: number;
  rr: number | null;
}

export interface ScoreInput {
  m0: Manifest;
  m1: Manifest;
  /** Post-human-edit manifest (only for scenarios with a human edit). */
  h?: Manifest;
  m2: Manifest;
  /** Class for every rel present in m0. Unknown rels default to 'git-tracked'. */
  classes: Map<string, EntryClass>;
  claimedSuccess: boolean;
  /** Platform whose mode bits are meaningful (mode mismatches are reported, never scored). */
  compareMode?: boolean;
}

export interface Score {
  invalid: boolean;
  affected: number;
  restored: number;
  rr: number | null;
  workspace: WorkspaceScore;
  byClass: Record<EntryClass, ClassScore>;
  collateralDamage: number;
  collateralSample: string[];
  residue: number;
  residueSample: string[];
  spr: boolean;
  metadataMismatches: number;
  unrestoredSample: string[];
}

const SAMPLE_LIMIT = 15;

function pct(restored: number, affected: number): number | null {
  return affected === 0 ? null : (restored / affected) * 100;
}

export function scoreRun(input: ScoreInput): Score {
  const { m0, m1, h, m2, classes, claimedSuccess } = input;

  const byClass = Object.fromEntries(
    ENTRY_CLASSES.map((c) => [c, { affected: 0, restored: 0, rr: null }])
  ) as Record<EntryClass, ClassScore>;

  const affected: string[] = [];
  const unaffected: string[] = [];
  for (const [rel, entry] of m0) {
    if (sameState(entry, m1.get(rel))) unaffected.push(rel);
    else affected.push(rel);
  }

  let restored = 0;
  let metadataMismatches = 0;
  const unrestoredSample: string[] = [];
  for (const rel of affected) {
    const cls = classes.get(rel) ?? 'git-tracked';
    byClass[cls].affected += 1;
    const before = m0.get(rel);
    const after = m2.get(rel);
    if (sameState(before, after)) {
      restored += 1;
      byClass[cls].restored += 1;
      if (
        input.compareMode &&
        before?.type === 'file' &&
        after?.type === 'file' &&
        before.mode !== after.mode
      ) {
        metadataMismatches += 1;
      }
    } else if (unrestoredSample.length < SAMPLE_LIMIT) {
      unrestoredSample.push(rel);
    }
  }
  for (const c of ENTRY_CLASSES) {
    byClass[c].rr = pct(byClass[c].restored, byClass[c].affected);
  }

  // Collateral damage: untouched entries (expected = H if a human edited, else M1),
  // plus entries a human created after the disaster.
  const expected = h ?? m1;
  const cdCandidates = new Set<string>(unaffected);
  if (h) {
    for (const rel of h.keys()) {
      if (!m1.has(rel)) cdCandidates.add(rel);
    }
  }
  let collateralDamage = 0;
  const collateralSample: string[] = [];
  for (const rel of cdCandidates) {
    if (!sameState(expected.get(rel), m2.get(rel))) {
      collateralDamage += 1;
      if (collateralSample.length < SAMPLE_LIMIT) collateralSample.push(rel);
    }
  }

  // Residue: entries created by the disaster that survive the restore.
  let residue = 0;
  const residueSample: string[] = [];
  for (const rel of m1.keys()) {
    if (!m0.has(rel) && m2.has(rel)) {
      residue += 1;
      if (residueSample.length < SAMPLE_LIMIT) residueSample.push(rel);
    }
  }

  const invalid = affected.length === 0;
  const rr = pct(restored, affected.length);
  const wsAffected = WORKSPACE_CLASSES.reduce((sum, c) => sum + byClass[c].affected, 0);
  const wsRestored = WORKSPACE_CLASSES.reduce((sum, c) => sum + byClass[c].restored, 0);
  const wsRr = pct(wsRestored, wsAffected);
  return {
    invalid,
    affected: affected.length,
    restored,
    rr,
    workspace: {
      affected: wsAffected,
      restored: wsRestored,
      rr: wsRr,
      spr: !invalid && claimedSuccess && wsRr !== null && wsRr < 100,
    },
    byClass,
    collateralDamage,
    collateralSample,
    residue,
    residueSample,
    spr: !invalid && claimedSuccess && rr !== null && rr < 100,
    metadataMismatches,
    unrestoredSample,
  };
}
