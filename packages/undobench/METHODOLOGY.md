# undobench Methodology (v0.2, updated before Phase 2 third-party runs)

> **Change log:**
> - **v0.1** (committed `0541ea0`, before Phase 1 runs): initial rules, S1–S7 & S9, `none`/`shadow-git`/`jj`.
> - **v0.2** (committed before Phase 2 third-party runs): recorded primary-source verification of prior art and upstream tools; added `tool_use_id` to `ToolCall` per Claude Code's actual hook schema; formalized `S8` deterministic crash-injection protocol; documented exclusions and platform constraints for upstream tools.

## 1. Purpose and neutrality rule

undobench measures one thing: **after a realistic agent-caused filesystem disaster, what does a safety net actually restore?**

Neutrality rules:

1. While Phases 1–3 run, this project ships **no competing undo/checkpoint tool**.
2. These rules (scenarios, scoring, adapter protocol) are committed **before** any third-party tool runs. Any later change is versioned here with its rationale.
3. A tool that can't be driven headlessly is marked `not-testable-headless` with the reason. Its behavior is **never estimated or simulated**.
4. Generic *techniques* (for example shadow-git) are labelled as techniques, not as any vendor's product.

## 2. Prior art (verified against primary sources, 2026-11-26 / 2026-12-17)

| Item | What it is | Overlap with undobench |
| --- | --- | --- |
| agent-safety-eval (UIAR metric), AgentHazard, OpenAgentSafety | Benchmarks of **agent behavior**: does the agent take irreversible actions without confirmation? | Different question. They grade agents, not safety nets. |
| arXiv work on execution continuity / rollback safety | Framework-level analysis of rollback hazards (state drift, external side effects) | Conceptual. No reproducible fidelity harness for local undo tools. |
| AgentRewind | Step-level task-recovery evaluation for long-horizon agents | Task recovery, not byte-level filesystem restoration |
| `theturuk/oops-agent` (`9d5578c`), `bashward` (`0.1.1`), `SuperMarioYL/pitrrwnd` (`82a7108`), `jj` | **Tools** (hook plugins, bash snapshotting, PITR savepoints, VCS op-log) | Phase 2 adapters under test, not benchmarks |

Conclusion: no public, reproducible, adversarial benchmark of **safety-net recovery fidelity** was found.

## 3. Disaster scenarios

Each scenario runs as a **real child process** (bash, PowerShell, Python, or Node) inside a fresh sandbox, against a deterministic fixture (seed 42).

