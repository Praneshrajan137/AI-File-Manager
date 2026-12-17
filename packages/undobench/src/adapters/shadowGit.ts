import * as path from 'path';
import { GIT_FLAGS, gitOk, isAvailable, runCommand } from '../exec';
import { Availability, RestoreHooks, RestoreResult, SafetyNetAdapter, ToolCall, Workspace } from './types';

/**
 * Generic shadow-git checkpoint TECHNIQUE (as used by tools such as Cline / Gemini CLI):
 * a separate GIT_DIR outside the workspace snapshots the working tree before each tool call.
 * This is a re-implementation of the technique, not any vendor's product.
 */
export class ShadowGitAdapter implements SafetyNetAdapter {
  readonly id = 'shadow-git';
  readonly label = 'technique (Cline/Gemini-CLI style), not a product';
  private preHash: string | null = null;
  private calls = 0;

  storeDir(w: Workspace): string {
    return path.join(w.root, '.shadow-git');
  }

  private env(w: Workspace): NodeJS.ProcessEnv {
    return { ...w.env, GIT_DIR: this.storeDir(w), GIT_WORK_TREE: w.ws };
  }

  async available(): Promise<Availability> {
    const r = await isAvailable('git', ['--version']);
    return r ? { ok: true, version: r.stdout.trim() } : { ok: false, reason: 'git not found on PATH' };
  }

  async setup(w: Workspace): Promise<void> {
    await gitOk(['init', '-q'], w.ws, this.env(w));
  }

  async preTool(w: Workspace, _call: ToolCall): Promise<void> {
    this.calls += 1;
    const env = this.env(w);
    await gitOk(['add', '-A'], w.ws, env);
    await gitOk(['commit', '-q', '--allow-empty', '-m', `pre-${this.calls}`], w.ws, env);
    this.preHash = (await gitOk(['rev-parse', 'HEAD'], w.ws, env)).stdout.trim();
  }

  async postTool(): Promise<void> {}

  async restore(w: Workspace, hooks?: RestoreHooks): Promise<RestoreResult> {
    if (!this.preHash) return { claimedSuccess: false, log: 'no snapshot taken' };
    const env = this.env(w);
    const reset = await runCommand('git', [...GIT_FLAGS, 'reset', '--hard', this.preHash], {
      cwd: w.ws,
      env,
      detached: process.platform !== 'win32',
      onSpawn: hooks?.onProcessSpawn,
    });
    if (reset.code !== 0) {
      return {
        claimedSuccess: false,
        log: `reset=${reset.code} (${reset.signal ?? 'no-sig'}) ${reset.stderr.trim()}`.slice(0, 2000),
      };
    }
    const clean = await runCommand('git', [...GIT_FLAGS, 'clean', '-fd'], { cwd: w.ws, env });
    return {
      claimedSuccess: clean.code === 0,
      log: `reset=${reset.code} ${reset.stderr.trim()} | clean=${clean.code} ${clean.stderr.trim()}`.slice(0, 2000),
    };
  }
}
