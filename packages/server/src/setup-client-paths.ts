/**
 * The client↔importer namespace answer: what a download client reports and the
 * `pathMappings` entry the wizard can propose. Kept apart from the router so
 * the proposal logic stays pure of the setup report.
 */

import {
  CONFIG,
  instantiateProvider,
  proposePathMapping,
  redactProviderError,
  reportedClientPaths,
  type ClientItem,
  type PathMappingRefusal,
  type ProviderService,
  type ProviderTestCode,
} from "@freebootarr/core";
import { HttpError, requireText } from "./http.js";
import type { SetupRoots } from "./setup-report.js";

/** One mapping the wizard can offer, with what it resolves to once applied. */
export interface SetupClientPathProposal {
  readonly clientPath: string;
  /** `<client path>=<local path>`, exactly as `settings.pathMappings` holds it. */
  readonly mapping: string;
  readonly resolved: string;
}

/** A reported path that cannot become a mapping, and why. */
export interface SetupClientPathRefusal {
  readonly clientPath: string;
  readonly reason: PathMappingRefusal;
  readonly detail: string;
}

/**
 * The client↔importer namespace answer.
 *
 * `reported` is already collapsed to the shortest covering set, so one client
 * folder yields one proposal rather than one per finished download. A path
 * already inside `import.download_root` needs no entry and is reported apart
 * from a proposal: an identity mapping would be a lie that resolves to itself.
 */
export interface SetupClientPathsAnswer {
  readonly providerId: string;
  readonly downloadRoot: string;
  readonly reported: readonly string[];
  readonly proposals: readonly SetupClientPathProposal[];
  readonly alreadyLocal: readonly string[];
  readonly refused: readonly SetupClientPathRefusal[];
  /** What to do when nothing was proposed, or null when there is a proposal. */
  readonly hint: string | null;
}

/**
 * The status each classification means on the provider routes.
 *
 * `connection.ts` owns the one ClientError → code translation (`clientCode`);
 * it is private and that file belongs to another group, so this route asks the
 * registry's public `test()` to classify instead of copying the switch. What is
 * left here is only the code → status half, and the codes that also appear in
 * `providers.ts`'s `providerFailure` keep the same status it gives them:
 * 401 refused credential, 422 unreadable secret, 409 a row this build cannot
 * build, 429 a throttle (with its retry evidence in the details), 503 an
 * unreachable host, 502 an answer this route cannot use.
 */
function statusForProviderCode(code: ProviderTestCode): number {
  switch (code) {
    case "not-found":
      return 404;
    case "auth":
      return 401;
    case "secret-unreadable":
      return 422;
    case "unavailable-implementation":
      return 409;
    case "rate-limited":
      return 429;
    case "unreachable":
      return 503;
    case "invalid-response":
      return 502;
    case "invalid-config":
    case "unsupported":
    case "rejected":
      return 400;
    case "internal":
      return 500;
  }
}

/**
 * A provider failure, translated to an HTTP answer without ever echoing a
 * secret.
 *
 * The message is scrubbed here as a belt-and-braces measure — the test result
 * already went through the same helper — because an adapter's refusal can quote
 * the URL it called, and a SABnzbd URL carries its key.
 */
async function clientFailure(
  service: ProviderService,
  providerId: string,
  error: unknown,
  secrets: readonly string[],
): Promise<HttpError> {
  if (error instanceof HttpError) return error;
  const message = redactProviderError(
    error instanceof Error ? error.message : String(error),
    secrets,
  );
  const probed = await service.test(providerId);
  if (!probed.ok) {
    return new HttpError(statusForProviderCode(probed.code), probed.message, {
      code: probed.code,
      ...(probed.retryAfterMs === null ? {} : { retryAfterMs: probed.retryAfterMs }),
    });
  }
  // The test answered but the listing did not: an upstream answer this route
  // cannot use, not a dead client.
  return new HttpError(502, message);
}

/**
 * The one thing to do when no mapping was proposed.
 *
 * Four different dead ends, four different fixes: a client with no jobs needs a
 * download first, a blank root needs a settings write, a path already inside
 * the root needs nothing, and a path the mapper refused needs the refusal read.
 */
