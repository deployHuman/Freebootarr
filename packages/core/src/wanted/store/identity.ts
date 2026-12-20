import { createHash } from "node:crypto";
import type { WantedOrigin } from "../types.js";

/** Stable across runs, so the same release cannot be added twice. */
export function wantedId(domainId: string, subjectId: string): string {
  const digest = createHash("sha256")
    .update(`${domainId}\u0000${subjectId}`, "utf8")
    .digest("hex");
  return `wanted-${digest.slice(0, 24)}`;
}

/**
 * Items written before `origin` existed are classified by their run id: a
 * backfill run is named `backfill-…`, a null run is a person, and anything else
 * is a discovery run. New writes always carry the field explicitly.
 */
export function inferWantedOrigin(runId: string | null): WantedOrigin {
  if (runId === null) return "manual";
  return runId.startsWith("backfill-") ? "backfill" : "discovery";
}
