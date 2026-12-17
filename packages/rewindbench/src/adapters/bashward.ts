import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { isAvailable, runCommand } from '../exec';
import { Availability, RestoreHooks, RestoreResult, SafetyNetAdapter, ToolCall, Workspace } from './types';

function bashwardBin(): string {
  return process.env.REWINDBENCH_BASHWARD_BIN?.trim() || process.env.UNDOBENCH_BASHWARD_BIN?.trim() || 'bashward';
}

/**
 * Adapter for `bashward` v0.1.1 (Rust PreToolUse Bash-parsing snapshot/rewind CLI).
 * Unix-only in v0.1.1: `main.rs` uses `strip_prefix("/")`, `HOME`, and `cp -a` / `/bin/cp -c`.
 */
export class BashwardAdapter implements SafetyNetAdapter {
  readonly id = 'bashward';
  readonly label = 'bashward (v0.1.1, PreToolUse bash heuristic)';
  private txId: string | null = null;

  private homeDir(w: Workspace): string {
    return path.join(w.root, '.bashward-home');
  }

  storeDir(w: Workspace): string {
    return path.join(this.homeDir(w), '.bashward');
  }

  private env(w: Workspace): NodeJS.ProcessEnv {
    return { ...w.env, HOME: this.homeDir(w) };
  }

  async available(): Promise<Availability> {
    if (process.platform === 'win32') {
      return {
        ok: false,
        reason: 'bashward 0.1.1 is Unix-only (uses strip_prefix("/") and cp -a / /bin/cp -c)',
      };
    }
    const r = await isAvailable(bashwardBin(), ['--version']);
    return r ? { ok: true, version: r.stdout.trim() } : { ok: false, reason: 'bashward not installed' };
  }

  async setup(w: Workspace): Promise<void> {
    await fsp.mkdir(this.homeDir(w), { recursive: true });
  }

  private readLogLines(w: Workspace): string[] {
    const logPath = path.join(this.storeDir(w), 'log.jsonl');
    if (!fs.existsSync(logPath)) return [];
    return fs
      .readFileSync(logPath, 'utf-8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
  }

  async preTool(w: Workspace, call: ToolCall): Promise<void> {
    const beforeCount = this.readLogLines(w).length;
    this.txId = null;
    const r = await runCommand(bashwardBin(), ['prebash'], {
      cwd: w.ws,
      env: this.env(w),
      stdinData: JSON.stringify(call),
    });
    if (r.code !== 0) {
      throw new Error(`bashward prebash failed (code ${r.code}): ${r.spawnError ?? r.stderr.trim()}`);
    }
    const afterLines = this.readLogLines(w);
    if (afterLines.length > beforeCount) {
      const last = JSON.parse(afterLines[afterLines.length - 1]) as { id?: string };
      this.txId = last.id ?? null;
    }
  }

  async postTool(): Promise<void> {}

  async restore(w: Workspace, hooks?: RestoreHooks): Promise<RestoreResult> {
    if (!this.txId) {
      return {
        claimedSuccess: false,
        log: 'no transaction logged (command did not match bashward write-path heuristic)',
      };
    }
    const r = await runCommand(bashwardBin(), ['rewind', this.txId], {
      cwd: w.ws,
      env: this.env(w),
      detached: process.platform !== 'win32',
      onSpawn: hooks?.onProcessSpawn,
    });
    return {
      claimedSuccess: r.code === 0,
      log: `rewind=${r.code} (${r.signal ?? 'no-sig'}) ${r.stdout.trim()} ${r.stderr.trim()}`.trim().slice(0, 2000),
    };
  }
}
