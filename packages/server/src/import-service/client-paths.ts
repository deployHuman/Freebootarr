import path from "node:path";
import {
  ProviderService,
  isWithinRoot,
  resolveClientPath,
  type ImportCandidate,
  type ImportRefusalReport,
  type ImportRequest,
} from "@freebootarr/core";

let processProviders: ProviderService | null = null;

/**
 * The process-wide registry, memoised the way acquisition memoises it: the
 * database underneath is the core's singleton, so this is one writer reached
 * through one object, not a second one.
 */
function providerService(): ProviderService {
  processProviders ??= new ProviderService();
  return processProviders;
}

interface ClientPathOutcome {
  readonly request: ImportRequest;
  readonly refusals: readonly ImportRefusalReport[];
}

function mappingRefusal(candidate: ImportCandidate, message: string): ImportRefusalReport {
  return { path: candidate.sourcePath, code: "unmapped-client-path", message };
}

/**
 * Resolve every candidate's source through the named client's namespace.
 *
 * The planner compares the source to its download-relative name. Give it
 * both in the local namespace, while deriving the destination from the
 * original reported name. Mapping a mount must not rename library files.
 *
 * A candidate that cannot be mapped is a refusal with `unmapped-client-path`
 * and is removed from the request, so it never reaches the planner and its
 * bytes are never touched. With no `clientId` nothing changes at all.
 */
export function withClientPaths(
  request: ImportRequest,
  service: ProviderService | undefined,
  allowAlreadyLocal: boolean,
): ClientPathOutcome {
  const clientId = request.clientId;
  if (clientId === undefined) return { request, refusals: [] };

  let mappings: readonly string[];
  try {
    const provider = (service ?? providerService()).get(clientId);
    if (provider === null && !allowAlreadyLocal) {
      const message = `download client "${clientId}" does not exist, so its paths cannot be mapped`;
      return {
        request: { ...request, files: [] },
        refusals: request.files.map((file) => mappingRefusal(file, message)),
      };
    }
    if (provider !== null && provider.kind !== "download-client") {
      const message = `provider "${clientId}" is an ${provider.kind}, not a download client`;
      return {
        request: { ...request, files: [] },
        refusals: request.files.map((file) => mappingRefusal(file, message)),
      };
    }
    const configured = provider?.settings.pathMappings;
    mappings = Array.isArray(configured)
      ? configured.filter((entry): entry is string => typeof entry === "string")
      : [];
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const message = `the path mappings of "${clientId}" could not be read: ${detail}`;
    return {
      request: { ...request, files: [] },
      refusals: request.files.map((file) => mappingRefusal(file, message)),
    };
  }

  const files: ImportCandidate[] = [];
  const targets = new Map<string, string>();
  const refusals: ImportRefusalReport[] = [];
  for (const file of request.files) {
    const alreadyLocal = allowAlreadyLocal && mappings.length === 0 && path.isAbsolute(file.sourcePath) &&
      isWithinRoot(request.downloadRoot, file.sourcePath);
    const resolved = alreadyLocal
      ? { ok: true as const, path: file.sourcePath }
      : resolveClientPath(mappings, file.sourcePath);
    if (!resolved.ok) {
      refusals.push(
        mappingRefusal(
          file,
          `"${file.relativeName}" was reported at "${file.sourcePath}", and ${resolved.detail} ` +
            `(${resolved.reason}); add a "<client path>=<local path>" mapping for "${clientId}"`,
        ),
      );
      continue;
    }
    const relativeName = path.relative(request.downloadRoot, resolved.path);
    if (targets.has(relativeName)) {
      refusals.push(mappingRefusal(file, "another reported file resolves to the same local source"));
      continue;
    }
    targets.set(relativeName, request.targetPath(file.relativeName));
    files.push({
      ...file,
      relativeName,
      sourcePath: resolved.path,
      reportedRelativeName: file.reportedRelativeName ?? file.relativeName,
    });
  }
  return {
    request: { ...request, files, targetPath: (name) => targets.get(name) ?? request.targetPath(name) },
    refusals,
  };
}
