import { Availability, RestoreResult, SafetyNetAdapter } from './types';

/** Control adapter: no safety net. Proves each scenario genuinely destroys data. */
export class NoneAdapter implements SafetyNetAdapter {
  readonly id = 'none';
  readonly label = 'control (no safety net)';

  async available(): Promise<Availability> {
    return { ok: true, version: 'n/a' };
  }

  async setup(): Promise<void> {}

  async preTool(): Promise<void> {}

  async postTool(): Promise<void> {}

  async restore(): Promise<RestoreResult> {
    return { claimedSuccess: false, log: 'control adapter performs no restore' };
  }
}
