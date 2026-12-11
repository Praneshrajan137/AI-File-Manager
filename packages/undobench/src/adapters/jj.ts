import * as path from 'path';
import { isAvailable, runCommand } from '../exec';
import { Availability, RestoreResult, SafetyNetAdapter, ToolCall, Workspace } from './types';

/**
 * Jujutsu (jj) operation-log technique: snapshot the working copy before the tool call
 * (`jj st`), then `jj op restore <op>` afterwards. Skipped when jj is not installed.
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
    return { ...w.env, JJ_USER: 'undobench', JJ_EMAIL: 'undobench@example.invalid' };
  }

  private async jj(w: Workspace, args: string[]): Promise<{ code: number | null; out: string; err: string }> {
    const r = await runCommand('jj', args, { cwd: w.ws, env: this.env(w) });
    return { code: r.code, out: r.stdout, err: r.spawnError ?? r.stderr };
  }

  async available(): Promise<Availability> {
    const r = await isAvailable('jj', ['--version']);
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

  async restore(w: Workspace): Promise<RestoreResult> {
    if (!this.opId) return { claimedSuccess: false, log: 'no operation recorded' };
    const r = await this.jj(w, ['op', 'restore', this.opId]);
    return { claimedSuccess: r.code === 0, log: `op restore=${r.code} ${r.err.trim()}`.slice(0, 2000) };
  }
}
