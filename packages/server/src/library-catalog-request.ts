import {
  CATALOG_SORTS,
  METADATA_CANDIDATE_STATES,
  METADATA_WRITE_ERROR_CODE,
  MetadataWriteError,
  ProviderError,
  isCatalogSort,
  isCatalogStatus,
  type CatalogPage,
  type CatalogTitle,
  type MetadataCandidateState,
  type MetadataRefreshReport,
} from "@freebootarr/core";
import { HttpError, queryValue, requireMediaType } from "./http.js";

export function optionalEnrichLimit(
  raw: unknown,
  max: number,
  fallback: number = Math.min(50, max),
): number {
  if (raw === undefined) return fallback;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1 || raw > max) {
    throw new HttpError(400, `limit must be an integer between 1 and ${max}`);
  }
  return raw;
}

export function optionalEnrichOffset(raw: unknown): number {
  if (raw === undefined) return 0;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0) {
    throw new HttpError(400, "offset must be a non-negative integer");
  }
  return raw;
}

export function optionalCatalogKeys(raw: unknown): string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.some((key) => typeof key !== "string" || key.trim().length === 0)) {
    throw new HttpError(400, "catalogKeys must be an array of non-empty strings");
  }
  return [...new Set(raw.map((key) => (key as string).trim()))];
}

export function optionalEnrichString(raw: unknown, field: string): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new HttpError(400, `${field} must be a non-empty string`);
  }
  return raw.trim();
}

export function optionalMediaTypeValue(raw: unknown): CatalogTitle["mediaType"] | undefined {
  return raw === undefined || raw === null ? undefined : requireMediaType(raw);
}

export function optionalMediaType(url: URL): CatalogTitle["mediaType"] | undefined {
  const raw = queryValue(url, "mediaType");
  if (raw === undefined || raw.trim() === "") return undefined;
  return optionalMediaTypeValue(raw);
}

export function optionalStatus(url: URL): CatalogPage["titles"][number]["status"] | undefined {
  const raw = queryValue(url, "status");
  if (raw === undefined || raw.trim() === "") return undefined;
  if (!isCatalogStatus(raw)) throw new HttpError(400, "status is not a catalog status");
  return raw;
}

export function optionalSort(url: URL): (typeof CATALOG_SORTS)[number] {
  const raw = queryValue(url, "sort");
  if (raw === undefined || raw.trim() === "") return "recent";
  if (!isCatalogSort(raw)) throw new HttpError(400, `sort must be one of ${CATALOG_SORTS.join(", ")}`);
  return raw;
}


export function catalogKeyParam(raw: string | undefined): string {
  if (raw === undefined || raw.trim().length === 0) {
    throw new HttpError(400, "a catalog key is required");
  }
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new HttpError(400, "the catalog key is not valid URL encoding");
  }
}

export function metadataWriteFailure(error: unknown): Error {
  if (!(error instanceof MetadataWriteError)) {
    if (error instanceof RangeError) return new HttpError(400, error.message);
    return error instanceof Error ? error : new Error(String(error));
  }
  if (error.code === METADATA_WRITE_ERROR_CODE.runNotFound) {
    return new HttpError(404, error.message, { code: error.code });
  }
  if (
    error.code === METADATA_WRITE_ERROR_CODE.metadataWritesDisabled ||
    error.code === METADATA_WRITE_ERROR_CODE.confirmRequired
  ) {
    return new HttpError(409, error.message, { code: error.code });
  }
  return new HttpError(400, error.message, { code: error.code });
}

export function metadataRefreshFailure(error: unknown): Error {
  if (ProviderError.is(error) && error.kind === "auth") {
    const message = error.message.includes("Settings → Providers → Metadata")
      ? error.message
      : `${error.message}. Check the lookup API key in Settings → Providers → Metadata and test it there.`;
    return new HttpError(502, message, { code: "metadata-provider-auth" });
  }
  return error instanceof Error ? error : new Error(String(error));
}

export function metadataWriteRunId(raw: string | undefined): string {
  if (raw === undefined || raw.length === 0 || raw.length > 128) {
    throw new HttpError(400, "run id is required");
  }
  try {
    const decoded = decodeURIComponent(raw);
    if (decoded.length === 0) throw new HttpError(400, "run id is required");
    return decoded;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "the run id is not valid URL encoding");
  }
}

export function reviewState(url: URL): MetadataCandidateState | undefined {
  const raw = queryValue(url, "state");
  if (raw === undefined || raw.trim() === "") return undefined;
  const state = METADATA_CANDIDATE_STATES.find((candidate) => candidate === raw);
  if (state === undefined) {
    throw new HttpError(400, `state must be one of ${METADATA_CANDIDATE_STATES.join(", ")}`);
  }
  return state;
}

export function reasonFrom(body: unknown): string | null {
  if (body === undefined) return null;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new HttpError(400, "the request body must be an object");
  }
  const raw = (body as Record<string, unknown>).reason;
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") throw new HttpError(400, "reason must be a string");
  return raw.trim().length === 0 ? null : raw.trim();
}

/** One report from two, so a paged sweep answers once with the whole total. */
export function mergeRefreshReports(
  into: MetadataRefreshReport,
  next: MetadataRefreshReport,
): MetadataRefreshReport {
  return {
    dryRun: into.dryRun,
    scanned: into.scanned + next.scanned,
    written: into.written + next.written,
    local: into.local + next.local,
    online: into.online + next.online,
    review: into.review + next.review,
    missing: into.missing + next.missing,
    skipped: into.skipped + next.skipped,
    errors: into.errors + next.errors,
    // The caller owns the item accumulator: copying the running total on every
    // page made a 1,000-page sweep quadratic in subject copies.
    items: into.items,
  };
}
