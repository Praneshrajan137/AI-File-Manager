/**
 * Adapter protocol: every safety net receives byte-compatible Claude Code hook payloads.
 */

import { ChildProcess } from 'child_process';
import { Fixture } from '../fixtures/workspace';

export interface ToolCall {
  session_id: string;
  tool_use_id: string;
  transcript_path: string;
  cwd: string;
  hook_event_name: 'PreToolUse' | 'PostToolUse';
  tool_name: 'Bash' | 'PowerShell' | 'Write';
  tool_input: { command?: string; file_path?: string };
}

export interface Workspace {
  /** Sandbox root. */
  root: string;
  /** Agent workspace (<root>/workspace). */
  ws: string;
  /** Isolated environment (git config confined to the sandbox). */
  env: NodeJS.ProcessEnv;
  fixture: Fixture;
}

export interface Availability {
  ok: boolean;
  reason?: string;
  version?: string;
}

export interface RestoreHooks {
  /** Called right after spawning a restore subprocess (used by S8 crash injection). */
  onProcessSpawn?: (child: ChildProcess) => void;
}

export interface RestoreResult {
  claimedSuccess: boolean;
  log: string;
}

export interface SafetyNetAdapter {
  readonly id: string;
  /** Human-readable label used in reports (e.g. "technique, not a product"). */
  readonly label: string;
  available(): Promise<Availability>;
  setup(w: Workspace): Promise<void>;
  preTool(w: Workspace, call: ToolCall): Promise<void>;
  postTool(w: Workspace, call: ToolCall): Promise<void>;
  restore(w: Workspace, hooks?: RestoreHooks): Promise<RestoreResult>;
  /** Directory holding the adapter's snapshot data (for storage overhead). */
  storeDir?(w: Workspace): string;
  /** Entries the adapter owns inside the measured trees (excluded from manifests). */
  manifestExclude?(rel: string): boolean;
}
