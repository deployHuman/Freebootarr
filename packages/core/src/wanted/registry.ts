/**
 * Registered discovery domains.
 *
 * Registering a domain with no sources is valid: movies and TV get their
 * domains before their metadata provider exists, and a page that says "no
 * sources configured" is more useful than a page that cannot render. Duplicate
 * ids are refused because two domains claiming `music.release` would make a
 * run's report ambiguous about which domain produced it.
 */

import { MEDIA_TYPE_EXPECTATION, isMediaType, type MediaType } from "../domain.js";
import { requireIdentifier, requireText } from "../validators.js";
import type { CandidateSource, WantedDomain } from "./types.js";

function assertSource(source: CandidateSource<unknown>): void {
  requireIdentifier(source.id, "source.id");
  requireText(source.label, "source.label");
  if (typeof source.fetch !== "function") throw new TypeError("source.fetch must be a function");
}

function assertDomain<TCandidate>(domain: WantedDomain<TCandidate>): void {
  requireIdentifier(domain.id, "domain.id");
  if (!isMediaType(domain.mediaType)) {
    throw new TypeError(
      `domain.mediaType must be ${MEDIA_TYPE_EXPECTATION} (got ${String(domain.mediaType)})`,
    );
  }
  requireText(domain.subjectKind, "domain.subjectKind");
  requireText(domain.label, "domain.label");
  requireText(domain.description, "domain.description");
  requireText(domain.unit, "domain.unit");
  const rawSources: unknown = domain.sources;
  if (!Array.isArray(rawSources)) throw new TypeError("domain.sources must be an array");
  if (typeof domain.promoteWhen !== "function") {
    throw new TypeError("domain.promoteWhen must be a function");
  }
  if (typeof domain.identify !== "function") {
    throw new TypeError("domain.identify must be a function");
  }
  if (typeof domain.createPolicy !== "function") {
    throw new TypeError("domain.createPolicy must be a function");
  }
  if (domain.key !== undefined && typeof domain.key !== "function") {
    throw new TypeError("domain.key must be a function when present");
  }
  if (
    domain.ownership !== undefined &&
    typeof (domain.ownership as { owned?: unknown }).owned !== "function"
  ) {
    throw new TypeError("domain.ownership.owned must be a function");
  }
  if (
    domain.require === null ||
    typeof domain.require !== "object" ||
    !Array.isArray(domain.require.fields)
  ) {
    throw new TypeError("domain.require must carry a fields array");
  }

  const sourceIds = new Set<string>();
  for (const source of domain.sources) {
    assertSource(source);
    if (sourceIds.has(source.id)) {
      throw new Error(`domain ${domain.id} declares source ${source.id} twice`);
    }
    sourceIds.add(source.id);
  }
}

export interface DomainSourceSummary {
  readonly id: string;
  readonly label: string;
}

export interface DomainSummary {
  readonly id: string;
  readonly mediaType: MediaType;
  readonly subjectKind: string;
  readonly label: string;
  readonly description: string;
  readonly unit: string;
  readonly sources: readonly DomainSourceSummary[];
  readonly sourceCount: number;
  readonly hasSources: boolean;
  readonly ownership: "wired" | "not wired";
  /** "no sources configured" is a state, not an error. */
  readonly note: string | null;
}

export function summariseDomain(domain: WantedDomain<unknown>): DomainSummary {
  const sources = domain.sources.map((source) => ({ id: source.id, label: source.label }));
  return {
    id: domain.id,
    mediaType: domain.mediaType,
    subjectKind: domain.subjectKind,
    label: domain.label,
    description: domain.description,
    unit: domain.unit,
    sources,
    sourceCount: sources.length,
    hasSources: sources.length > 0,
    ownership: domain.ownership === undefined ? "not wired" : "wired",
    note: sources.length === 0 ? "no sources configured" : null,
  };
}

export class WantedRegistry {
  private readonly domains = new Map<string, WantedDomain<unknown>>();

  register<TCandidate>(domain: WantedDomain<TCandidate>): this {
    assertDomain(domain);
    if (this.domains.has(domain.id)) {
      throw new Error(`a domain with id ${domain.id} is already registered`);
    }
    this.domains.set(domain.id, domain);
    return this;
  }

  get<TCandidate = unknown>(id: string): WantedDomain<TCandidate> | undefined {
    return this.domains.get(id) as WantedDomain<TCandidate> | undefined;
  }

  require<TCandidate = unknown>(id: string): WantedDomain<TCandidate> {
    const domain = this.get<TCandidate>(id);
    if (domain === undefined) {
      const known = this.list().map((entry) => entry.id);
      throw new RangeError(
        `domain ${id} is not registered (known: ${known.length === 0 ? "none" : known.join(", ")})`,
      );
    }
    return domain;
  }

  list(): WantedDomain<unknown>[] {
    return [...this.domains.values()];
  }

  summaries(): DomainSummary[] {
    return this.list().map(summariseDomain);
  }
}
