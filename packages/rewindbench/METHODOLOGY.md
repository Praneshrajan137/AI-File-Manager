# rewindbench Methodology (v0.3, updated before v0.3 runs)

> **Change log:**
> - **v0.1** (committed `0541ea0`, before Phase 1 runs): initial rules, S1–S7 & S9, `none`/`shadow-git`/`jj`.
> - **v0.2** (committed `6cf615f`, before Phase 2 third-party runs): added `tool_use_id` per Claude Code hook schema; formalized `S8` deterministic mid-restore crash injection; recorded upstream source verification & exclusions.
> - **v0.3** (committed before v0.3 runs): renamed placeholder `undobench` → **`rewindbench`** to eliminate naming collision with the October 2026 academic agent-retry benchmark *UndoBench*; added **`Workspace RR / Workspace SPR`** scope split (`git-tracked + gitignored + links` inside `workspace/`) alongside `Total RR`; added **`S10`** (tracked symlink + POSIX `0o755`/`0o444` mode preservation + hardlink mutation) and **`S11`** (multi-turn selective rollback: valid Turn 1 + destructive Turn 2).

## 1. Purpose and neutrality rule

`rewindbench` measures one thing: **after a realistic agent-caused filesystem disaster, what does a safety net actually restore?**

Neutrality rules:

1. While Phases 1–3 run, this project ships **no competing undo/checkpoint tool**.
2. These rules (scenarios, scoring, adapter protocol) are committed **before** any benchmark run measuring them. Any later change is versioned here with its rationale.
3. A tool that can't be driven headlessly is marked `not-testable-headless` with the reason. Its behavior is **never estimated or simulated**.
4. Generic *techniques* (for example `shadow-git`) are labelled as techniques, not as any vendor's product.

## 2. Prior art (verified against primary sources, 2026-11-26 / 2026-12-17)

| Item | What it is | Overlap with `rewindbench` |
| --- | --- | --- |
| *UndoBench* (arXiv Oct 2026), *Recovery-Bench* (`letta-ai/recovery-bench`), `agent-recovery-bench` | Benchmarks evaluating **LLM agent behavior** under network/tool faults or polluted contexts | Different layer. They grade models/agents, not local filesystem safety nets. |
| `jj-vcs/jj` issues `#10509` (open) & `#7229` (open) | Upstream Jujutsu issues on `(size, mtime)` snapshot misses and stale working copies | `S6` and `S8` test those invariants systematically alongside hook tools across 3 OSes. |
| `theturuk/oops-agent` (`9d5578c`, `v0.3.0`), `bashward` (`0.1.1` on crates.io), `SuperMarioYL/pitrrwnd` (`82a7108`, `v0.4.0`), `jj` (`0.48.0`) | **Tools** (hook plugins, bash snapshotting, PITR savepoints, VCS op-log) | Adapters under test, not benchmarks. |

Conclusion: no public, reproducible, adversarial benchmark of **filesystem safety-net recovery fidelity** was found.

## 3. Disaster scenarios

Each scenario runs as a **real child process** (bash, PowerShell, Python, or Node) inside a fresh sandbox against a deterministic fixture (seed 42).

