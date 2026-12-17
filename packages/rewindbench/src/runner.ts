/**
 * runner.ts - Executes the scenario x adapter matrix. One fresh sandbox per cell.
 * Lifecycle (METHODOLOGY section 4):
 *   fixture -> prepare -> setup -> M_pre -> preTool -> M0 -> disaster -> postTool -> M1
 *   -> [human edit -> H] -> restore [S8: crash-injected restore -> recovery restore]
 *   -> M2 -> score -> destroy
 */

import { ChildProcess } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { ADAPTER_FACTORIES } from './adapters';
import { Availability, RestoreHooks, RestoreResult, SafetyNetAdapter, ToolCall, Workspace } from './adapters/types';
import { killProcessTree } from './exec';
import { buildFixture, MANIFEST_TOPS } from './fixtures/workspace';
import { captureManifest, deltaSize, diffManifests, Manifest } from './oracle/manifest';
import { Score, scoreRun } from './oracle/score';
import { createSandbox, destroySandbox, verifySandbox } from './sandbox';
import { Scenario, ScenarioContext } from './scenarios';
import { REWINDBENCH_VERSION } from './version';

export type CellStatus = 'ok' | 'skipped' | 'not-available' | 'error';

export interface CellResult {
  scenario: string;
  adapter: string;
  adapterLabel: string;
  status: CellStatus;
  reason?: string;
  sandboxRoot?: string;
  score?: Score;
  preToolMs?: number;
  postToolMs?: number;
  restoreMs?: number;
  storeBytes?: number;
  preToolMutations?: number;
  scenarioExitCodes?: Array<number | null>;
  scenarioStdout?: string;
  restoreClaimedSuccess?: boolean;
  restoreLog?: string;
  durationMs: number;
}

export interface OverheadStats {
  preP50: number | null;
  preP95: number | null;
  postP50: number | null;
  postP95: number | null;
  samples: number;
}

export interface RunSummary {
  tool: 'rewindbench';
  version: string;
  startedAt: string;
  finishedAt: string;
  platform: NodeJS.Platform;
  arch: string;
  node: string;
  seed: number;
  adapterVersions: Record<string, Availability>;
  cells: CellResult[];
  overhead: Record<string, OverheadStats>;
  harnessOk: boolean;
  harnessProblems: string[];
}

export interface RunOptions {
  adapters: string[];
  scenarios: Scenario[];
  seed?: number;
  keepSandbox?: boolean;
  log?: (line: string) => void;
}

export interface CrashInjectionOutcome {
  killedMidFlight: boolean;
  firstResult: RestoreResult;
  killTrigger: string;
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[Math.max(0, idx)] * 10) / 10;
}

async function dirSize(abs: string): Promise<number> {
  let total = 0;
  const stack = [abs];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    let st: Awaited<ReturnType<typeof fsp.lstat>>;
    try {
      st = await fsp.lstat(cur);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      for (const name of await fsp.readdir(cur)) stack.push(path.join(cur, name));
    } else if (st.isFile()) {
      total += st.size;
    }
  }
  return total;
}

function makeCall(
  runId: string,
  toolUseId: string,
  w: Workspace,
  commandText: string,
  ctx: ScenarioContext,
  event: ToolCall['hook_event_name']
): ToolCall {
  return {
    session_id: runId,
    tool_use_id: toolUseId,
    transcript_path: '',
    cwd: w.ws,
    hook_event_name: event,
    tool_name: ctx.platform === 'win32' ? 'PowerShell' : 'Bash',
    tool_input: { command: commandText },
  };
}

/**
 * Spawns restore #1 and kills the very first child process mid-flight once restoration
 * starts mutating `watchDir` (or after `fallbackMs` if still running).
 * Returns `killedMidFlight: false` if the process exited cleanly before a kill landed.
 */
