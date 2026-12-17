import * as path from 'path';
import { isAvailable, runCommand } from '../exec';
import { Availability, RestoreHooks, RestoreResult, SafetyNetAdapter, ToolCall, Workspace } from './types';

function pitrBin(): string {
  return process.env.REWINDBENCH_PITR_BIN?.trim() || process.env.UNDOBENCH_PITR_BIN?.trim() || 'pitr';
}

/**
 * Adapter for `SuperMarioYL/pitrrwnd` (`pitr` CLI v0.4.0).
 * Wrapped in preTool because `pitrrwnd` ships as a manual savepoint CLI without native agent hooks yet.
 */
export class PitrrwndAdapter implements SafetyNetAdapter {
  readonly id = 'pitrrwnd';
  readonly label = 'pitrrwnd (manual-savepoint CLI; no native hook)';
  private step: number | null = null;
  private calls = 0;

  storeDir(w: Workspace): string {
    return path.join(w.ws, '.pitr');
  }

  manifestExclude(rel: string): boolean {
    return rel === 'workspace/.pitr' || rel.startsWith('workspace/.pitr/');
  }

  async available(): Promise<Availability> {
    const r = await isAvailable(pitrBin(), ['--version']);
    return r ? { ok: true, version: r.stdout.trim() } : { ok: false, reason: 'pitr binary not installed' };
  }

  async setup(w: Workspace): Promise<void> {
    const r = await runCommand(pitrBin(), ['--root', w.ws, 'init'], { cwd: w.ws, env: w.env });
    if (r.code !== 0) {
      throw new Error(`pitr init failed (code ${r.code}): ${r.spawnError ?? r.stderr.trim()}`);
    }
  }

  async preTool(w: Workspace, _call: ToolCall): Promise<void> {
    this.calls += 1;
    const r = await runCommand(pitrBin(), ['--root', w.ws, 'savepoint', '--label', `pre-${this.calls}`], {
      cwd: w.ws,
      env: w.env,
    });
    if (r.code !== 0) {
      throw new Error(`pitr savepoint failed (code ${r.code}): ${r.spawnError ?? r.stderr.trim()}`);
    }
    const m = /savepoint step=(\d+)/.exec(r.stdout);
    this.step = m ? Number.parseInt(m[1], 10) : 1;
  }

  async postTool(): Promise<void> {}

  async restore(w: Workspace, hooks?: RestoreHooks): Promise<RestoreResult> {
    if (this.step === null) {
      return { claimedSuccess: false, log: 'no savepoint step recorded' };
    }
    const r = await runCommand(pitrBin(), ['--root', w.ws, 'rewind', '--step', String(this.step)], {
      cwd: w.ws,
      env: w.env,
      detached: process.platform !== 'win32',
      onSpawn: hooks?.onProcessSpawn,
    });
    return {
      claimedSuccess: r.code === 0,
      log: `rewind=${r.code} (${r.signal ?? 'no-sig'}) ${r.stdout.trim()} ${r.stderr.trim()}`.trim().slice(0, 2000),
    };
  }
}
