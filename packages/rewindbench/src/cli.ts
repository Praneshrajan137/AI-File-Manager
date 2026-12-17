#!/usr/bin/env node
/**
 * rewindbench CLI.
 *   rewindbench run --adapters none,shadow-git,jj,oops-agent,bashward,pitrrwnd --scenarios all --out results [--json] [--keep-sandbox] [--seed 42]
 *   rewindbench list
 *   rewindbench repro <S2w|S5|S6|S8|S9|S10|S11>
 *
 * Exit 0 (for run): harness succeeded (even if safety nets failed).
 * Exit 1: internal error or `none` control failed to destroy target data.
 * Exit 2: usage error.
 */

import * as fsp from 'fs/promises';
import * as path from 'path';
import { ADAPTER_FACTORIES, resolveAdapterIds } from './adapters';
import { toMarkdown } from './report';
import { formatRepro, listReproIds } from './repro';
import { runMatrix } from './runner';
import { SCENARIOS, selectScenarios } from './scenarios';
import { REWINDBENCH_VERSION } from './version';

interface RunArgs {
  adapters: string[];
  scenarios: string[] | 'all';
  out: string;
  json: boolean;
  keepSandbox: boolean;
  seed: number;
}

const USAGE = `rewindbench ${REWINDBENCH_VERSION}
Usage:
  rewindbench run [--adapters none,shadow-git,jj,oops-agent,bashward,pitrrwnd] [--scenarios all|S1,S4] [--out results] [--json] [--keep-sandbox] [--seed 42]
  rewindbench list
  rewindbench repro <${listReproIds().join('|')}>`;

function parseRunArgs(argv: string[]): RunArgs {
  const args: RunArgs = {
    adapters: Object.keys(ADAPTER_FACTORIES),
    scenarios: 'all',
    out: 'results',
    json: false,
    keepSandbox: false,
    seed: 42,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = (): string => {
      const v = argv[i + 1];
      if (v === undefined) throw new Error(`Missing value for ${a}`);
      i += 1;
      return v;
    };
    if (a === '--adapters') args.adapters = next().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--scenarios') {
      const v = next();
      args.scenarios = v === 'all' ? 'all' : v.split(',').map((s) => s.trim()).filter(Boolean);
    } else if (a === '--out') args.out = next();
    else if (a === '--json') args.json = true;
    else if (a === '--keep-sandbox') args.keepSandbox = true;
    else if (a === '--seed') args.seed = Number.parseInt(next(), 10);
    else throw new Error(`Unknown argument ${a}`);
  }
  return args;
}

async function cmdList(): Promise<number> {
  const lines: string[] = [`rewindbench ${REWINDBENCH_VERSION} (${process.platform}/${process.arch})`, '', 'Adapters:'];
  for (const [id, make] of Object.entries(ADAPTER_FACTORIES)) {
    const adapter = make();
    const avail = await adapter.available();
    const status = avail.ok ? `available (${avail.version ?? 'ok'})` : `unavailable (${avail.reason ?? 'unknown'})`;
    lines.push(`  - ${id.padEnd(11)} ${status} — ${adapter.label}`);
  }
  lines.push('', 'Scenarios:');
  for (const s of SCENARIOS) {
    lines.push(`  - ${s.id.padEnd(4)} ${s.description}`);
  }
  process.stdout.write(`${lines.join('\n')}\n`);
  return 0;
}

async function cmdRepro(argv: string[]): Promise<number> {
  const id = argv[0];
  if (!id) {
    console.error(`Missing scenario ID. Available repros: ${listReproIds().join(', ')}\n${USAGE}`);
    return 2;
  }
  const out = formatRepro(id);
  if (!out) {
    console.error(`No built-in standalone repro for "${id}". Available repros: ${listReproIds().join(', ')}`);
    return 2;
  }
  process.stdout.write(out);
  return 0;
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const cmd = argv[0] ?? '';
  if (cmd === '--help' || cmd === '-h' || cmd === 'help') {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (cmd === 'list') return cmdList();
  if (cmd === 'repro') return cmdRepro(argv.slice(1));
  if (cmd !== 'run') {
    console.error(USAGE);
    return 2;
  }

  let args: RunArgs;
  try {
    args = parseRunArgs(argv.slice(1));
    resolveAdapterIds(args.adapters);
  } catch (error: unknown) {
    console.error(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    return 2;
  }

  const scenarios = selectScenarios(args.scenarios);
  console.error(`rewindbench ${REWINDBENCH_VERSION}: ${scenarios.length} scenario(s) x ${args.adapters.length} adapter(s) on ${process.platform}`);
  const summary = await runMatrix({
    adapters: args.adapters,
    scenarios,
    seed: args.seed,
    keepSandbox: args.keepSandbox,
    log: (line) => console.error(line),
  });

  const outDir = path.resolve(args.out);
  await fsp.mkdir(outDir, { recursive: true });
  await fsp.writeFile(path.join(outDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  const md = toMarkdown(summary);
  await fsp.writeFile(path.join(outDir, 'summary.md'), md);
  if (args.json) process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  else process.stdout.write(md);

  console.error(`\nWrote ${path.join(outDir, 'summary.json')} and summary.md`);
  if (!summary.harnessOk) {
    console.error(`Harness self-check FAILED:\n- ${summary.harnessProblems.join('\n- ')}`);
    return 1;
  }
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
