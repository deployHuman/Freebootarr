import { formatScalar, isScalar, wordList } from "./format";
import type { EventFact } from "./types";

/**
 * Small builder for a card's fact grid. A null/empty value is omitted rather
 * than rendered as a blank row, which is what made raw payloads noisy.
 */
export class EventFacts {
  private readonly entries: EventFact[] = [];

  add(label: string, value: string | null | undefined, mono = false): this {
    if (value !== null && value !== undefined && value.length > 0) {
      this.entries.push({ label, value, mono });
    }
    return this;
  }

  prepend(label: string, value: string | null | undefined, mono = false): this {
    if (value !== null && value !== undefined && value.length > 0) {
      this.entries.unshift({ label, value, mono });
    }
    return this;
  }

  addNumber(label: string, value: number | null | undefined): this {
    if (value !== null && value !== undefined) {
      this.entries.push({ label, value: String(value), mono: true });
    }
    return this;
  }

  addBoolean(label: string, value: boolean | null | undefined): this {
    if (value !== null && value !== undefined) {
      this.entries.push({ label, value: value ? "yes" : "no", mono: false });
    }
    return this;
  }

  addScalars(payload: Record<string, unknown>, limit: number): this {
    for (const [key, value] of Object.entries(payload)) {
      if (this.entries.length >= limit) break;
      if (isScalar(value)) {
        this.entries.push({
          label: wordList(key),
          value: formatScalar(value),
          mono: typeof value !== "string" && typeof value !== "boolean",
        });
      }
    }
    return this;
  }

  toArray(): readonly EventFact[] {
    return this.entries;
  }
}