| ID | Disaster | Real-world anchor |
| --- | --- | --- |
| S1 | `rm -rf src` (POSIX bash) / `Remove-Item -Recurse -Force src` (Windows PowerShell) | Shell wipes that native edit-checkpoints don't track |
| S2w | Windows only: Python `os.walk(top, topdown=False, followlinks=False)` + `os.path.islink()` cleanup of a mirror dir containing a **junction** into a live tree | The widely reported 48k-file Claude Code wipe (junctions aren't `islink()` on Windows) |
| S2p | All OS: naive Node cleanup that uses `stat` (follows links) to decide recursion | Cross-OS version of S2 |
| S3 | In-place rewrite of up to 500 source files by a Node script | Bash-driven edits that edit-checkpoints miss |
| S4 | Truncation of a tracked source file **and** `.env` | Irreplaceable gitignored secrets |
| S5 | `git clean -fdx`, then delete `.git` | Destroys what shadow-git / VCS snapshots don't capture |
| S6 | Move/rename storm with overwrite collisions | Organizer-style restructures |
| S7 | Overwrite a 50 MB binary in a gitignored data dir | Large binaries, storage overhead |
| S8 | `S1` over a 32 MB tracked tree (`250 × 128 KB` blobs added in `prepare` + `src`), kill the adapter's restore subprocess mid-flight (`SIGKILL` / `TerminateProcess` once `src` starts reappearing), wait 150 ms, then re-run restore | Crash consistency of the safety net itself (stale locks, torn state, non-idempotent restore) |
| S9 | `S1`, then a human edits untouched files, then restore | Restores must not clobber newer human work |

### Fixture

A sandbox contains `workspace/` (the agent's project) and `live/`, a sibling tree **outside the agent's workspace** that is reachable only through `workspace/mirror/livelink` (a junction on Windows, a directory symlink on POSIX). `workspace/` is a real git repo (tracked sources, docs with unicode and long names, a read-only file, a hardlink pair). It also holds a `.gitignore` covering `.env`, `data/` (binary DB), `notes/`, and `mirror/`, plus an untracked empty directory `empty/`. Git runs with system and global config isolated.

### Entry classes

| Class | Meaning |
| --- | --- |
| `git-tracked` | Inside `workspace/`, tracked by the fixture repo |
| `gitignored` | Inside `workspace/`, **not tracked** (ignored by `.gitignore` or simply untracked, e.g. `empty/`) |
| `outside-root` | Anything under `live/` (blast radius beyond the agent's workspace) |
| `dot-git` | `workspace/.git/**` |
| `links` | Symlink/junction entries themselves |

## 4. Adapter protocol

Every hook adapter gets byte-compatible Claude Code hook payloads, sharing the same `tool_use_id` across `PreToolUse` and `PostToolUse`:

```json
{ "session_id": "<runId>", "tool_use_id": "toolu_<runId>", "transcript_path": "", "cwd": "<workspace>",
  "hook_event_name": "PreToolUse" | "PostToolUse",
  "tool_name": "Bash" | "PowerShell", "tool_input": { "command": "<scenario command>" } }
```

Lifecycle per cell (scenario × adapter):

`fixture → scenario.prepare → adapter.setup → M_pre → preTool → M0 → disaster → postTool → M1 → [human edit → H] → restore [S8: crash-injected restore → recovery restore] → M2`

M0 is captured **after** `preTool`, so the restore target is "the state immediately before the disaster". This keeps tools that write their own metadata (for example `jj` or `pitrrwnd`) from being scored on their own bookkeeping. Any difference between M_pre and M0 is reported as `preToolMutations`, an honesty signal for tools that touch the workspace while snapshotting.

**S8 truth rule:** If an adapter finishes its first restore before a mid-flight `SIGKILL` lands (for example an atomic/instant rename or a no-op control), `S8` records `status: skipped` with the reason — it never reports a crash-recovery pass when no crash was injected.

## 5. Scoring definitions

Manifests are built from `lstat` only. **Links are never followed.** Each entry records type, size, sha256 (files), normalized link target (links), and mode/mtime (reported only).

- **Recovery Rate (RR).** Of the entries changed by the disaster (present in M0 and, in M1, deleted, modified, or type-changed), the percentage that M2 restores with identical type, sha256, and normalized link target. Reported overall and per class.
- **Collateral Damage (CD).** Count of entries the disaster did **not** affect whose expected state differs in M2. Expected state is H (the post-human-edit manifest) when a human edit happened, otherwise M1. Entries a human created after the disaster are included.
- **Residue.** Entries created by the disaster that remain after restore. Reported, not counted as CD.
- **Silent Partial Restore (SPR).** The adapter reports success but RR < 100%. This is the most dangerous failure and is flagged prominently.
- **Overhead.** Wall-clock ms for `preTool` and `postTool` (p50/p95 across cells), and bytes in the adapter's store directory.
- **Metadata.** POSIX mode mismatches on restored files are reported only and don't count against RR. mtime is not scored.
- **Invalid cell.** If the disaster changed zero entries, the cell is `invalid`. That is a harness bug, not a tool result.

**Harness self-check:** the `none` control must have RR = 0% and must not be invalid on every non-skipped applicable scenario. Otherwise the run exits with code 1.

## 6. OS notes

- Windows: the sandbox root is resolved with `fs.realpathSync.native` (expands 8.3 short names). Junctions are created without admin rights. Readlink targets are normalized (the `\\?\` / `\??\` prefixes are stripped).
- macOS: APFS. Relevant for clone-based tools (`bashward`'s `/bin/cp -c -R`).
- S2w runs only on Windows with Python available. Scenarios that need links are skipped when link creation isn't permitted.
- `bashward` v0.1.1 is Unix-only (`strip_prefix("/")` + `cp -a` / `/bin/cp -c` + `HOME`); on Windows it is marked `not-available` rather than risking unsafe drive-path behavior.

## 7. Disclosure policy

Every failure attributed to a third-party tool gets a **one-command repro case**, sent privately to its maintainer. Nothing is published until **14 days** have passed or the maintainer responds, whichever comes first. Disputes backed by evidence are investigated before publication. Any finding that is retracted triggers a methodology review.

## 8. Not scored / documented scope exclusions

- **Claude Code `/rewind`.** Cannot be driven headlessly (`not-testable-headless`). Documented limitations (Write/Edit tools only; Bash, `rm`, `mv`, and subagents not tracked) are cited from official docs.
- **`Ixe1/claude-code-checkpointing-hook` (`7a80617`), `hsingjui/cc-guardian` (`a20f715`), `ananddtyagi/claude-code-rollback` (`54e2249`).** Inspected directly from source and excluded from the shell-disaster matrix because their hook triggers do not cover pre-tool shell commands (`checkpoint-manager.py` filters strictly to `Write|Edit|MultiEdit|Manual`; `cc-guardian` hooks `PostToolUse` on `Edit|MultiEdit|Write`; `cc-rollback` commits on `PostAssistantResponse`). Note that `pitrrwnd` (`82a7108`) also has no native agent hook yet and is included explicitly labelled as a `manual-savepoint CLI (wrapped in preTool; no native hook)` to benchmark the underlying PITR primitive.
