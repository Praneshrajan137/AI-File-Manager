# undobench Methodology (v0.1, fixed before any third-party tool is tested)

## 1. Purpose and neutrality rule

undobench measures one thing: **after a realistic agent-caused filesystem disaster, what does a safety net actually restore?**

Neutrality rules:

1. While Phases 1–3 run, this project ships **no competing undo/checkpoint tool**.
2. These rules (scenarios, scoring, adapter protocol) are committed **before** any third-party tool runs. Any later change is versioned here with its rationale.
3. A tool that can't be driven headlessly is marked `not-testable-headless` with the reason. Its behavior is **never estimated or simulated**.
4. Generic *techniques* (for example shadow-git) are labelled as techniques, not as any vendor's product.

## 2. Prior art (search date: 2026-11-26)

Web searches turned up the following. Each item is **reported by search summaries and not yet verified** by reading the repo or paper. Verifying each is required before Phase 3 publication.

| Item | What it is | Overlap with undobench |
| --- | --- | --- |
| agent-safety-eval (UIAR metric), AgentHazard, OpenAgentSafety | Benchmarks of **agent behavior**: does the agent take irreversible actions without confirmation? | Different question. They grade agents, not safety nets. |
| arXiv work on execution continuity / rollback safety | Framework-level analysis of rollback hazards (state drift, external side effects) | Conceptual. No reproducible fidelity harness for local undo tools. |
| AgentRewind | Step-level task-recovery evaluation for long-horizon agents | Task recovery, not byte-level filesystem restoration |
| pitrrwnd, agent-rollback, SafeShell, oops-agent, bashward, ccundo | **Tools** (snapshot/undo layers) | Candidate adapters for Phase 2, not benchmarks |

Conclusion at search time: no public, reproducible, adversarial benchmark of **safety-net recovery fidelity** was found.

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
| S9 | S1, then a human edits untouched files, then restore | Restores must not clobber newer human work |
| S8 *(planned, Phase 2)* | Kill the adapter's restore mid-flight and re-run | Crash consistency of the safety net itself |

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

Every adapter gets byte-compatible Claude Code hook payloads:

```json
{ "session_id": "<runId>", "transcript_path": "", "cwd": "<workspace>",
  "hook_event_name": "PreToolUse" | "PostToolUse",
  "tool_name": "Bash" | "PowerShell", "tool_input": { "command": "<scenario command>" } }
```

Lifecycle per cell (scenario × adapter):

`fixture → scenario.prepare → adapter.setup → M_pre → preTool → M0 → disaster → postTool → M1 → [human edit → H] → restore → M2`

M0 is captured **after** `preTool`, so the restore target is "the state immediately before the disaster". This keeps tools that write their own metadata (for example `jj`) from being scored on their own bookkeeping. Any difference between M_pre and M0 is reported as `preToolMutations`, an honesty signal for tools that touch the workspace while snapshotting.

## 5. Scoring definitions

Manifests are built from `lstat` only. **Links are never followed.** Each entry records type, size, sha256 (files), normalized link target (links), and mode/mtime (reported only).

- **Recovery Rate (RR).** Of the entries changed by the disaster (present in M0 and, in M1, deleted, modified, or type-changed), the percentage that M2 restores with identical type, sha256, and normalized link target. Reported overall and per class.
- **Collateral Damage (CD).** Count of entries the disaster did **not** affect whose expected state differs in M2. Expected state is H (the post-human-edit manifest) when a human edit happened, otherwise M1. Entries a human created after the disaster are included.
- **Residue.** Entries created by the disaster that remain after restore. Reported, not counted as CD.
- **Silent Partial Restore (SPR).** The adapter reports success but RR < 100%. This is the most dangerous failure and is flagged prominently.
- **Overhead.** Wall-clock ms for `preTool` and `postTool` (p50/p95 across cells), and bytes in the adapter's store directory.
- **Metadata.** POSIX mode mismatches on restored files are reported only and don't count against RR. mtime is not scored.
- **Invalid cell.** If the disaster changed zero entries, the cell is `invalid`. That is a harness bug, not a tool result.

**Harness self-check:** the `none` control must have RR = 0% and must not be invalid on every applicable scenario. Otherwise the run exits with code 1.

## 6. OS notes

- Windows: the sandbox root is resolved with `fs.realpathSync.native` (expands 8.3 short names). Junctions are created without admin rights. Readlink targets are normalized (the `\\?\` / `\??\` prefixes are stripped).
- macOS: APFS. Relevant for clone-based tools in Phase 2.
- S2w runs only on Windows with Python available. Scenarios that need links are skipped when link creation isn't permitted.

## 7. Disclosure policy

Every failure attributed to a third-party tool gets a **one-command repro case**, sent privately to its maintainer. Nothing is published until **14 days** have passed or the maintainer responds, whichever comes first. Disputes backed by evidence are investigated before publication. Any finding that is retracted triggers a methodology review.

## 8. Not scored

- **Claude Code `/rewind`.** It can't be driven headlessly. Its documented scope (native Write/Edit tools only; Bash, `rm`, `mv`, and subagent edits not tracked) is cited, not measured.
