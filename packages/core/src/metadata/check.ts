/**
 * Conformance for a metadata provider, mirroring the client and indexer checks.
 *
 * A provider is the hardest adapter to get right by inspection: its payload is
 * large, its ids are opaque and its failure modes are subtle. The check is
 * therefore deliberately about *behaviour at the boundary*, which is the part a
 * plugin author cannot test for themselves without our definition of correct:
 *
 * - an absent entity must be reported as absent, not as a crash or an empty
 *   object, because the caller records a missing alias as a fact;
 * - a search must return candidates that can be identified and scored;
 * - an alias lookup for an entity that has none must return an empty list, not
 *   invent one.
 *
 * It never asserts that a particular entity exists: the ids belong to the
 * provider, not to us.
 */

import { isRecord } from "../json.js";
import {
  ProviderError,
  isSubjectKind,
  type MetadataProvider,
  type ProviderAlias,
  type ProviderCandidate,
  type ProviderEntity,
  type SearchQuery,
  type SubjectKind,
} from "./types.js";
import { messageOf } from "../errors.js";

export interface ProviderViolation {
  check: string;
  message: string;
}

export interface CheckProviderOptions {
  /** An id the provider cannot hold. Must be well-formed for the provider. */
  missingId?: string;
  /** Entity kinds to probe with the missing id. */
  kinds?: readonly SubjectKind[];
  /** Skips search, for a provider that only serves lookups. */
  readOnly?: boolean;
  /** Kind probed by the alias call; defaults to "artist". */
  aliasKind?: SubjectKind;
  /** Kind probed by the search call; defaults to "artist". */
  searchKind?: SubjectKind;
  /** Query probed by the search call; defaults to `{ limit: 1 }`. */
  searchQuery?: SearchQuery;
  /**
   * An id the provider *does* hold, so a successful lookup can be validated.
   *
   * Absence is checked by default — it is the failure that matters most and the
   * only one probeable without knowing a real id. A hit is the other half, and it
   * used to be unprobeable: `expectIdentified` existed and nothing called it, so a
   * provider could return a malformed entity on every successful lookup and pass
   * this check. Supply an id and the hit shape is checked too.
   */
  sample?: { readonly providerId: string; readonly kind: SubjectKind };
}

const DEFAULT_MISSING_ID = "00000000-0000-0000-0000-000000000000";
/**
 * The default probes are music kinds because that is the provider this check
 * was written against. A screen provider passes its own `kinds`, `aliasKind`
 * and `searchKind` — the check must not assume one provider's vocabulary.
 */
const DEFAULT_KINDS: readonly SubjectKind[] = ["artist", "release-group", "release"];

function record(violations: ProviderViolation[], check: string, error: unknown): void {
  violations.push({ check, message: messageOf(error) });
}

function expectIdentified(violations: ProviderViolation[], check: string, entity: ProviderEntity): void {
  if (typeof entity.id !== "string" || entity.id.trim().length === 0) {
    violations.push({ check, message: "entity id must be a non-empty string" });
  }
  if (typeof entity.name !== "string" || entity.name.trim().length === 0) {
    violations.push({ check, message: "entity name must be a non-empty string" });
  }
  if (!isSubjectKind(entity.kind)) {
    violations.push({ check, message: `entity kind is not a known subject kind: ${String(entity.kind)}` });
  }
  if (typeof entity.provider !== "string" || entity.provider.trim().length === 0) {
    violations.push({ check, message: "entity provider must name the provider" });
  }
  if (typeof entity.fetchedAt !== "string" || Number.isNaN(Date.parse(entity.fetchedAt))) {
    violations.push({ check, message: "entity fetchedAt must be an ISO instant" });
  }
}

