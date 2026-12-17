# rewindbench

**A neutral, adversarial test harness for AI coding-agent filesystem safety nets.**

AI coding agents (Claude Code, Codex, Cursor, Gemini CLI, …) mostly destroy files through **shell execution**: `rm -rf`, scripts that traverse Windows junctions, `git clean -fdx`, truncating redirects, same-size overwrite renames. Safety nets (`oops-agent`, `bashward`, `pitrrwnd`, `jj`, shadow-git) claim they can roll back mistakes, yet nobody verifies those claims adversarially across Linux, Windows, and macOS.

`rewindbench` replays real incident mechanisms inside isolated temp sandboxes and verifies, byte for byte via `lstat`-only SHA-256 manifests, what each safety net actually restores.

> [!CAUTION]
> `rewindbench` runs **genuinely destructive commands**. Every scenario executes inside a fresh `mkdtemp` sandbox under `os.tmpdir()`. A fail-closed containment guard (`sandbox.ts`) refuses any path outside the sandbox and refuses any sandbox missing its per-run sentinel. Never disable the guard.

## Quick Start

```bash
# Build
npx tsc -p packages/rewindbench

# Run unit tests (lightweight, safe locally)
npx jest -c packages/rewindbench/jest.config.js --runInBand

# List adapters (with live availability) and scenarios (S1..S11)
node packages/rewindbench/dist/cli.js list

# Run a single safe smoke cell inside os.tmpdir()
node packages/rewindbench/dist/cli.js run --adapters none --scenarios S1 --out results

# Print a standalone 1-command failure repro recipe (no harness required)
node packages/rewindbench/dist/cli.js repro S6 --adapter oops-agent
```

## CLI Commands

| Command | Purpose |
| --- | --- |
| `rewindbench run [opts]` | Run the OS × adapter × scenario matrix (`--adapters`, `--scenarios all\|S1,S6`, `--out`, `--json`, `--keep-sandbox`, `--seed 42`) |
| `rewindbench list` | Print supported adapters (live availability + version) and all scenarios (`S1..S11`) |
| `rewindbench repro <id>` | Output a self-contained minimal 1-command reproduction script for scenarios like `S2w`, `S5`, `S6`, `S7`, `S8`, `S9`, `S10`, `S11` |

Exit codes for `run`:
- `0` — harness executed cleanly (even if safety nets failed recovery).
- `1` — internal harness error, invalid disaster, or the `none` control failed to destroy target data.
- `2` — invalid CLI usage.

## Adapters & Environment Overrides

| Adapter ID | What it wraps | Override env var |
| --- | --- | --- |
| `none` | Control baseline (proves every disaster actually destroys bytes) | — |
| `shadow-git` | Generic `GIT_DIR` + `GIT_WORK_TREE` baseline technique (not a vendor product) | — |
| `jj` | Jujutsu (`jj st` / `jj op restore`) | `REWINDBENCH_JJ_BIN` |
| `oops-agent` | `theturuk/oops-agent` (`PreToolUse`/`PostToolUse` hook + `oops undo`) | `REWINDBENCH_OOPS_SCRIPT` |
| `bashward` | `bashward` Rust `PreToolUse` Bash-heuristic rewind CLI (Unix-only) | `REWINDBENCH_BASHWARD_BIN` |
| `pitrrwnd` | `SuperMarioYL/pitrrwnd` (`pitr savepoint` / `pitr rewind`, manual CLI) | `REWINDBENCH_PITR_BIN` |

## Scoring & Disclosure

See [METHODOLOGY.md](./METHODOLOGY.md) (`v0.3`) for exact formulas and pre-registered rules:
- **Workspace RR (`WS RR`) vs Total RR** (`outside-root` / `dot-git` separated cleanly)
- **Collateral Damage (`CD`)**, **Residue**, **POSIX Modes (`metadataMismatches`)**, **Silent Partial Restore (`SPR` / `WS SPR`)**, and **p50/p95 hook latency**
- **14-day coordinated disclosure policy** prior to publishing benchmark comparisons.

License: Apache-2.0.