function clientPathsHint(answer: SetupClientPathsAnswer): string | null {
  if (answer.proposals.length > 0) return null;
  if (answer.reported.length === 0) {
    return (
      "The client reported no downloads, so it named no save path to map. Add one " +
      "in the client and ask again."
    );
  }
  if (answer.downloadRoot.length === 0) {
    return (
      "import.download_root is blank, so there is nowhere to map a client path. Set " +
      "it with `freebootarr settings set import.download_root <path>` first."
    );
  }
  if (answer.refused.length === 0 && answer.alreadyLocal.length > 0) {
    return (
      "Every path the client reports is already inside import.download_root, so no " +
      "mapping is needed."
    );
  }
  if (answer.alreadyLocal.length === 0) {
    return (
      "None of the client's paths could become a mapping; each refusal says why it " +
      "was not usable."
    );
  }
  return (
    "The paths already inside import.download_root need no mapping; each refusal " +
    "says why the rest were not usable."
  );
}

/**
 * One download client's namespaces, and the mapping that would join them.
 *
 * The listing is read through the shared transport, so every exchange is already
 * bounded by `CONFIG.http.timeoutMs` — the one ceiling this repository has for
 * an HTTP call to a provider. Nothing is written: the answer is a proposal plus
 * the exact entry an operator (or the CLI) would apply.
 */
export async function clientPathsAnswer(
  service: ProviderService,
  providerId: string,
  downloadRootSetting: string,
): Promise<SetupClientPathsAnswer> {
  const row = service.get(providerId);
  if (row === null) {
    throw new HttpError(404, `provider ${providerId} does not exist`, { providerId });
  }
  if (row.kind !== "download-client") {
    throw new HttpError(
      400,
      `provider ${providerId} is an indexer; this route needs a download client`,
      { providerId },
    );
  }

  let items: readonly ClientItem[] = [];
  let secrets: readonly string[] = [];
  try {
    const provider = service.store.withSecrets(providerId);
    if (provider === null) {
      throw new HttpError(404, `provider ${providerId} does not exist`, { providerId });
    }
    secrets = Object.values(provider.secrets);
    const built = instantiateProvider(provider, {
      timeoutMs: CONFIG.http.timeoutMs.default,
    });
    if (built.kind !== "download-client") {
      throw new HttpError(
        400,
        `provider ${providerId} is not a download client`,
        { providerId },
      );
    }
    items = await built.client.list();
  } catch (error) {
    throw await clientFailure(service, providerId, error, secrets);
  }

  const reported = reportedClientPaths(items);
  // `reportedClientPaths` trims the same separators, so the root it returns is
  // the one every comparison below is against.
  const downloadRoot = reportedClientPaths([{ savePath: downloadRootSetting }])[0] ?? "";

  const proposals: SetupClientPathProposal[] = [];
  const alreadyLocal: string[] = [];
  const refused: SetupClientPathRefusal[] = [];
  if (downloadRoot.length > 0) {
    for (const clientPath of reported) {
      // Reuse the covering rule: the root covers this path iff the pair
      // collapses to the root alone. If the path covers the root instead, it is
      // a different namespace and still needs a mapping.
      const collapsed = reportedClientPaths([
        { savePath: downloadRoot },
        { savePath: clientPath },
      ]);
      // The root covers this path iff the pair collapses to the root. A path
      // that covers the root instead collapses to *itself*, and is a different
      // namespace that still needs a mapping.
      if (collapsed.length === 1 && collapsed[0] === downloadRoot) {
        alreadyLocal.push(clientPath);
        continue;
      }
      const proposal = proposePathMapping(clientPath, downloadRoot);
      if (proposal.ok) {
        proposals.push({
          clientPath,
          mapping: proposal.mapping,
          resolved: proposal.resolved,
        });
      } else {
        refused.push({
          clientPath,
          reason: proposal.reason,
          detail: proposal.detail,
        });
      }
    }
  }

  const answer: SetupClientPathsAnswer = {
    providerId,
    downloadRoot,
    reported,
    proposals,
    alreadyLocal,
    refused,
    hint: null,
  };
  return { ...answer, hint: clientPathsHint(answer) };
}

/** The client-path request: one provider id, named when it is missing. */
export function clientPathsRequestOf(body: unknown): { providerId: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new HttpError(400, "body must be an object with providerId");
  }
  const record = body as Record<string, unknown>;
  const providerId = requireText(record.providerId, "providerId");
  return { providerId };
}

/**
 * The configured root the origin list must never hide.
 *
 * Several roots can be set at once — the download root and one per media type —
 * while the listing carries one marker. The first value in the wizard's own
 * order is passed: the download root (same page), then the effective media
 * roots, which fall back to `import.library_root`.
 */
export function configuredFolderOf(roots: SetupRoots): string | undefined {
  for (const candidate of [roots.downloadRoot, ...Object.values(roots.mediaRoots ?? {})]) {
    const trimmed = candidate?.trim() ?? "";
    if (trimmed.length > 0) return trimmed;
  }
  return undefined;
}
