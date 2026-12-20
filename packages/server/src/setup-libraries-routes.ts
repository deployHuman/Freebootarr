/**
 * The setup wizard's library and download-client routes: ask a media server
 * where its media lives, and ask a download client where it writes.
 *
 * A router module like `setup.ts`: `handleSetupLibrariesRoutes` returns true
 * when it handled the request and false otherwise.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  describeFsPath,
  isMediaServerImplementationId,
  mediaServerImplementation,
  suggestedRoots,
  type MediaLibrary,
  type MediaServerImplementationId,
  type MediaType,
} from "@freebootarr/core";
import { HttpError, readJson, requireMethod, requireText, send } from "./http.js";
import { integrationFailure } from "./integrations.js";
import { mediaServerClientOptions } from "./media-server-options.js";
import { defaultProviderService } from "./default-provider-service.js";
import type { SetupRouteDeps } from "./setup-route-deps.js";
import {
  clientPathsAnswer,
  clientPathsRequestOf,
} from "./setup-client-paths.js";
import { librariesHint } from "./setup-report.js";

/** The wizard's second step: the folders a media server already has, and the roots they suggest. */
export interface SetupLibrariesAnswer {
  readonly app: MediaServerImplementationId;
  readonly libraries: readonly MediaLibrary[];
  readonly suggestions: readonly {
    readonly key: string;
    readonly mediaType: MediaType;
    readonly path: string;
    readonly library: string;
  }[];
  /** What a person has to do next, or null when a suggestion is usable as it stands. */
  readonly hint: string | null;
}

/**
 * The library request: a connection, nothing else.
 *
 * `requireText` names the field a caller got wrong, which is the difference
 * between a wizard highlighting the key box and a person guessing.
 */
function librariesRequestOf(body: unknown): {
  kind: MediaServerImplementationId;
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
} {
  if (typeof body !== "object" || body === null) {
    throw new HttpError(400, "body must be an object with baseUrl and apiKey");
  }
  const record = body as Record<string, unknown>;
  // `jellyfin` is the pre-registry default: a client that predates `kind` asked
  // the only available server it knew. New callers name the kind.
  const kindValue = record.kind === undefined ? "jellyfin" : requireText(record.kind, "kind");
  if (!isMediaServerImplementationId(kindValue)) {
    throw new HttpError(400, "kind must name a media server");
  }
  const timeoutMs =
    typeof record.timeoutMs === "number" &&
    Number.isFinite(record.timeoutMs) &&
    record.timeoutMs > 0
      ? record.timeoutMs
      : undefined;
  return {
    kind: kindValue,
    baseUrl: requireText(record.baseUrl, "baseUrl"),
    apiKey: requireText(record.apiKey, "apiKey"),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  };
}

/**
 * The upstream call on its own, so the route's error translation stays one line.
 *
 * A key the server refuses must leave here as `auth` (and become a 401), never
 * as an empty list: "you may not read this" and "there is nothing to read" lead
 * a person to different fixes.
 */
async function libraryListing(asked: {
  kind: MediaServerImplementationId;
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
}): Promise<readonly MediaLibrary[]> {
  const implementation = mediaServerImplementation(asked.kind);
  if (implementation === null) {
    throw new HttpError(400, `${asked.kind} is not a media server this build knows`);
  }
  if (!implementation.available) {
    throw new HttpError(
      400,
      `${implementation.label} is recognised, but this build has no adapter for it ` +
        `(${implementation.unavailableReason})`,
    );
  }
  if (!implementation.capabilities.libraries) {
    throw new HttpError(400, `${implementation.label} cannot list its libraries`);
  }
  try {
    const port = implementation.client({
      instanceId: `setup-${asked.kind}`,
      baseUrl: asked.baseUrl,
      secret: asked.apiKey,
      settings: {},
      options: mediaServerClientOptions(
        asked.timeoutMs === undefined ? {} : { timeoutMs: asked.timeoutMs },
      ),
    });
    if (port.libraries === undefined) {
      throw new HttpError(400, `${implementation.label} cannot list its libraries`);
    }
    return await port.libraries();
  } catch (error) {
    if (error instanceof HttpError) throw error;
    integrationFailure(error);
  }
}

export async function handleSetupLibrariesRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  _method: string,
  deps: SetupRouteDeps,
): Promise<boolean> {
  if (path === "/api/setup/libraries") {
    // The media server already knows where the media is, so the wizard asks it
    // instead of making a person type the same path again. A read: nothing is
    // written here, and the key is only ever sent upstream — never echoed.
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = await readJson(request);
    const asked = librariesRequestOf(body);
    const libraries = await libraryListing(asked);
    const suggestions = suggestedRoots(libraries);

    // A media server on another host reports that host's paths; only this
    // process can say whether they mean anything here. A mismatch is a hint,
    // not a refusal — the person may be one mount away from making it real.
    const checked = await Promise.all(
      suggestions.map(async (suggestion) => ({
        path: suggestion.path,
        ...(await describeFsPath(suggestion.path)),
      })),
    );
    const unseen = checked.filter((entry) => !entry.exists).map((entry) => entry.path);

    const answer: SetupLibrariesAnswer = {
      app: asked.kind,
      libraries,
      suggestions,
      hint: librariesHint(libraries, suggestions, unseen),
    };
    send(response, 200, answer);
    return true;
  }

  if (path === "/api/setup/client-paths") {
    // A download client reports its save paths in its own namespace; this route
    // reads one listing and derives the `pathMappings` entry that would join it
    // to `import.download_root`. A read: no provider row is touched, and the
    // answer never carries a secret — only paths.
    if (!requireMethod(request, response, ["POST"])) return true;
    const asked = clientPathsRequestOf(await readJson(request));
    const answer =
      deps.clientPaths === undefined
        ? await clientPathsAnswer(
            defaultProviderService(),
            asked.providerId,
            deps.state.roots().downloadRoot,
          )
        : await deps.clientPaths(asked.providerId);
    send(response, 200, answer);
    return true;
  }

  return false;
}
