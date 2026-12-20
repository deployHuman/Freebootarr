/**
 * The verbs a catalog title has.
 *
 * A policy is not a decision about a release and not a wanted item: it is the
 * durable answer to "what should keep happening to this title?" It can exist
 * before a file and survive a metadata refresh, which is why it is its own row.
 * Only a person (or an explicit migration) changes it; a provider refresh must
 * never flip a monitor.
 */

import type { MediaType } from "../domain.js";
import { EVENT_TYPE } from "../events/types.js";
import {
  CATALOG_TRACKING,
  defaultPolicyFor,
  isCatalogTracking,
  type CatalogTracking,
  type SubjectPolicyRecord,
} from "./catalog.js";

export type { SubjectPolicyRecord } from "./catalog.js";

/** The event appended when a subject policy is written. */
export const LIBRARY_POLICY_CHANGED_EVENT = EVENT_TYPE.libraryPolicyChanged;

export const POLICY_ORIGINS = ["manual", "import-list", "delete", "migration"] as const;
export type PolicyOrigin = (typeof POLICY_ORIGINS)[number];

export class PolicyRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PolicyRequestError";
  }
}

export interface PolicyUpdate {
  readonly tracking?: CatalogTracking | undefined;
  readonly favourite?: boolean | undefined;
  readonly priority?: number | undefined;
  readonly origin?: PolicyOrigin | undefined;
  readonly reason?: string | null | undefined;
}

function isOrigin(value: unknown): value is PolicyOrigin {
  return typeof value === "string" && (POLICY_ORIGINS as readonly string[]).includes(value);
}

/**
 * `future` is a series verb: a film or a release group has no later season to
 * follow, so the non-TV vocabulary is never / owned / all.
 */
export function trackingAllowedForMedia(
  mediaType: MediaType,
  tracking: CatalogTracking,
): boolean {
  return tracking !== "future" || mediaType === "tv";
}

export function validatePolicyUpdate(value: unknown): PolicyUpdate {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new PolicyRequestError("a policy update must be an object");
  }
  const raw = value as Record<string, unknown>;
  const update: {
    tracking?: CatalogTracking;
    favourite?: boolean;
    priority?: number;
    origin?: PolicyOrigin;
    reason?: string | null;
  } = {};

  if (raw.tracking !== undefined) {
    if (!isCatalogTracking(raw.tracking)) {
      throw new PolicyRequestError(`tracking must be one of ${CATALOG_TRACKING.join(", ")}`);
    }
    update.tracking = raw.tracking;
  }
  if (raw.favourite !== undefined) {
    if (typeof raw.favourite !== "boolean") {
      throw new PolicyRequestError("favourite must be a boolean");
    }
    update.favourite = raw.favourite;
  }
  if (raw.priority !== undefined) {
    if (
      typeof raw.priority !== "number" ||
      !Number.isSafeInteger(raw.priority) ||
      raw.priority < -1000 ||
      raw.priority > 1000
    ) {
      throw new PolicyRequestError("priority must be an integer between -1000 and 1000");
    }
    update.priority = raw.priority;
  }
  if (raw.origin !== undefined) {
    if (!isOrigin(raw.origin)) {
      throw new PolicyRequestError(`origin must be one of ${POLICY_ORIGINS.join(", ")}`);
    }
    update.origin = raw.origin;
  }
  if (raw.reason !== undefined) {
    if (raw.reason !== null && typeof raw.reason !== "string") {
      throw new PolicyRequestError("reason must be a string or null");
    }
    update.reason = raw.reason;
  }
  return update;
}

/**
 * Merge an update into the current policy. No update means no write; a caller
 * that sends an empty body gets the current row back unchanged.
 */
export function applyPolicyUpdate(
  current: SubjectPolicyRecord | null,
  identity: {
    readonly catalogKey: string;
    readonly mediaType: SubjectPolicyRecord["mediaType"];
    readonly subjectKind: string;
    readonly subjectId: string;
  },
  update: PolicyUpdate,
  actor: string,
  at: string,
): SubjectPolicyRecord {
  const base =
    current ??
    defaultPolicyFor(
      identity.catalogKey,
      identity.mediaType,
      identity.subjectKind,
      identity.subjectId,
      at,
    );
  return {
    ...base,
    ...(update.tracking === undefined ? {} : { tracking: update.tracking }),
    ...(update.favourite === undefined ? {} : { favourite: update.favourite }),
    ...(update.priority === undefined ? {} : { priority: update.priority }),
    ...(update.origin === undefined ? {} : { origin: update.origin }),
    ...(update.reason === undefined ? {} : { reason: update.reason }),
    updatedAt: at,
    updatedBy: actor,
  };
}

/** A never policy suppresses discovery and automatic add. */
export function policyAllowsAutoAdd(policy: SubjectPolicyRecord | null): boolean {
  return policy === null || policy.tracking !== "never";
}

/** A "get everything" policy asks for missing whole items as well as future ones. */
export function policyPursuesMissing(policy: SubjectPolicyRecord | null): boolean {
  return policy?.tracking === "all";
}

/**
 * A future/all policy pursues aired seasons after the latest season the library
 * already owns or has covered; `future` starts there and does not backfill.
 */
export function policyPursuesFuture(policy: SubjectPolicyRecord | null): boolean {
  return policy?.tracking === "future" || policy?.tracking === "all";
}

/** A never policy still owns the files it already has; it just stops pursuing. */
export function policyStopsPursuit(policy: SubjectPolicyRecord | null): boolean {
  return policy?.tracking === "never" || policy?.tracking === "owned";
}

/** Higher first, then favourite, then the stable title key. */
export function comparePolicyPriority(
  left: { readonly priority: number; readonly favourite: boolean },
  right: { readonly priority: number; readonly favourite: boolean },
): number {
  return right.priority - left.priority || Number(right.favourite) - Number(left.favourite);
}
