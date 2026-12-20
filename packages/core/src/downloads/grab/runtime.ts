interface RestingEntry {
  readonly failures: number;
  readonly until: number;
}

interface ProgressMark {
  readonly progress: number | null;
  readonly at: number;
  readonly elapsedMs: number;
}

/**
 * Process-local policy signals, not admission or proof of what a client did.
 * Reuse this state while rebuilding managers with fresh adapters and settings.
 */
export class GrabManagerRuntime {
  readonly resting = new Map<string, RestingEntry>();
  readonly turnedDown = new Set<string>();
  readonly stallRetries = new Map<string, { streak: number; retryAt: number }>();
  readonly progressMarks = new Map<string, ProgressMark>();
  readonly absentStreaks = new Map<string, { misses: number; since: number }>();
}
