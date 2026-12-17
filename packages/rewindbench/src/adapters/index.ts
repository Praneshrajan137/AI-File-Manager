import { BashwardAdapter } from './bashward';
import { JjAdapter } from './jj';
import { NoneAdapter } from './none';
import { OopsAgentAdapter } from './oopsAgent';
import { PitrrwndAdapter } from './pitrrwnd';
import { ShadowGitAdapter } from './shadowGit';
import { SafetyNetAdapter } from './types';

/** Factories: adapters hold per-cell state, so every cell gets a fresh instance. */
export const ADAPTER_FACTORIES: Readonly<Record<string, () => SafetyNetAdapter>> = {
  none: () => new NoneAdapter(),
  'shadow-git': () => new ShadowGitAdapter(),
  jj: () => new JjAdapter(),
  'oops-agent': () => new OopsAgentAdapter(),
  bashward: () => new BashwardAdapter(),
  pitrrwnd: () => new PitrrwndAdapter(),
};

export function resolveAdapterIds(ids: string[]): string[] {
  for (const id of ids) {
    if (!ADAPTER_FACTORIES[id]) {
      throw new Error(`Unknown adapter "${id}". Known: ${Object.keys(ADAPTER_FACTORIES).join(', ')}`);
    }
  }
  return ids;
}
