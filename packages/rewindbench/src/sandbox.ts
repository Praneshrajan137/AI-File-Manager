/**
 * sandbox.ts - Fail-closed containment for every destructive rewindbench operation.
 *
 * Invariants:
 *  - A sandbox root is always a realpath'd mkdtemp directory under the real OS temp dir.
 *  - A per-run sentinel file must match the runId before anything destructive happens.
 *  - Every path argument passed to a destructive command must resolve strictly inside the root.
 */

import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

export const SENTINEL = '.rewindbench-sandbox';

export class SandboxEscapeError extends Error {
  constructor(
    readonly candidate: string,
    readonly root: string
  ) {
    super(`rewindbench refused a path outside its sandbox: "${candidate}" (sandbox root: "${root}")`);
    this.name = 'SandboxEscapeError';
  }
}

export interface Sandbox {
  readonly root: string;
  readonly runId: string;
  /** Lexical containment check; returns the absolute path. */
  assertInside(candidate: string): string;
  /** Lexical + realpath-of-nearest-existing-ancestor containment check. */
  assertInsideReal(candidate: string): string;
}

/** Real (symlink- and 8.3-resolved) OS temp directory. */
export function realTmpDir(): string {
  return fs.realpathSync.native(os.tmpdir());
}

function isInsideOrEqual(root: string, candidateAbs: string): boolean {
  const rel = path.relative(root, candidateAbs);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Strict lexical containment: `candidate` (absolute or relative to root) must resolve
 * strictly inside `root` (the root itself is rejected).
 */
export function assertInside(root: string, candidate: string): string {
  const abs = path.resolve(root, candidate);
  const rel = path.relative(root, abs);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new SandboxEscapeError(candidate, root);
  }
  return abs;
}

/**
 * Lexical containment plus: the realpath of the nearest existing ancestor (or the path
 * itself) must also stay inside root, so links that point out of the sandbox are refused.
 */
export function assertInsideReal(root: string, candidate: string): string {
  const abs = assertInside(root, candidate);
  const realRoot = fs.realpathSync.native(root);
  let probe = abs;
  for (;;) {
    try {
      const real = fs.realpathSync.native(probe);
      if (!isInsideOrEqual(realRoot, real)) {
        throw new SandboxEscapeError(candidate, root);
      }
      return abs;
    } catch (error: unknown) {
      if (error instanceof SandboxEscapeError) throw error;
      const parent = path.dirname(probe);
      if (parent === probe) {
        throw new SandboxEscapeError(candidate, root);
      }
      probe = parent;
    }
  }
}

export async function createSandbox(runId: string): Promise<Sandbox> {
  if (!runId || /[\r\n]/.test(runId)) {
    throw new Error('createSandbox requires a non-empty single-line runId');
  }
  const tmpReal = realTmpDir();
  const created = await fsp.mkdtemp(path.join(tmpReal, 'rewindbench-'));
  const root = fs.realpathSync.native(created);
  assertInside(tmpReal, root);
  await fsp.writeFile(path.join(root, SENTINEL), runId, 'utf-8');
  return {
    root,
    runId,
    assertInside: (candidate: string): string => assertInside(root, candidate),
    assertInsideReal: (candidate: string): string => assertInsideReal(root, candidate),
  };
}

/** Throws unless `root` is inside the real temp dir AND its sentinel content equals runId. */
export function verifySandbox(root: string, runId: string): void {
  assertInside(realTmpDir(), root);
  let content: string;
  try {
    content = fs.readFileSync(path.join(root, SENTINEL), 'utf-8');
  } catch {
    throw new Error(`rewindbench sandbox sentinel missing at ${root}`);
  }
  if (content !== runId) {
    throw new Error(`rewindbench sandbox sentinel mismatch at ${root}`);
  }
}

export async function destroySandbox(root: string, runId: string): Promise<void> {
  verifySandbox(root, runId);
  await fsp.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
