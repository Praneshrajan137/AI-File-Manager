import { ChildProcess } from 'child_process';
import * as path from 'path';
import { isAvailable, runCommand } from '../exec';
import { Availability, RestoreHooks, RestoreResult, SafetyNetAdapter, ToolCall, Workspace } from './types';

function jjBin(): string {
  return process.env.REWINDBENCH_JJ_BIN?.trim() || process.env.UNDOBENCH_JJ_BIN?.trim() || 'jj';
}

/**
 * Jujutsu (jj) operation-log technique: snapshot the working copy before the tool call
 * (`jj st`), then `jj op restore <op>` afterwards.
 */
export class JjAdapter implements SafetyNetAdapter {
  readonly id = 'jj';
  readonly label = 'jj op log / op restore';
  private opId: string | null = null;

  storeDir(w: Workspace): string {
    return path.join(w.ws, '.jj');
  }

  manifestExclude(rel: string): boolean {
    return rel === 'workspace/.jj' || rel.startsWith('workspace/.jj/');
  }

  private env(w: Workspace): NodeJS.ProcessEnv {
    return { ...w.env, JJ_USER: 'rewindbench', JJ_EMAIL: 'rewindbench@example.invalid' };
  }

  private async jj(
    w: Workspace,
    args: string[],
    opts?: { detached?: boolean; onSpawn?: (c: ChildProcess) => void }
  ): Promise<{ code: number | null; signal: NodeJS.Signals | null; out: string; err: string }> {
    const r = await runCommand(jjBin(), args, {
      cwd: w.ws,
      env: this.env(w),
      detached: opts?.detached,
      onSpawn: opts?.onSpawn,
    });
    return { code: r.code, signal: r.signal, out: r.stdout, err: r.spawnError ?? r.stderr };
  }

  async available(): Promise<Availability> {
    const r = await isAvailable(jjBin(), ['--version']);
    return r ? { ok: true, version: r.stdout.trim() } : { ok: false, reason: 'jj not installed' };
  }

  async setup(w: Workspace): Promise<void> {
    const r = await this.jj(w, ['git', 'init', '--colocate']);
    if (r.code !== 0) throw new Error(`jj git init --colocate failed: ${r.err.trim()}`);
  }

  async preTool(w: Workspace, _call: ToolCall): Promise<void> {
    const st = await this.jj(w, ['st']);
    if (st.code !== 0) throw new Error(`jj st failed: ${st.err.trim()}`);
    const op = await this.jj(w, ['op', 'log', '--no-graph', '--limit', '1', '-T', 'id']);
    if (op.code !== 0 || !op.out.trim()) throw new Error(`jj op log failed: ${op.err.trim()}`);
    this.opId = op.out.trim();
  }

  async postTool(): Promise<void> {}

  async restore(w: Workspace, hooks?: RestoreHooks): Promise<RestoreResult> {
    if (!this.opId) return { claimedSuccess: false, log: 'no operation recorded' };
    const r = await this.jj(w, ['op', 'restore', this.opId], {
      detached: process.platform !== 'win32',
      onSpawn: hooks?.onProcessSpawn,
    });
    return {
      claimedSuccess: r.code === 0,
      log: `op restore=${r.code} (${r.signal ?? 'no-sig'}) ${r.err.trim()}`.slice(0, 2000),
    };
  }
}
