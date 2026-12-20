import type { IdentifyRefusal } from "../identify.js";

export const WALK_REFUSAL_SAMPLES = 5;

export interface FileRefusalTally {
  count: number;
  firstPath: string;
  bytes?: number;
  cap?: number;
}

/**
 * A refusal is counted, not repeated: one bad sidecar convention across a
 * library would otherwise add ten thousand identical warning lines to the
 * scan row and the event payload. The first path is kept so a person can go
 * and look at the file; the count is what says whether it is systemic.
 */
export class FileRefusals {
  private readonly tallies = new Map<string, FileRefusalTally>();

  note(refusal: IdentifyRefusal): void {
    const key = `${refusal.kind}:${refusal.reason}`;
    const existing = this.tallies.get(key);
    if (existing !== undefined) {
      existing.count += 1;
      return;
    }
    this.tallies.set(key, {
      count: 1,
      firstPath: refusal.path,
      ...(refusal.bytes === undefined ? {} : { bytes: refusal.bytes }),
      ...(refusal.cap === undefined ? {} : { cap: refusal.cap }),
    });
  }

  warnings(): string[] {
    const out: string[] = [];
    for (const [key, tally] of this.tallies) {
      const size =
        tally.bytes === undefined
          ? ""
          : `; first was ${tally.bytes} bytes` +
            (tally.cap === undefined ? "" : ` against a ${tally.cap}-byte cap`);
      out.push(
        `file-refused: ${tally.count} ${key}${size} (first: ${tally.firstPath})`,
      );
    }
    return out;
  }

  counts(): Record<string, number> {
    return Object.fromEntries([...this.tallies].map(([key, tally]) => [key, tally.count]));
  }
}

/**
 * Five examples per reason, then a count. A denied root can produce one
 * refusal per entry; retaining and persisting all of them made the scan row
 * grow with the tree while telling a person nothing more than the first few.
 */
export class WalkRefusals {
  private readonly byReason = new Map<string, { samples: string[]; suppressed: number }>();

  note(reason: string, refusalPath: string): void {
    const entry = this.byReason.get(reason) ?? { samples: [], suppressed: 0 };
    if (entry.samples.length < WALK_REFUSAL_SAMPLES) {
      entry.samples.push(`walk-refused: ${reason}: ${refusalPath}`);
    } else {
      entry.suppressed += 1;
    }
    this.byReason.set(reason, entry);
  }

  warnings(): string[] {
    const out: string[] = [];
    for (const entry of this.byReason.values()) {
      out.push(...entry.samples);
      if (entry.suppressed > 0) {
        out.push(
          `walk-refused-summary: ${entry.suppressed} more entries of the same kind were not listed`,
        );
      }
    }
    return out;
  }
}
