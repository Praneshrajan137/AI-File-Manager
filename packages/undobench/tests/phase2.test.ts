import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { ADAPTER_FACTORIES, resolveAdapterIds } from '../src/adapters';
import { BashwardAdapter } from '../src/adapters/bashward';
import { OopsAgentAdapter } from '../src/adapters/oopsAgent';
import { PitrrwndAdapter } from '../src/adapters/pitrrwnd';
import { runCommand } from '../src/exec';
import { runWithMidFlightKill } from '../src/runner';
import { createSandbox, destroySandbox } from '../src/sandbox';
import { selectScenarios } from '../src/scenarios';

describe('phase 2 adapters, stdin hooks, and S8 crash injection', () => {
  test('all Phase 2 adapters and S8 scenario register cleanly', () => {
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
    const s8 = all.find((s) => s.id === 'S8');
    expect(s8?.crashRestore).toBe(true);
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
    const prevOops = process.env.UNDOBENCH_OOPS_SCRIPT;
    const prevPitr = process.env.UNDOBENCH_PITR_BIN;
    try {
      const w = { root: sb.root, ws: path.join(sb.root, 'workspace'), env: {} } as never;
      const oops = new OopsAgentAdapter();
      expect(oops.storeDir(w)).toBe(path.join(sb.root, '.oops-home'));
      process.env.UNDOBENCH_OOPS_SCRIPT = path.join(sb.root, 'missing-oops.js');
      expect((await oops.available()).ok).toBe(false);

      const pitr = new PitrrwndAdapter();
      expect(pitr.storeDir(w)).toBe(path.join(sb.root, 'workspace', '.pitr'));
      expect(pitr.manifestExclude('workspace/.pitr')).toBe(true);
      expect(pitr.manifestExclude('workspace/.pitr/state.db')).toBe(true);
      expect(pitr.manifestExclude('workspace/src/.pitr')).toBe(false);
      process.env.UNDOBENCH_PITR_BIN = path.join(sb.root, 'nonexistent-pitr-bin');
      expect((await pitr.available()).ok).toBe(false);
    } finally {
      if (prevOops === undefined) delete process.env.UNDOBENCH_OOPS_SCRIPT;
      else process.env.UNDOBENCH_OOPS_SCRIPT = prevOops;
      if (prevPitr === undefined) delete process.env.UNDOBENCH_PITR_BIN;
      else process.env.UNDOBENCH_PITR_BIN = prevPitr;
      await fsp.rm(sb.root, { recursive: true, force: true });
    }
  });
});
