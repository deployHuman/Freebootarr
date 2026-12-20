/**
 * The interpreter: a definition becomes an `Indexer`.
 *
 * Read this as the answer to "what can a definition make happen". It can cause
 * exactly one thing: a `GET` to `baseUrl` + a path it declared, with placeholders
 * the interpreter fills from the *request* the caller made. It cannot loop, branch,
 * chain a second request, or choose the method. The response is read with a path
 * and a closed set of transforms, and the result is mapped into `Release` with the
 * same validation the Torznab adapter applies.
 *
 * Everything the shared client owns stays its own: time, redirects, retries,
 * backoff and the byte cap. A definition declares `requestDelayMs`, which the
 * dispatcher's pacing already honours, and that is clamped here rather than
 * trusted.
 *
 * **Rejections are recorded.** A row that cannot become a `Release` is skipped —
 * one bad row must not lose a page — but the adapter keeps a bounded record of why,
 * because a search that returns three of fifty rows and says nothing is
 * impossible to debug. `lastSearch()` exposes that record, and the route and the
 * CLI print it.
 *
 * This file is the facade over `adapter/`: request construction, credential and
 * header rules, the login session, authenticated requests, response mapping,
 * diagnostics and the client operations each have one home there.
 */

import { CONFIG } from "../../config/index.js";
import { createHttpClient } from "../../http/index.js";
import {
  IndexerError,
  type DownloadPayload,
  type Indexer,
  type IndexerCapabilities,
  type IndexerSearchOptions,
  type Release,
  type SearchRequest,
} from "../types.js";
import type { DefinitionCredential, IndexerDefinition } from "./types.js";
import { DefinitionClient } from "./adapter/client.js";
import {
  SearchDiagnostics,
  type DefinitionSearchDiagnostics,
} from "./adapter/diagnostics.js";
export type { DefinitionSearchDiagnostics } from "./adapter/diagnostics.js";
import { mapHtmlRows, mapJsonRows } from "./adapter/mapping.js";
import { resolveDownload, testDefinition } from "./adapter/operations.js";
import { MODE_OF_KIND, requestPath } from "./adapter/request.js";

export class DefinitionIndexer implements Indexer {
  readonly id: string;
  readonly name: string;
  readonly protocol: IndexerDefinition["protocol"];
  readonly privacy: IndexerDefinition["privacy"];
  /** The declared pacing, clamped; the manager reads this like any other adapter's. */
  readonly requestDelayMs: number;

  private readonly definition: IndexerDefinition;
  private readonly client: DefinitionClient;
  private readonly diagnostics = new SearchDiagnostics();

  /**
   * `id` and `name` default to the definition's own, which is what a probe
   * wants. A provider row passes its own pair: the registry key, the pacer and
   * the search outcome all name the configured instance, and two providers may
   * share one definition without colliding.
   */
  constructor(
    definition: IndexerDefinition,
    options: {
      readonly fetch?: typeof fetch;
      readonly id?: string;
      readonly name?: string;
      /** What fills the login form the definition declares, if it declares one. */
      readonly credentials?: Readonly<Partial<Record<DefinitionCredential, string>>>;
    } = {},
  ) {
    this.definition = definition;
    this.id = options.id ?? definition.id;
    this.name = options.name ?? definition.name;
    this.protocol = definition.protocol;
    this.privacy = definition.privacy;

    const pace = CONFIG.indexer.requestDelayMs;
    const asked = definition.requestDelayMs ?? pace.default;
    // `num()` always sets a maximum; `SettingSpec` types it optional because a
    // text leaf has none. An absent bound is no bound, never a second number.
    this.requestDelayMs = Math.min(Math.max(asked, 0), pace.max ?? Number.MAX_SAFE_INTEGER);

    const http = createHttpClient({
      baseUrl: definition.baseUrl,
      timeoutMs: CONFIG.http.timeoutMs.default,
      maxRedirects: CONFIG.http.maxRedirects.default,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
    this.client = new DefinitionClient(definition, http, this.name, options.credentials ?? {});
  }

  /** Whether the search response is an HTML page rather than a JSON document. */
  private get html(): boolean {
    return this.definition.response === "html";
  }

  /** The capabilities the definition declares, in the shape the dispatcher compares. */
  async capabilities(): Promise<IndexerCapabilities> {
    const declared = this.definition.capabilities;
    return {
      modes: {
        search: declared.modes.search === true,
        tv: declared.modes.tv === true,
        movie: declared.modes.movie === true,
        music: declared.modes.music === true,
      },
      // A JSON definition names its own query parameter, so the contract it
      // publishes is the placeholder set it uses.
      parameters: this.definition.request.path.includes("{query") ? ["q"] : [],
      limits: { default: declared.defaultLimit, max: declared.maxLimit },
      categories: declared.categories,
      // One request, one page: the interpreter does not walk pages, so a non-zero
      // offset is answered with an empty list rather than by guessing where the
      // definition's next page is.
      pagination: "none",
    };
  }

  /** What the last `search` skipped, and why. Null before the first search. */
  lastSearch(): DefinitionSearchDiagnostics | null {
    return this.diagnostics.last();
  }

  async search(request: SearchRequest, options: IndexerSearchOptions = {}): Promise<readonly Release[]> {
    const mode = MODE_OF_KIND[request.kind];
    const declared = this.definition.capabilities;
    if (declared.modes[mode] !== true) {
      throw new IndexerError(
        "unsupported",
        `${this.name} does not answer a ${request.kind} search (it declares: ${Object.keys(declared.modes).join(", ")})`,
      );
    }

    const requested = request.limit ?? declared.defaultLimit;
    const limit = Math.min(Math.max(Math.trunc(requested), 1), declared.maxLimit);
    const offset = Math.max(Math.trunc(request.offset ?? 0), 0);
    const path = requestPath(this.definition, request, limit, offset, () => this.client.credentialFor("apiKey"));

    const mapped = this.html
      ? mapHtmlRows(this.definition, await this.client.fetchText(path, options.signal), limit)
      : mapJsonRows(this.definition, await this.client.fetchJson(path, options.signal), limit);
    this.diagnostics.record(mapped.diagnostics);
    return mapped.releases;
  }

  async resolve(downloadUrl: string): Promise<DownloadPayload> {
    return resolveDownload(this.client, this.definition, this.name, downloadUrl);
  }

  /** Proves the endpoint answers now: one minimal search, never a cached answer. */
  async test(): Promise<void> {
    return testDefinition(this.client, this.definition, this.name);
  }
}

/**
 * The link a grab hands the client when the adapter cannot resolve one.
 *
 * A definition with a `downloadUrl` resolves through its login session; a
 * definition with no download link, or a caller that deliberately keeps the
 * URL handoff, uses this helper instead. It is the release's own absolute
 * `downloadUrl`, which the client fetches directly.
 */
export function definitionGrabLink(release: Pick<Release, "downloadUrl">): string {
  const link = release.downloadUrl.trim();
  if (link.length === 0) {
    throw new IndexerError(
      "invalid-response",
      "a definition release has no downloadUrl to hand the client",
    );
  }
  return link;
}
