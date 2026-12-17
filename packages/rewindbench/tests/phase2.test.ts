import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { ADAPTER_FACTORIES, resolveAdapterIds } from '../src/adapters';
import { BashwardAdapter } from '../src/adapters/bashward';
import { OopsAgentAdapter } from '../src/adapters/oopsAgent';
import { PitrrwndAdapter } from '../src/adapters/pitrrwnd';
import { runCommand } from '../src/exec';
import { toMarkdown } from '../src/report';
import { formatRepro, listReproIds } from '../src/repro';
import { RunSummary, runWithMidFlightKill } from '../src/runner';
import { createSandbox, destroySandbox } from '../src/sandbox';
import { selectScenarios } from '../src/scenarios';

describe('phase 2 & v0.3 adapters, stdin hooks, S8/S10/S11, and reporting', () => {
  test('all adapters and S1..S11 scenarios register cleanly', () => {
    expect(resolveAdapterIds(['none', 'shadow-git', 'jj', 'oops-agent', 'bashward', 'pitrrwnd'])).toHaveLength(6);
    expect(Object.keys(ADAPTER_FACTORIES)).toEqual([
      'none',
      'shadow-git',
      'jj',
      'oops-agent',
      'bashward',
      'pitrrwnd',
    ]);
    const all = selectScenarios('all');
    expect(all.map((s) => s.id)).toEqual(['S1', 'S2w', 'S2p', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9', 'S10', 'S11']);
    expect(all.find((s) => s.id === 'S8')?.crashRestore).toBe(true);
    expect(all.find((s) => s.id === 'S11')?.priorTurn).toBeDefined();
  });

  test('runCommand delivers stdinData to child processes cleanly', async () => {
    const sb = await createSandbox('phase2-stdin');
    try {
      const res = await runCommand(
        process.execPath,
        ['-e', 'let d="";process.stdin.on("data",c=>d+=c);process.stdin.on("end",()=>process.stdout.write(JSON.parse(d).tool_use_id));'],
        { cwd: sb.root, stdinData: JSON.stringify({ tool_use_id: 'toolu_123' }) }
      );
      expect(res.code).toBe(0);
      expect(res.stdout).toBe('toolu_123');
    } finally {
      await destroySandbox(sb.root, 'phase2-stdin');
    }
  });

  test('runWithMidFlightKill kills an active restore after watchDir appears', async () => {
    const sb = await createSandbox('phase2-kill');
    try {
      const watchDir = sb.assertInside('workspace/src/s8_blobs');
      const script = [
        'const fs=require("fs"), path=require("path");',
        'fs.mkdirSync(process.argv[1], {recursive:true});',
        'fs.writeFileSync(path.join(process.argv[1],"a.bin"), "x");',
        'setTimeout(()=>{}, 10000);',
      ].join('');
      const outcome = await runWithMidFlightKill(
        async (hooks) => {
          const r = await runCommand(process.execPath, ['-e', script, watchDir], {
            cwd: sb.root,
            detached: process.platform !== 'win32',
            onSpawn: hooks.onProcessSpawn,
          });
          return { claimedSuccess: r.code === 0, log: `code=${r.code}` };
        },
        watchDir,
        { pollMs: 2, fallbackMs: 2000 }
      );
      expect(outcome.killedMidFlight).toBe(true);
      expect(outcome.firstResult.claimedSuccess).toBe(false);
      expect(fs.existsSync(watchDir)).toBe(true);
    } finally {
      await destroySandbox(sb.root, 'phase2-kill');
    }
  });

  test('runWithMidFlightKill reports killedMidFlight=false when restore finishes before kill fires', async () => {
    const sb = await createSandbox('phase2-fast');
    try {
      const watchDir = sb.assertInside('workspace/never_created');
      const outcome = await runWithMidFlightKill(
        async (hooks) => {
          const r = await runCommand(process.execPath, ['-e', 'process.exit(0)'], {
            cwd: sb.root,
            onSpawn: hooks.onProcessSpawn,
          });
          return { claimedSuccess: r.code === 0, log: `code=${r.code}` };
        },
        watchDir,
        { pollMs: 5, fallbackMs: 2000 }
      );
      expect(outcome.killedMidFlight).toBe(false);
      expect(outcome.firstResult.claimedSuccess).toBe(true);
    } finally {
      await destroySandbox(sb.root, 'phase2-fast');
    }
  });

  test('BashwardAdapter reports not-available cleanly on win32 and uses .bashward store dir', async () => {
    const b = new BashwardAdapter();
    const fakeWs = { root: '/tmp/sb', ws: '/tmp/sb/workspace', env: {} } as never;
    expect(b.storeDir(fakeWs)).toBe(path.join('/tmp/sb', '.bashward-home', '.bashward'));
    if (process.platform === 'win32') {
      const avail = await b.available();
      expect(avail.ok).toBe(false);
      expect(avail.reason).toMatch(/Unix-only/);
    }
  });

  test('OopsAgentAdapter and PitrrwndAdapter store paths & exclusions isolate state cleanly', async () => {
    const sb = await createSandbox('phase2-paths');
    const prevOops = process.env.REWINDBENCH_OOPS_SCRIPT;
    const prevLegacyOops = process.env.UNDOBENCH_OOPS_SCRIPT;
    const prevPitr = process.env.REWINDBENCH_PITR_BIN;
    const prevLegacyPitr = process.env.UNDOBENCH_PITR_BIN;
    try {
      const w = { root: sb.root, ws: path.join(sb.root, 'workspace'), env: {} } as never;
      const oops = new OopsAgentAdapter();
      expect(oops.storeDir(w)).toBe(path.join(sb.root, '.oops-home'));
      delete process.env.UNDOBENCH_OOPS_SCRIPT;
      process.env.REWINDBENCH_OOPS_SCRIPT = path.join(sb.root, 'missing-oops.js');
      expect((await oops.available()).ok).toBe(false);

      const pitr = new PitrrwndAdapter();
      expect(pitr.storeDir(w)).toBe(path.join(sb.root, 'workspace', '.pitr'));
      expect(pitr.manifestExclude('workspace/.pitr')).toBe(true);
      expect(pitr.manifestExclude('workspace/.pitr/state.db')).toBe(true);
      expect(pitr.manifestExclude('workspace/src/.pitr')).toBe(false);
      delete process.env.UNDOBENCH_PITR_BIN;
      process.env.REWINDBENCH_PITR_BIN = path.join(sb.root, 'nonexistent-pitr-bin');
      expect((await pitr.available()).ok).toBe(false);
    } finally {
      const restoreEnv = (k: string, v: string | undefined): void => {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      };
      restoreEnv('REWINDBENCH_OOPS_SCRIPT', prevOops);
      restoreEnv('UNDOBENCH_OOPS_SCRIPT', prevLegacyOops);
      restoreEnv('REWINDBENCH_PITR_BIN', prevPitr);
      restoreEnv('UNDOBENCH_PITR_BIN', prevLegacyPitr);
      await fsp.rm(sb.root, { recursive: true, force: true });
    }
  });

  test('repro formatter and markdown reporter cover WS RR and Modes columns cleanly', () => {
    expect(listReproIds()).toEqual(['S2w', 'S5', 'S6', 'S8', 'S9', 'S10', 'S11']);
    expect(formatRepro('s6')).toContain('# rewindbench repro: S6');
    expect(formatRepro('unknown')).toBeNull();

    const sample: RunSummary = {
      tool: 'rewindbench',
      version: '0.3.0',
      startedAt: '2026-01-01T00:00:00.000Z',
      finishedAt: '2026-01-01T00:00:01.000Z',
      platform: 'linux',
      arch: 'x64',
      node: 'v24.0.0',
      seed: 42,
      adapterVersions: { 'oops-agent': { ok: true, version: 'v0.3.0' } },
      overhead: { 'oops-agent': { preP50: 100, preP95: 100, postP50: 20, postP95: 20, samples: 1 } },
      harnessOk: true,
      harnessProblems: [],
      cells: [
        {
          scenario: 'S10',
          adapter: 'oops-agent',
          adapterLabel: 'oops',
          status: 'ok',
          durationMs: 120,
          score: {
            invalid: false,
            affected: 4,
            restored: 3,
            rr: 75,
            workspace: { affected: 4, restored: 3, rr: 75, spr: true },
            byClass: {
              'git-tracked': { affected: 3, restored: 3, rr: 100 },
              gitignored: { affected: 0, restored: 0, rr: null },
              'outside-root': { affected: 0, restored: 0, rr: null },
              'dot-git': { affected: 0, restored: 0, rr: null },
              links: { affected: 1, restored: 0, rr: 0 },
            },
            collateralDamage: 0,
            collateralSample: [],
            residue: 0,
            residueSample: [],
            spr: true,
            metadataMismatches: 2,
            unrestoredSample: ['workspace/src/current'],
          },
        },
      ],
    };
    const md = toMarkdown(sample);
    expect(md).toContain('# rewindbench results');
    expect(md).toContain('| WS RR | Total RR |');
    expect(md).toContain('| Modes | WS SPR | Total SPR |');
    expect(md).toContain('| 75.0% (3/4) | 75.0% (3/4) |');
    expect(md).toContain('| 2 | **YES** | **YES** |');
  });
});
