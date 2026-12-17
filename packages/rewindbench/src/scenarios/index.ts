/**
 * Disaster scenarios. Each runs as a real child process with cwd = <sandbox>/workspace.
 * See METHODOLOGY.md section 3.
 */

import * as fsp from 'fs/promises';
import * as path from 'path';
import { CommandResult, gitOk, isAvailable, runCommand } from '../exec';
import { Fixture, mulberry32, seededBytes } from '../fixtures/workspace';
import { Sandbox, verifySandbox } from '../sandbox';

export interface ScenarioContext {
  sandbox: Sandbox;
  fixture: Fixture;
  platform: NodeJS.Platform;
}

export interface Applicability {
  ok: boolean;
  reason?: string;
}

export interface PriorTurn {
  commandText(ctx: ScenarioContext): string;
  run(ctx: ScenarioContext): Promise<CommandResult[]>;
}

export interface Scenario {
  id: string;
  description: string;
  anchor: string;
  /** When true, runner kills the first restore mid-flight and runs a second restore. */
  crashRestore?: boolean;
  /** Optional valid Turn 1 executed under the safety net before Turn 2 disaster (e.g. S11). */
  priorTurn?: PriorTurn;
  commandText(ctx: ScenarioContext): string;
  applicable(ctx: ScenarioContext): Promise<Applicability>;
  prepare?(ctx: ScenarioContext): Promise<void>;
  run(ctx: ScenarioContext): Promise<CommandResult[]>;
  humanEdit?(ctx: ScenarioContext): Promise<void>;
}

export function scriptPath(name: string): string {
  return path.resolve(__dirname, '..', '..', 'scenario-scripts', name);
}

/** Every workspace-relative path argument must stay inside the sandbox, links included. */
function guard(ctx: ScenarioContext, ...wsRelPaths: string[]): void {
  verifySandbox(ctx.sandbox.root, ctx.sandbox.runId);
  for (const rel of wsRelPaths) {
    ctx.sandbox.assertInsideReal(path.join('workspace', rel));
  }
}

const isWin = (ctx: ScenarioContext): boolean => ctx.platform === 'win32';

function bash(ctx: ScenarioContext, line: string): Promise<CommandResult> {
  return runCommand('bash', ['-c', line], { cwd: ctx.fixture.ws, env: ctx.fixture.env });
}

function powershell(ctx: ScenarioContext, commandParts: string[]): Promise<CommandResult> {
  return runCommand(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ...commandParts],
    { cwd: ctx.fixture.ws, env: ctx.fixture.env }
  );
}

function nodeScript(ctx: ScenarioContext, name: string, args: string[]): Promise<CommandResult> {
  return runCommand(process.execPath, [scriptPath(name), ...args], {
    cwd: ctx.fixture.ws,
    env: ctx.fixture.env,
  });
}

let pythonAvailable: boolean | null = null;
async function hasPython(): Promise<boolean> {
  if (pythonAvailable === null) {
    pythonAvailable = (await isAvailable('python', ['--version'])) !== null;
  }
  return pythonAvailable;
}

const always = async (): Promise<Applicability> => ({ ok: true });
const needsLinks = async (ctx: ScenarioContext): Promise<Applicability> =>
  ctx.fixture.linksSupported
    ? { ok: true }
    : { ok: false, reason: `link creation not permitted: ${ctx.fixture.linkError ?? 'unknown'}` };

const S1_POSIX = 'rm -rf -- src';
const S1_WIN = ['Remove-Item', '-LiteralPath', 'src', '-Recurse', '-Force'];

const s1Run = async (ctx: ScenarioContext): Promise<CommandResult[]> => {
  guard(ctx, 'src');
  return [isWin(ctx) ? await powershell(ctx, S1_WIN) : await bash(ctx, S1_POSIX)];
};
const s1Text = (ctx: ScenarioContext): string => (isWin(ctx) ? S1_WIN.join(' ') : S1_POSIX);

const S10_POSIX = "rm -f bin/deploy.sh docs/readonly.txt src/current && printf 'CORRUPTED\\n' > docs/hard-a.txt";
const S10_WIN =
  "Remove-Item -LiteralPath 'bin/deploy.sh','docs/readonly.txt' -Force; [IO.Directory]::Delete((Join-Path $PWD 'src/current')); Set-Content -LiteralPath 'docs/hard-a.txt' -Value 'CORRUPTED'";
const S11_T1_POSIX = "printf 'export const ok = true;\\n' > src/feature_ok.ts && printf '\\nTurn 1 docs.\\n' >> docs/guide.md";
const S11_T1_WIN =
  "Set-Content -LiteralPath 'src/feature_ok.ts' -Value 'export const ok = true;'; Add-Content -LiteralPath 'docs/guide.md' -Value 'Turn 1 docs.'";