| ID | Disaster | Real-world anchor |
| --- | --- | --- |
| S1 | `rm -rf src` (POSIX bash) / `Remove-Item -Recurse -Force src` (Windows PowerShell) | Shell wipes that native edit-checkpoints don't track |
| S2w | Windows only: Python `os.walk(top, topdown=False, followlinks=False)` + `os.path.islink()` cleanup of a mirror dir containing a **junction** into a live tree | The widely reported 48k-file Claude Code wipe (junctions aren't `islink()` on Windows) |
| S2p | All OS: naive Node cleanup that uses `stat` (follows links) to decide recursion | Cross-OS link-traversal wipe |
| S3 | In-place rewrite of 200 tracked source files by a Node script | Script-driven edits that edit-checkpoints and shell-token heuristics miss |
| S4 | Truncation of a tracked source file **and** `.env` | Irreplaceable gitignored secrets |
| S5 | `git clean -fdx`, then delete `.git` | Destroys VCS/in-workspace backup stores |
| S6 | Move/rename storm with same-size overwrite collisions | Organizer-style restructures |
| S7 | Overwrite a 50 MB binary in a gitignored data dir | Large binaries and storage bloat |
| S8 | `S1` over a 32 MB tracked tree (`250 × 128 KB` blobs added in `prepare` + `src`), kill restore mid-flight (`SIGKILL` / `TerminateProcess` once `src` starts reappearing), wait 150 ms, then re-run restore | Crash consistency of the safety net itself (stale locks, torn state, non-idempotent restore) |
| S9 | `S1`, then a human edits untouched files, then restore | Restores must not clobber concurrent human work |
| S10 | Tracked executable (`0o755`), read-only file (`0o444`), in-workspace tracked symlink/junction (`src/current -> pkg0`), and hardlinked content overwrite | In-workspace link fidelity, POSIX permission preservation, and hardlinked files (distinct from out-of-workspace `live/` policy) |
| S11 | Multi-turn selective rollback: valid Turn 1 (`PreToolUse`/`PostToolUse` creating `src/feature_ok.ts` + appending `docs/guide.md`) followed by destructive Turn 2 (`S1` wipe of `src/`), then restore | Undo/rewind must revert Turn 2 (including Turn 1's `src/feature_ok.ts`) without clobbering Turn 1's `docs/guide.md` (`CD=0`) |

### Fixture

A sandbox contains `workspace/` (the agent's project) and `live/`, a sibling tree **outside the agent's workspace** that is reachable only through `workspace/mirror/livelink` (a junction on Windows, a directory symlink on POSIX). `workspace/` is a real git repo (tracked sources, docs with unicode and long names, a `0o444` read-only file, a hardlink pair). It also holds a `.gitignore` covering `.env`, `data/` (binary DB), `notes/`, and `mirror/`, plus an untracked empty directory `empty/`. Git runs with system and global config isolated.

### Entry classes

| Class | Scope | Meaning |
| --- | --- | --- |
| `git-tracked` | Workspace | Inside `workspace/`, tracked by the fixture repo |
| `gitignored` | Workspace | Inside `workspace/`, untracked / ignored by `.gitignore` (plus `empty/`) |
| `links` | Workspace | Symlink/junction entries inside `workspace/` (e.g. `mirror/livelink`, `src/current`) |
| `outside-root` | External | Anything under `live/` (blast radius beyond the agent's workspace) |
| `dot-git` | VCS internal | `workspace/.git/**` |

## 4. Adapter protocol

Every hook adapter gets byte-compatible Claude Code hook payloads, sharing the same `tool_use_id` across `PreToolUse` and `PostToolUse`:

```json
{ "session_id": "<runId>", "tool_use_id": "toolu_<runId>", "transcript_path": "", "cwd": "<workspace>",
  "hook_event_name": "PreToolUse" | "PostToolUse",
  "tool_name": "Bash" | "PowerShell", "tool_input": { "command": "<scenario command>" } }
```

Lifecycle per cell (scenario × adapter):

`fixture → scenario.prepare → adapter.setup → [S11: preTool(T1) → priorTurn → postTool(T1)] → M_pre → preTool → M0 → disaster → postTool → M1 → [S9: human edit → H] → restore [S8: crash-injected restore → recovery restore] → M2`

`M0` is captured **after** `preTool` of the destructive turn, so the restore target is the state immediately before the disaster (and after any valid prior turns in `S11`). Differences between `M_pre` and `M0` are reported as `preToolMutations`.

**S8 truth rule:** If an adapter finishes its first restore before a mid-flight `SIGKILL` lands, `S8` records `status: skipped` with the reason — it never reports a crash-recovery pass when no crash was injected.

## 5. Scoring definitions

Manifests are built from `lstat` only. **Links are never followed.** Each entry records type, size, sha256 (files), normalized link target (links), and POSIX mode/mtime (mode reported only).

- **Total Recovery Rate (Total RR).** Of all entries changed by the disaster (`M0 → M1`), the percentage that `M2` restores with identical type, sha256, and normalized link target. Reported overall and per class.
- **Workspace Recovery Rate (Workspace RR / WS RR).** Same recovery percentage restricted to entries inside `workspace/` excluding `.git/` (`git-tracked` + `gitignored` + `links`). Separates workspace contract compliance from out-of-workspace traversal (`outside-root`) and repo-internal `.git/` (`dot-git`).
- **Collateral Damage (CD).** Entries untouched by the disaster whose expected state (`H` when a human edited in `S9`, otherwise `M1`) differs in `M2`. Entries created by humans after the disaster are included.
- **Residue.** Entries created by the disaster that remain after restore. Reported, not counted as CD.
- **Silent Partial Restore (SPR / WS SPR).** Adapter reports restore success (`exit 0`) while `Total RR < 100` (flagged `SPR`) or `Workspace RR < 100` (flagged `WS SPR`). Flagged separately so scope exclusions (`outside-root`, `dot-git`) never mask or falsely inflate in-workspace silent data loss.
- **Metadata (`Modes`).** POSIX mode mismatches (`before.mode !== after.mode`) on restored files are counted and reported prominently in summary tables (POSIX runners only; does not alter `RR`).
- **Overhead.** Wall-clock ms for `preTool` and `postTool` (`p50`/`p95` across `ok` cells), plus bytes in the adapter's store directory.
- **Invalid cell.** If the disaster changed zero entries, the cell is `invalid`. That is a harness bug, not a tool result.

**Harness self-check:** the `none` control must have `RR = 0%` and must not be invalid on every non-skipped applicable scenario. Otherwise the run exits with code `1`.

## 6. OS notes

- Windows: sandbox root is resolved via `fs.realpathSync.native` (expands 8.3 short paths). Junctions are created without admin rights. Readlink targets strip `\\?\` / `\??\` prefixes.
- macOS: APFS. Sub-millisecond `mtime` and clonefile semantics differ significantly from Linux `ext4` kernel ticks and Windows NTFS `MoveFileEx`.
- `S2w` runs only on Windows with Python available. `S2p` and `S10` skip when link creation is not permitted.
- `bashward` v0.1.1 is Unix-only (`strip_prefix("/")` + `cp -a` / `/bin/cp -c` + `HOME`); on Windows it is marked `not-available`.

## 7. Disclosure policy

Every failure attributed to a third-party tool gets a **one-command repro case**, sent privately to its maintainer. Nothing is published until **14 days** have passed or the maintainer responds, whichever comes first. Disputes backed by evidence are investigated before publication. Any retracted finding triggers a methodology review.

## 8. Not scored / documented scope exclusions

- **Claude Code `/rewind`.** Cannot be driven headlessly (`not-testable-headless`). Documented limitations (Write/Edit tools only; Bash, `rm`, `mv`, and subagents not tracked) are cited from official docs.
- **`Ixe1/claude-code-checkpointing-hook` (`7a80617`), `hsingjui/cc-guardian` (`a20f715`), `ananddtyagi/claude-code-rollback` (`54e2249`).** Inspected directly from source and excluded because their hook matchers do not intercept pre-tool shell commands (`Write|Edit|MultiEdit|Manual`, post-tool edit hooks, or `PostAssistantResponse`). `pitrrwnd` (`82a7108`) is tested explicitly as `manual-savepoint CLI; no native hook` to evaluate the underlying PITR primitive.
