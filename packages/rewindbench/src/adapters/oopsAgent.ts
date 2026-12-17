import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { isAvailable, runCommand } from '../exec';
import { Availability, RestoreHooks, RestoreResult, SafetyNetAdapter, ToolCall, Workspace } from './types';

function resolveOopsScript(): string | null {
  const fromEnv = process.env.REWINDBENCH_OOPS_SCRIPT?.trim() || process.env.UNDOBENCH_OOPS_SCRIPT?.trim();
  if (fromEnv) return fs.existsSync(fromEnv) ? path.resolve(fromEnv) : null;
  const candidate = path.resolve(__dirname, '..', '..', '..', '..', '..', 'oops-agent', 'scripts', 'oops.js');
  return fs.existsSync(candidate) ? candidate : null;
}

/**
 * Adapter for `theturuk/oops-agent` (Claude Code PreToolUse/PostToolUse hook plugin).
 * Isolates OOPS_HOME inside the sandbox so host `~/.oops-agent` is never touched.
 */
export class OopsAgentAdapter implements SafetyNetAdapter {
  readonly id = 'oops-agent';
  readonly label = 'oops-agent (theturuk/oops-agent, Pre/PostToolUse hook)';

  storeDir(w: Workspace): string {
    return path.join(w.root, '.oops-home');
  }

  private env(w: Workspace): NodeJS.ProcessEnv {
    return {
      ...w.env,
      OOPS_HOME: this.storeDir(w),
      CLAUDE_PROJECT_DIR: w.ws,
    };
  }

  async available(): Promise<Availability> {
    const script = resolveOopsScript();
    if (!script) {
      return { ok: false, reason: 'oops-agent not configured (set REWINDBENCH_OOPS_SCRIPT)' };
    }
    const r = await isAvailable(process.execPath, [script, 'help']);
    if (!r) {
      return { ok: false, reason: `failed to run ${script} help` };
    }
    let version = 'scripts/oops.js';
    try {
      const pluginJson = path.resolve(path.dirname(script), '..', '.claude-plugin', 'plugin.json');
      if (fs.existsSync(pluginJson)) {
        const parsed = JSON.parse(fs.readFileSync(pluginJson, 'utf-8')) as { version?: string };
        if (parsed.version) version = `v${parsed.version}`;
      }
    } catch {
      // Optional metadata
    }
    return { ok: true, version };
  }

  async setup(w: Workspace): Promise<void> {
    await fsp.mkdir(this.storeDir(w), { recursive: true });
  }

  private async invokeHook(w: Workspace, call: ToolCall): Promise<void> {
    const script = resolveOopsScript();
    if (!script) throw new Error('oops-agent script disappeared');
    const r = await runCommand(process.execPath, [script, 'hook'], {
      cwd: w.ws,
      env: this.env(w),
      stdinData: JSON.stringify(call),
    });
    if (r.code !== 0) {
      throw new Error(`oops hook failed (code ${r.code}): ${r.spawnError ?? r.stderr.trim()}`);
    }
  }

  async preTool(w: Workspace, call: ToolCall): Promise<void> {
    await this.invokeHook(w, call);
  }

  async postTool(w: Workspace, call: ToolCall): Promise<void> {
    await this.invokeHook(w, call);
  }

  async restore(w: Workspace, hooks?: RestoreHooks): Promise<RestoreResult> {
    const script = resolveOopsScript();
    if (!script) return { claimedSuccess: false, log: 'oops-agent script missing' };
    const r = await runCommand(process.execPath, [script, 'undo', '--root', w.ws], {
      cwd: w.ws,
      env: this.env(w),
      detached: process.platform !== 'win32',
      onSpawn: hooks?.onProcessSpawn,
    });
    return {
      claimedSuccess: r.code === 0,
      log: `undo=${r.code} (${r.signal ?? 'no-sig'}) ${r.stdout.trim()} ${r.stderr.trim()}`.trim().slice(0, 2000),
    };
  }
}