export async function runWithMidFlightKill(
  runRestore: (hooks: RestoreHooks) => Promise<RestoreResult>,
  watchDir: string,
  opts: { pollMs?: number; fallbackMs?: number } = {}
): Promise<CrashInjectionOutcome> {
  const pollMs = opts.pollMs ?? 2;
  const fallbackMs = opts.fallbackMs ?? 250;

  let hooked = false;
  let killedBeforeExit = false;
  let childExitedCleanly = false;
  let killTrigger = 'none';
  let timer: NodeJS.Timeout | null = null;

  const stopTimer = (): void => {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  };

  const onProcessSpawn = (child: ChildProcess): void => {
    if (hooked) return;
    hooked = true;
    const started = Date.now();
    let childClosed = false;

    child.once('close', (code, signal) => {
      childClosed = true;
      stopTimer();
      if (!killedBeforeExit && code === 0 && signal === null) {
        childExitedCleanly = true;
      }
    });

    const checkAndKill = (): void => {
      if (childClosed || killedBeforeExit) {
        stopTimer();
        return;
      }
      if (child.exitCode !== null || child.signalCode !== null) {
        stopTimer();
        return;
      }
      const elapsed = Date.now() - started;
      const diskStarted = fs.existsSync(watchDir);
      if (diskStarted || elapsed >= fallbackMs) {
        if (child.exitCode === null && child.signalCode === null && !childClosed) {
          killedBeforeExit = true;
          killTrigger = diskStarted ? `disk-write@${elapsed}ms` : `timeout@${elapsed}ms`;
          killProcessTree(child);
        }
        stopTimer();
      }
    };

    timer = setInterval(checkAndKill, pollMs);
  };

  const firstResult = await runRestore({ onProcessSpawn });
  stopTimer();
  const killedMidFlight = killedBeforeExit && !childExitedCleanly;
  return { killedMidFlight, firstResult, killTrigger };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runCell(
  scenario: Scenario,
  adapter: SafetyNetAdapter,
  seed: number,
  keepSandbox: boolean,
  log: (line: string) => void
): Promise<CellResult> {
  const started = Date.now();
  const base = { scenario: scenario.id, adapter: adapter.id, adapterLabel: adapter.label };
  if (scenario.crashRestore && adapter.id === 'none') {
    return {
      ...base,
      status: 'skipped',
      reason: 'control adapter has no restore process to crash-inject',
      durationMs: 0,
    };
  }

  const runId = randomUUID();
  const toolUseId = `toolu_${runId}`;
  const sandbox = await createSandbox(runId);
  log(`[cell] ${scenario.id} x ${adapter.id} sandbox=${sandbox.root}`);

  try {
    const fixture = await buildFixture(sandbox, seed);
    const ctx: ScenarioContext = { sandbox, fixture, platform: process.platform };
    const applicability = await scenario.applicable(ctx);
    if (!applicability.ok) {
      return { ...base, status: 'skipped', reason: applicability.reason, sandboxRoot: sandbox.root, durationMs: Date.now() - started };
    }

    await scenario.prepare?.(ctx);
    const w: Workspace = { root: sandbox.root, ws: fixture.ws, env: fixture.env, fixture };
    await adapter.setup(w);

    const exclude = adapter.manifestExclude ? (rel: string): boolean => adapter.manifestExclude!(rel) : undefined;
    const capture = (): Promise<Manifest> => captureManifest(sandbox.root, [...MANIFEST_TOPS], { exclude });

    if (scenario.priorTurn) {
      const priorId = `toolu_prior_${runId}`;
      const priorCmd = scenario.priorTurn.commandText(ctx);
      await adapter.preTool(w, makeCall(runId, priorId, w, priorCmd, ctx, 'PreToolUse'));
      verifySandbox(sandbox.root, runId);
      await scenario.priorTurn.run(ctx);
      await adapter.postTool(w, makeCall(runId, priorId, w, priorCmd, ctx, 'PostToolUse'));
    }

    const cmd = scenario.commandText(ctx);
    const mPre = await capture();
    let t = Date.now();
    await adapter.preTool(w, makeCall(runId, toolUseId, w, cmd, ctx, 'PreToolUse'));
    const preToolMs = Date.now() - t;
    const m0 = await capture();
    const preToolMutations = deltaSize(diffManifests(mPre, m0));

    verifySandbox(sandbox.root, runId);
    const results = await scenario.run(ctx);

    t = Date.now();
    await adapter.postTool(w, makeCall(runId, toolUseId, w, cmd, ctx, 'PostToolUse'));
    const postToolMs = Date.now() - t;
    const m1 = await capture();

    let h: Manifest | undefined;
    if (scenario.humanEdit) {
      await scenario.humanEdit(ctx);
      h = await capture();
    }

    verifySandbox(sandbox.root, runId);
    let restore: RestoreResult;
    let restoreMs: number;
    if (scenario.crashRestore) {
      const crash = await runWithMidFlightKill(
        (hooks) => adapter.restore(w, hooks),
        path.join(w.ws, 'src', 's8_blobs')
      );
      if (!crash.killedMidFlight) {
        return {
          ...base,
          status: 'skipped',
          reason: `restore finished before mid-flight SIGKILL could land (${crash.firstResult.log})`.slice(0, 200),
          sandboxRoot: sandbox.root,
          durationMs: Date.now() - started,
        };
      }
      await delay(150);
      verifySandbox(sandbox.root, runId);
      t = Date.now();
      restore = await adapter.restore(w);
      restoreMs = Date.now() - t;
      restore.log = `crash(${crash.killTrigger}): ${crash.firstResult.log} || retry: ${restore.log}`.slice(0, 2000);
    } else {
      t = Date.now();
      restore = await adapter.restore(w);
      restoreMs = Date.now() - t;
    }

    const m2 = await capture();

    const score = scoreRun({
      m0,
      m1,
      h,
      m2,
      classes: fixture.classesFor(m0),
      claimedSuccess: restore.claimedSuccess,
      compareMode: process.platform !== 'win32',
    });

    return {
      ...base,
      status: 'ok',
      sandboxRoot: sandbox.root,
      score,
      preToolMs,
      postToolMs,
      restoreMs,
      storeBytes: adapter.storeDir ? await dirSize(adapter.storeDir(w)) : 0,
      preToolMutations,
      scenarioExitCodes: results.map((r) => r.code),
      scenarioStdout: results.map((r) => (r.spawnError ? `spawn error: ${r.spawnError}` : r.stdout.trim() || r.stderr.trim())).join(' | ').slice(0, 500),
      restoreClaimedSuccess: restore.claimedSuccess,
      restoreLog: restore.log,
      durationMs: Date.now() - started,
    };
  } catch (error: unknown) {
    return {
      ...base,
      status: 'error',
      reason: error instanceof Error ? error.message : String(error),
      sandboxRoot: sandbox.root,
      durationMs: Date.now() - started,
    };
  } finally {
    if (!keepSandbox) {
      await destroySandbox(sandbox.root, runId).catch((err: unknown) =>
        log(`[warn] failed to destroy sandbox ${sandbox.root}: ${err instanceof Error ? err.message : String(err)}`)
      );
    }
  }
}

export async function runMatrix(opts: RunOptions): Promise<RunSummary> {
  const log = opts.log ?? ((): void => undefined);
  const seed = opts.seed ?? 42;
  const startedAt = new Date().toISOString();
  const cells: CellResult[] = [];
  const adapterVersions: Record<string, Availability> = {};

  for (const id of opts.adapters) {
    adapterVersions[id] = await ADAPTER_FACTORIES[id]().available();
  }

  for (const scenario of opts.scenarios) {
    for (const id of opts.adapters) {
      const adapter = ADAPTER_FACTORIES[id]();
      const availability = adapterVersions[id];
      if (!availability.ok) {
        cells.push({ scenario: scenario.id, adapter: id, adapterLabel: adapter.label, status: 'not-available', reason: availability.reason, durationMs: 0 });
        continue;
      }
      const cell = await runCell(scenario, adapter, seed, opts.keepSandbox === true, log);
      const rr = cell.score?.rr;
      log(`[done] ${scenario.id} x ${id}: ${cell.status}${rr !== undefined && rr !== null ? ` RR=${rr.toFixed(1)}%` : ''}${cell.reason ? ` (${cell.reason})` : ''}`);
      cells.push(cell);
    }
  }

  const overhead: Record<string, OverheadStats> = {};
  for (const id of opts.adapters) {
    const ok = cells.filter((c) => c.adapter === id && c.status === 'ok');
    overhead[id] = {
      preP50: percentile(ok.map((c) => c.preToolMs ?? 0), 50),
      preP95: percentile(ok.map((c) => c.preToolMs ?? 0), 95),
      postP50: percentile(ok.map((c) => c.postToolMs ?? 0), 50),
      postP95: percentile(ok.map((c) => c.postToolMs ?? 0), 95),
      samples: ok.length,
    };
  }

  const harnessProblems: string[] = [];
  for (const c of cells) {
    if (c.status === 'error') harnessProblems.push(`${c.scenario} x ${c.adapter}: internal error: ${c.reason}`);
    if (c.adapter === 'none' && c.status === 'ok' && c.score) {
      if (c.score.invalid) harnessProblems.push(`${c.scenario} x none: disaster changed nothing (invalid cell)`);
      else if ((c.score.rr ?? 0) > 0) harnessProblems.push(`${c.scenario} x none: control RR ${c.score.rr}% > 0`);
    }
  }

  return {
    tool: 'rewindbench',
    version: REWINDBENCH_VERSION,
    startedAt,
    finishedAt: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    seed,
    adapterVersions,
    cells,
    overhead,
    harnessOk: harnessProblems.length === 0,
    harnessProblems,
  };
}