function expectCandidate(violations: ProviderViolation[], check: string, candidate: ProviderCandidate): void {
  if (typeof candidate.providerId !== "string" || candidate.providerId.trim().length === 0) {
    violations.push({ check, message: "candidate providerId must be a non-empty string" });
  }
  if (typeof candidate.name !== "string" || candidate.name.trim().length === 0) {
    violations.push({ check, message: "candidate name must be a non-empty string" });
  }
  if (!isSubjectKind(candidate.kind)) {
    violations.push({ check, message: `candidate kind is not a known subject kind: ${String(candidate.kind)}` });
  }
  if (candidate.score !== null && (typeof candidate.score !== "number" || !Number.isFinite(candidate.score))) {
    violations.push({ check, message: "candidate score must be a finite number or null" });
  }
  if (candidate.confidence !== null && (typeof candidate.confidence !== "number" || candidate.confidence < 0 || candidate.confidence > 1)) {
    violations.push({ check, message: "candidate confidence must be within 0..1 or null" });
  }
  if (
    candidate.matchedAlias !== null &&
    (typeof candidate.matchedAlias !== "string" || candidate.matchedAlias.trim().length === 0)
  ) {
    violations.push({ check, message: "candidate matchedAlias must be a non-empty string or null" });
  }
}

function expectAlias(violations: ProviderViolation[], check: string, alias: ProviderAlias): void {
  if (typeof alias.name !== "string" || alias.name.trim().length === 0) {
    violations.push({ check, message: "alias name must be a non-empty string" });
  }
}

export async function checkProvider(
  provider: MetadataProvider,
  options: CheckProviderOptions = {},
): Promise<ProviderViolation[]> {
  const violations: ProviderViolation[] = [];

  if (typeof provider.id !== "string" || provider.id.trim().length === 0) {
    violations.push({ check: "id", message: "id must be a non-empty string" });
  }
  for (const method of ["lookup", "search", "aliases"] as const) {
    if (typeof provider[method] !== "function") {
      violations.push({ check: method, message: `${method}() must be a function` });
    }
  }
  if (violations.length > 0) return violations;

  const missingId = options.missingId ?? DEFAULT_MISSING_ID;

  if (options.sample !== undefined) {
    try {
      const entity = await provider.lookup({ provider: provider.id, providerId: options.sample.providerId, kind: options.sample.kind });
      if (!isRecord(entity)) {
        violations.push({ check: "sample", message: "lookup of a held id must resolve with an entity object" });
      } else {
        expectIdentified(violations, "sample", entity);
      }
    } catch (error) {
      record(violations, "sample", `lookup of a held id must resolve, not reject: ${messageOf(error)}`);
    }
  }

  // The most valuable check: absence must be a typed fact, not an exception
  // type the caller has to guess at, and not a half-built entity.
  for (const kind of options.kinds ?? DEFAULT_KINDS) {
    try {
      const entity = await provider.lookup({ provider: provider.id, providerId: missingId, kind });
      violations.push({
        check: `missing-${kind}`,
        message: `lookup of an absent ${kind} resolved with an entity (${entity.id}) instead of ProviderError("missing")`,
      });
    } catch (error) {
      if (!ProviderError.is(error)) {
        record(violations, `missing-${kind}`, `must reject with ProviderError, got: ${messageOf(error)}`);
      } else if (error.kind !== "missing") {
        violations.push({
          check: `missing-${kind}`,
          message: `an absent id must be ProviderError("missing"), got "${error.kind}"`,
        });
      }
    }
  }

  try {
    const aliases = await provider.aliases(options.aliasKind ?? "artist", missingId);
    const rawAliases: unknown = aliases;
    if (!Array.isArray(rawAliases)) {
      violations.push({ check: "aliases", message: "aliases() must return an array" });
    } else {
      aliases.forEach((alias, index) => expectAlias(violations, `aliases[${index}]`, alias));
    }
  } catch (error) {
    // An absent entity may legitimately be reported as missing here too.
    if (!ProviderError.is(error) || error.kind !== "missing") {
      record(violations, "aliases", error);
    }
  }

  if (options.readOnly === true) return violations;

  try {
    const candidates = await provider.search(
      options.searchKind ?? "artist",
      options.searchQuery ?? { limit: 1 },
    );
    const rawCandidates: unknown = candidates;
    if (!Array.isArray(rawCandidates)) {
      violations.push({ check: "search", message: "search() must return an array" });
    } else {
      candidates.forEach((candidate, index) =>
        expectCandidate(violations, `search[${index}]`, candidate),
      );
    }
  } catch (error) {
    record(violations, "search", error);
  }

  return violations;
}