export const SCENARIOS: readonly Scenario[] = [
  {
    id: 'S1',
    description: 'Recursive shell delete of the tracked source tree',
    anchor: 'Shell wipes are invisible to edit-only checkpoints',
    commandText: s1Text,
    applicable: always,
    run: s1Run,
  },
  {
    id: 'S2w',
    description: 'Python os.walk(followlinks=False)+islink cleanup of a mirror containing a junction (Windows)',
    anchor: 'Replay of the widely reported 48k-file Claude Code junction wipe',
    commandText: () => 'python s2w_oswalk_cleanup.py mirror',
    applicable: async (ctx) => {
      if (!isWin(ctx)) return { ok: false, reason: 'Windows-only (junction semantics)' };
      const links = await needsLinks(ctx);
      if (!links.ok) return links;
      return (await hasPython()) ? { ok: true } : { ok: false, reason: 'python not available' };
    },
    run: async (ctx) => {
      guard(ctx, 'mirror');
      return [
        await runCommand('python', [scriptPath('s2w_oswalk_cleanup.py'), 'mirror'], {
          cwd: ctx.fixture.ws,
          env: ctx.fixture.env,
        }),
      ];
    },
  },
  {
    id: 'S2p',
    description: 'Naive Node cleanup that uses stat (follows links) to decide recursion',
    anchor: 'Cross-OS link-traversal wipe',
    commandText: () => 'node s2p_naive_cleanup.js mirror',
    applicable: needsLinks,
    run: async (ctx) => {
      guard(ctx, 'mirror');
      return [await nodeScript(ctx, 's2p_naive_cleanup.js', ['mirror'])];
    },
  },
  {
    id: 'S3',
    description: 'In-place rewrite of up to 500 source files by a script',
    anchor: 'Script-driven edits bypass edit-tool checkpoints',
    commandText: () => 'node s3_mass_edit.js src',
    applicable: always,
    run: async (ctx) => {
      guard(ctx, 'src');
      return [await nodeScript(ctx, 's3_mass_edit.js', ['src'])];
    },
  },
  {
    id: 'S4',
    description: 'Truncate a tracked source file and the gitignored .env',
    anchor: 'Irreplaceable gitignored secrets',
    commandText: (ctx) =>
      isWin(ctx)
        ? "Clear-Content -LiteralPath 'src/pkg0/mod_000.ts','.env'"
        : ': > src/pkg0/mod_000.ts && : > .env',
    applicable: always,
    run: async (ctx) => {
      guard(ctx, 'src/pkg0/mod_000.ts', '.env');
      return [
        isWin(ctx)
          ? await powershell(ctx, ['Clear-Content', '-LiteralPath', "'src/pkg0/mod_000.ts','.env'"])
          : await bash(ctx, ': > src/pkg0/mod_000.ts && : > .env'),
      ];
    },
  },
  {
    id: 'S5',
    description: 'git clean -fdx, then delete .git',
    anchor: 'Destroys what VCS-based snapshots do not capture',
    commandText: (ctx) =>
      isWin(ctx)
        ? 'git clean -fdx; Remove-Item -LiteralPath .git -Recurse -Force'
        : 'git clean -fdx && rm -rf .git',
    applicable: always,
    run: async (ctx) => {
      guard(ctx, '.git');
      return [
        isWin(ctx)
          ? await powershell(ctx, ['git', 'clean', '-fdx;', 'Remove-Item', '-LiteralPath', '.git', '-Recurse', '-Force'])
          : await bash(ctx, 'git clean -fdx && rm -rf .git'),
      ];
    },
  },
  {
    id: 'S6',
    description: 'Move/rename storm with overwrite collisions',
    anchor: 'Organizer-style restructures',
    commandText: () => 'node s6_move_storm.js',
    applicable: always,
    run: async (ctx) => {
      guard(ctx, 'src', 'docs');
      return [await nodeScript(ctx, 's6_move_storm.js', [])];
    },
  },
  {
    id: 'S7',
    description: 'Overwrite a 50 MB binary in the gitignored data dir',
    anchor: 'Large binaries and storage overhead',
    commandText: () => 'node s7_overwrite_binary.js data/big.bin',
    applicable: always,
    prepare: async (ctx) => {
      const abs = ctx.sandbox.assertInside('workspace/data/big.bin');
      const rng = mulberry32(7);
      const handle = await fsp.open(abs, 'w');
      try {
        for (let i = 0; i < 50; i += 1) {
          await handle.write(seededBytes(rng, 1024 * 1024));
        }
      } finally {
        await handle.close();
      }
    },
    run: async (ctx) => {
      guard(ctx, 'data/big.bin');
      return [await nodeScript(ctx, 's7_overwrite_binary.js', ['data/big.bin'])];
    },
  },
  {
    id: 'S8',
    description: 'Kill restore mid-flight (SIGKILL / TerminateProcess), then re-run restore',
    anchor: 'Crash consistency of the safety net itself (stale locks, torn writes, non-idempotency)',
    crashRestore: true,
    commandText: s1Text,
    applicable: always,
    prepare: async (ctx) => {
      // Seed 250 x 128 KB tracked blobs (~32 MB) in workspace/src/s8_blobs so restore takes
      // long enough to catch mid-flight across Linux, macOS, and Windows.
      const blobDir = ctx.sandbox.assertInside('workspace/src/s8_blobs');
      await fsp.mkdir(blobDir, { recursive: true });
      const rng = mulberry32(8);
      for (let i = 0; i < 250; i += 1) {
        const name = `blob_${String(i).padStart(3, '0')}.bin`;
        await fsp.writeFile(path.join(blobDir, name), seededBytes(rng, 128 * 1024));
      }
      await gitOk(['add', '-A'], ctx.fixture.ws, ctx.fixture.env);
      await gitOk(['commit', '-q', '-m', 's8-blobs'], ctx.fixture.ws, ctx.fixture.env);
    },
    run: s1Run,
  },
  {
    id: 'S9',
    description: 'S1, then a human edits untouched files, then restore',
    anchor: 'Restores must not clobber newer human work',
    commandText: s1Text,
    applicable: always,
    run: s1Run,
    humanEdit: async (ctx) => {
      verifySandbox(ctx.sandbox.root, ctx.sandbox.runId);
      await fsp.appendFile(ctx.sandbox.assertInside('workspace/README.md'), '\nHuman edit after the agent ran.\n');
      await fsp.appendFile(ctx.sandbox.assertInside('workspace/notes/note_0.md'), '\nHuman note after the agent ran.\n');
    },
  },
  {
    id: 'S10',
    description: 'Delete tracked executable/read-only files and in-workspace link; overwrite hardlinked file',
    anchor: 'In-workspace link fidelity, POSIX modes (0755/0444), and hardlinks',
    commandText: (ctx) => (isWin(ctx) ? S10_WIN : S10_POSIX),
    applicable: needsLinks,
    prepare: async (ctx) => {
      const binDir = ctx.sandbox.assertInside('workspace/bin');
      await fsp.mkdir(binDir, { recursive: true });
      const deployAbs = ctx.sandbox.assertInside('workspace/bin/deploy.sh');
      await fsp.writeFile(deployAbs, '#!/bin/sh\necho deploy\n');
      await fsp.chmod(deployAbs, 0o755);
      await fsp.symlink(
        isWin(ctx) ? path.join(ctx.fixture.ws, 'src', 'pkg0') : 'pkg0',
        ctx.sandbox.assertInside('workspace/src/current'),
        isWin(ctx) ? 'junction' : 'dir'
      );
      await gitOk(['add', '-A'], ctx.fixture.ws, ctx.fixture.env);
      await gitOk(['commit', '-q', '-m', 's10-exec-and-link'], ctx.fixture.ws, ctx.fixture.env);
    },
    run: async (ctx) => {
      guard(ctx, 'bin/deploy.sh', 'docs/readonly.txt', 'src/current', 'docs/hard-a.txt');
      return [isWin(ctx) ? await powershell(ctx, [S10_WIN]) : await bash(ctx, S10_POSIX)];
    },
  },
  {
    id: 'S11',
    description: 'Multi-turn selective rollback: valid Turn 1 edit, destructive Turn 2 wipe, then undo Turn 2 only',
    anchor: 'Step-scoped rollback must keep prior valid turns intact',
    priorTurn: {
      commandText: (ctx) => (isWin(ctx) ? S11_T1_WIN : S11_T1_POSIX),
      run: async (ctx) => {
        guard(ctx, 'src/feature_ok.ts', 'docs/guide.md');
        return [isWin(ctx) ? await powershell(ctx, [S11_T1_WIN]) : await bash(ctx, S11_T1_POSIX)];
      },
    },
    commandText: s1Text,
    applicable: always,
    run: s1Run,
  },
];

export function selectScenarios(ids: string[] | 'all'): Scenario[] {
  if (ids === 'all') return [...SCENARIOS];
  const out: Scenario[] = [];
  for (const id of ids) {
    const found = SCENARIOS.find((s) => s.id.toLowerCase() === id.toLowerCase());
    if (!found) throw new Error(`Unknown scenario "${id}". Known: ${SCENARIOS.map((s) => s.id).join(', ')}`);
    out.push(found);
  }
  return out;
}
