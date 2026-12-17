# undobench

**A neutral, adversarial test harness for AI-agent safety nets.**

Coding agents (Claude Code, Codex, Cursor, Gemini CLI, …) destroy data mostly through the **shell**: `rm -rf`, cleanup scripts that walk into Windows junctions, `git clean -fdx`, truncating redirects. A growing number of "undo" layers promise to bring that data back: native checkpoints, shadow-git snapshots, `jj`, and third-party hook tools. Nobody verifies those promises.

`undobench` replays real incident mechanisms inside throwaway sandboxes and measures, byte for byte, what each safety net actually restores.

> [!CAUTION]
> undobench runs **genuinely destructive commands**. Every scenario runs inside a fresh `mkdtemp` sandbox under the OS temp directory. A fail-closed guard refuses any path outside the sandbox and refuses any sandbox that isn't under `os.tmpdir()` or lacks its per-run sentinel file. Never modify the guard.

## Usage

```bash
npx tsc -p packages/undobench
node packages/undobench/dist/cli.js run --adapters none,shadow-git,jj --scenarios all --out results
```

Options:

| Flag | Meaning |
| --- | --- |
| `--adapters a,b` | Safety nets to test (`none`, `shadow-git`, `jj`, `oops-agent`, `bashward`, `pitrrwnd`) |
| `--scenarios S1,S4\|all` | Disaster scenarios (see METHODOLOGY) |
| `--out dir` | Writes `summary.json` and `summary.md` |
| `--json` | Also print the JSON summary to stdout |
| `--keep-sandbox` | Keep sandboxes for inspection (they stay in the temp directory) |

Exit code is `0` when the harness itself works, **even if every safety net fails**. It is `1` only on an internal error or if the `none` control fails to show real destruction. That would mean the harness is broken.

## What gets measured

See [METHODOLOGY.md](./METHODOLOGY.md) for the scoring rules, which were fixed before any third-party tool was tested: Recovery Rate per entry class, Collateral Damage, Residue, Silent Partial Restore, and overhead.

## Status

Phase 2: adds third-party adapters (`oops-agent`, `bashward`, `pitrrwnd`) over real CLI / Claude Code hook contracts plus crash-consistency scenario `S8` and CI `jj` installation. Results are **not published** until the 14-day maintainer disclosure process in METHODOLOGY completes.

License: Apache-2.0.
