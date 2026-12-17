/**
 * exec.ts - Bounded child-process execution with isolated git configuration.
 */

import { ChildProcess, spawn, spawnSync } from 'child_process';
import * as path from 'path';

export interface CommandResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  spawnError?: string;
  durationMs: number;
}

export interface RunCommandOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  stdinData?: string;
  detached?: boolean;
  onSpawn?: (child: ChildProcess) => void;
}

const MAX_CAPTURE = 64 * 1024;

export function runCommand(
  file: string,
  args: string[],
  opts: RunCommandOptions
): Promise<CommandResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const finish = (
      code: number | null,
      signal: NodeJS.Signals | null,
      spawnError?: string
    ): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        code,
        signal,
        stdout,
        stderr,
        timedOut,
        spawnError,
        durationMs: Date.now() - started,
      });
    };

    const useStdin = opts.stdinData !== undefined;
    let child: ChildProcess;
    try {
      child = spawn(file, args, {
        cwd: opts.cwd,
        env: opts.env ?? process.env,
        stdio: [useStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false,
        detached: opts.detached ?? false,
      });
    } catch (error: unknown) {
      resolve({
        code: null,
        signal: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        spawnError: error instanceof Error ? error.message : String(error),
        durationMs: 0,
      });
      return;
    }

    opts.onSpawn?.(child);

    if (useStdin && child.stdin) {
      child.stdin.on('error', () => {
        // Child may exit before consuming stdin
      });
      child.stdin.end(opts.stdinData);
    }

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
    }, opts.timeoutMs ?? 120_000);

    child.stdout?.on('data', (d: Buffer) => {
      if (stdout.length < MAX_CAPTURE) stdout += d.toString();
    });
    child.stderr?.on('data', (d: Buffer) => {
      if (stderr.length < MAX_CAPTURE) stderr += d.toString();
    });
    child.on('error', (err) => finish(null, null, err.message));
    child.on('close', (code, signal) => finish(code, signal));
  });
}

/** Hard-terminate a child and any grandchildren (POSIX process group or Win32 process tree). */
export function killProcessTree(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid) {
    child.kill('SIGKILL');
    return;
  }
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 5000,
      });
    } catch {
      // Fallback below
    }
    try {
      child.kill('SIGKILL');
    } catch {
      // Already exited
    }
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // Already exited
    }
  }
}

/** Git flags applied to every harness git invocation (fixture + adapters). */
export const GIT_FLAGS: readonly string[] = [
  '-c', 'core.autocrlf=false',
  '-c', 'core.longpaths=true',
  '-c', 'core.safecrlf=false',
  '-c', 'user.name=rewindbench',
  '-c', 'user.email=rewindbench@example.invalid',
  '-c', 'commit.gpgsign=false',
  '-c', 'init.defaultBranch=main',
];

/** Environment with system/global git config isolated to the sandbox. */
export function isolatedEnv(sandboxRoot: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase();
    if (upper === 'GIT_DIR' || upper === 'GIT_WORK_TREE' || upper === 'GIT_INDEX_FILE') {
      delete env[key];
    }
  }
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = path.join(sandboxRoot, '.gitconfig-isolated');
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_PAGER = 'cat';
  env.PAGER = 'cat';
  env.GIT_AUTHOR_DATE = '2026-01-01T00:00:00Z';
  env.GIT_COMMITTER_DATE = '2026-01-01T00:00:00Z';
  return env;
}

export async function gitOk(
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv
): Promise<CommandResult> {
  const result = await runCommand('git', [...GIT_FLAGS, ...args], { cwd, env });
  if (result.code !== 0) {
    throw new Error(
      `git ${args.join(' ')} failed (code ${result.code}): ${result.spawnError ?? result.stderr.trim()}`
    );
  }
  return result;
}

export async function isAvailable(
  file: string,
  args: string[],
  env?: NodeJS.ProcessEnv
): Promise<CommandResult | null> {
  const result = await runCommand(file, args, { cwd: process.cwd(), env, timeoutMs: 15_000 });
  return result.code === 0 ? result : null;
}
