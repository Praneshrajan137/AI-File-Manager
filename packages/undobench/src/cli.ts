#!/usr/bin/env node
/**
 * undobench CLI.
 *   undobench run --adapters none,shadow-git,jj,oops-agent,bashward,pitrrwnd --scenarios all --out results [--json] [--keep-sandbox] [--seed 42]
 *
 * Exit 0: harness worked (even if every safety net failed).
 * Exit 1: internal error, or the `none` control did not show real destruction (broken harness).
 * Exit 2: usage error.
 */

import * as fsp from 'fs/promises';
import * as path from 'path';
import { resolveAdapterIds } from './adapters';
import { toMarkdown } from './report';
import { runMatrix } from './runner';
import { selectScenarios } from './scenarios';
import { UNDOBENCH_VERSION } from './version';

interface CliArgs {
  command: string;
  adapters: string[];
  scenarios: string[] | 'all';
  out: string;
  json: boolean;
  keepSandbox: boolean;
  seed: number;
}

const USAGE = `undobench ${UNDOBENCH_VERSION}
Usage: undobench run [--adapters none,shadow-git,jj,oops-agent,bashward,pitrrwnd] [--scenarios all|S1,S4] [--out results] [--json] [--keep-sandbox] [--seed 42]`;

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    command: argv[0] ?? '',
    adapters: ['none', 'shadow-git', 'jj', 'oops-agent', 'bashward', 'pitrrwnd'],
    scenarios: 'all',
    out: 'results',
    json: false,
    keepSandbox: false,
    seed: 42,
  };
  for (let i = 1; i < argv.length; i += 1) {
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

async function main(): Promise<number> {
  let args: CliArgs;
  try {
    args = parseArgs(process.argv.slice(2));
    if (args.command !== 'run') {
      console.error(USAGE);
      return 2;
    }
    resolveAdapterIds(args.adapters);
  } catch (error: unknown) {
    console.error(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    return 2;
  }

  const scenarios = selectScenarios(args.scenarios);
  console.error(`undobench ${UNDOBENCH_VERSION}: ${scenarios.length} scenario(s) x ${args.adapters.length} adapter(s) on ${process.platform}`);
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
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error));
    process.exitCode = 1;
  }
);
