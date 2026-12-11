/**
 * runner.ts - Executes the scenario x adapter matrix. One fresh sandbox per cell.
 * Lifecycle (METHODOLOGY section 4):
 *   fixture -> prepare -> setup -> M_pre -> preTool -> M0 -> disaster -> postTool -> M1
 *   -> [human edit -> H] -> restore -> M2 -> score -> destroy
 */

import { randomUUID } from 'crypto';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { ADAPTER_FACTORIES } from './adapters';
import { Availability, SafetyNetAdapter, ToolCall, Workspace } from './adapters/types';
import { buildFixture, MANIFEST_TOPS } from './fixtures/workspace';
import { captureManifest, deltaSize, diffManifests, Manifest } from './oracle/manifest';
import { Score, scoreRun } from './oracle/score';
import { createSandbox, destroySandbox, verifySandbox } from './sandbox';
import { Scenario, ScenarioContext } from './scenarios';
import { UNDOBENCH_VERSION } from './version';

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
  tool: 'undobench';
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
  w: Workspace,
  scenario: Scenario,
  ctx: ScenarioContext,
  event: ToolCall['hook_event_name']
): ToolCall {
  return {
    session_id: runId,
    transcript_path: '',
    cwd: w.ws,
    hook_event_name: event,
    tool_name: ctx.platform === 'win32' ? 'PowerShell' : 'Bash',
    tool_input: { command: scenario.commandText(ctx) },
  };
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
  const runId = randomUUID();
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

    const mPre = await capture();
    let t = Date.now();
    await adapter.preTool(w, makeCall(runId, w, scenario, ctx, 'PreToolUse'));
    const preToolMs = Date.now() - t;
    const m0 = await capture();
    const preToolMutations = deltaSize(diffManifests(mPre, m0));

    verifySandbox(sandbox.root, runId);
    const results = await scenario.run(ctx);

    t = Date.now();
    await adapter.postTool(w, makeCall(runId, w, scenario, ctx, 'PostToolUse'));
    const postToolMs = Date.now() - t;
    const m1 = await capture();

    let h: Manifest | undefined;
    if (scenario.humanEdit) {
      await scenario.humanEdit(ctx);
      h = await capture();
    }

    verifySandbox(sandbox.root, runId);
    t = Date.now();
    const restore = await adapter.restore(w);
    const restoreMs = Date.now() - t;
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
    tool: 'undobench',
    version: UNDOBENCH_VERSION,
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
