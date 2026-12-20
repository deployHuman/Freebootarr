/**
 * Contract checks an indexer must pass before it is trusted with searches.
 *
 * Violations are returned rather than thrown, for the same reason as the
 * download-client checks: a plugin author can run this in their own suite and
 * a manager can surface every defect at once instead of the first one.
 *
 * The checks are limited to invariants the port promises. Whether a tracker
 * answers a particular query is not a conformance question, so an empty result
 * set is never a violation.
 */

import { CATEGORY_TREE } from "./categories.js";
import {
  IndexerError,
  indexerCapabilities,
  release,
  requireIndexerPrivacy,
  requireIndexerProtocol,
  SEARCH_MODES,
  type Indexer,
  type IndexerCapabilities,
  type Release,
  type SearchRequest,
} from "./types.js";
import { messageOf } from "../errors.js";

export interface IndexerViolation {
  check: string;
  message: string;
}

export interface CheckIndexerOptions {
  /** Overrides the mirrored conformance request. */
  readonly request?: SearchRequest;
}

function record(violations: IndexerViolation[], check: string, error: unknown): void {
  violations.push({ check, message: messageOf(error) });
}

function isAbsoluteDownload(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" || url.protocol === "magnet:";
  } catch {
    return false;
  }
}

function defaultRequest(capabilities: IndexerCapabilities): SearchRequest | null {
  if (capabilities.modes.search) return { kind: "text", query: "conformance" };
  if (capabilities.modes.tv) return { kind: "tv", query: "conformance" };
  if (capabilities.modes.movie) return { kind: "movie", query: "conformance" };
  if (capabilities.modes.music) return { kind: "music", query: "conformance" };
  return null;
}

export async function checkIndexer(
  indexer: Indexer,
  options: CheckIndexerOptions = {},
): Promise<IndexerViolation[]> {
  const violations: IndexerViolation[] = [];

  if (typeof indexer.id !== "string" || indexer.id.trim().length === 0) {
    violations.push({ check: "id", message: "id must be a non-empty string" });
  }
  if (typeof indexer.name !== "string" || indexer.name.trim().length === 0) {
    violations.push({ check: "name", message: "name must be a non-empty string" });
  }
  try {
    requireIndexerProtocol(indexer.protocol);
  } catch (error) {
    record(violations, "protocol", error);
  }
  try {
    requireIndexerPrivacy(indexer.privacy);
  } catch (error) {
    record(violations, "privacy", error);
  }

  try {
    await indexer.test();
  } catch (error) {
    // A conformance run must reach a working endpoint. Any rejection means the
    // operator cannot use this indexer, whether or not the adapter typed it —
    // the error class is only there to make the message useful.
    record(
      violations,
      "test",
      IndexerError.is(error)
        ? `test() rejected with ${error.kind}: ${error.message}`
        : `test() rejected with a non-IndexerError: ${messageOf(error)}`,
    );
  }

  let capabilities: IndexerCapabilities | null = null;
  try {
    capabilities = indexerCapabilities(await indexer.capabilities());
  } catch (error) {
    record(violations, "capabilities", error);
  }

  if (capabilities !== null) {
    const modes = capabilities.modes;
    if (!SEARCH_MODES.some((mode) => modes[mode])) {
      violations.push({
        check: "capabilities.modes",
        message: "an indexer must declare at least one search mode",
      });
    }

    const known = new Set(CATEGORY_TREE.map((category) => category.id));
    const unknown = capabilities.categories.filter((category) => !known.has(category));
    if (unknown.length > 0) {
      violations.push({
        check: "capabilities.categories",
        message: `categories must be canonical ids; got ${unknown.join(", ")}`,
      });
    }

    const request = options.request ?? defaultRequest(capabilities);
    if (request !== null) {
      try {
        const releases = await indexer.search(request);
        const rawReleases: unknown = releases;
        if (!Array.isArray(rawReleases)) throw new TypeError("search() must return an array");

        const seen = new Set<string>();
        releases.forEach((entry, index) => {
          let validated: Release;
          try {
            validated = release(entry);
          } catch (error) {
            record(violations, `search[${index}]`, error);
            return;
          }

          if (seen.has(validated.id)) {
            violations.push({
              check: `search[${index}].id`,
              message: `duplicate release id ${validated.id}`,
            });
          }
          seen.add(validated.id);

          if (!isAbsoluteDownload(validated.downloadUrl)) {
            violations.push({
              check: `search[${index}].downloadUrl`,
              message: `downloadUrl must be absolute; got ${validated.downloadUrl}`,
            });
          }
          if (validated.protocol !== indexer.protocol) {
            violations.push({
              check: `search[${index}].protocol`,
              message: `release protocol ${validated.protocol} does not match indexer protocol ${indexer.protocol}`,
            });
          }
        });
      } catch (error) {
        record(violations, "search", error);
      }
    }
  }

  return violations;
}
