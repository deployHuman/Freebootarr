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
 */

import { CONFIG } from "../../config/index.js";
import { createHttpClient, HttpError, type HttpClient } from "../../http/index.js";
import { isRecord } from "../../json.js";
import {
  IndexerError,
  type DownloadPayload,
  type Indexer,
  type IndexerCapabilities,
  type IndexerSearchOptions,
  type Release,
  type SearchRequest,
  type SearchMode,
} from "../types.js";
import { looksLikeNzb, looksLikeTorrent } from "../payload.js";
import { fallbackOf, readDefinitionPath, parseDefinitionPath, readField, transformValue } from "./path.js";
import { parseHtml, selectAll, selectFirst, textContent, type HtmlNode } from "./html.js";
import type {
  DefinitionCredential,
  DefinitionField,
  DefinitionFieldSpec,
  DefinitionSelectorField,
  DefinitionTemplateField,
  IndexerDefinition,
} from "./types.js";

/**
 * The transport's vocabulary into the indexer's.
 *
 * `createHttpClient` throws `HttpError`; every caller above an `Indexer` expects
 * `IndexerError`, because that is what the dispatcher branches on (a refusal it may
 * retry, a rate limit it must back off from, a payload it must forget). A definition
 * cannot widen this map: it is the same vocabulary Torznab reports.
 */
function indexerErrorFromHttp(error: HttpError, what: string): IndexerError {
  const kind =
    error.kind === "auth"
      ? "auth"
      : error.kind === "rate-limited"
        ? "rate-limited"
        : error.kind === "invalid-response" || error.kind === "too-large"
          ? "invalid-response"
          : error.kind === "unsupported"
            ? "unsupported"
            : "unavailable";
  return new IndexerError(kind, `${what}: ${error.message}`, {
    cause: error,
    ...(error.retryAfterMs === null ? {} : { retryAfterMs: error.retryAfterMs }),
  });
}

/** Which capability mode a request kind needs. */
const MODE_OF_KIND: Readonly<Record<SearchRequest["kind"], SearchMode>> = {
  text: "search",
  tv: "tv",
  movie: "movie",
  music: "music",
};

/**
 * One HTML field read out of one row.
 *
 * `attr` reads a link (`href`) or a tooltip; without it the cell's text is read.
 * The transforms are the same registry a JSON field uses — a size is still
 * `"1.2 GB"` in the cell and still becomes bytes through `size`.
 */
function readSelectorField(node: HtmlNode, field: DefinitionSelectorField): string | null {
  const match = selectFirst(node, field.selector);
  if (match === null) return fallbackOf(field);
  const raw =
    field.attr === undefined
      ? textContent(match)
      : (match.attrs[field.attr.toLowerCase()] ?? null);
  const transformed = transformValue(raw, field.transform ?? "text", field);
  if (transformed !== null && transformed.length > 0) return transformed;
  return fallbackOf(field);
}

/**
 * One templated field: `/download/{fid}/{filename}`.
 *
 * Each hole is read through the same restricted path reader a plain field uses,
 * and each value is encoded on its own, so a filename with a slash or a `?`
 * stays one path segment. A hole that does not resolve skips the row unless the
 * field declares a fallback.
 */
function readTemplateField(row: unknown, field: DefinitionTemplateField): string | null {
  let missing = false;
  const filled = field.template.replace(/\{([^}]*)\}/g, (_match, hole: string) => {
    const segments = parseDefinitionPath(hole.trim());
    const value = segments === null ? null : readDefinitionPath(row, segments);
    if (typeof value !== "string" && typeof value !== "number") {
      missing = true;
      return "";
    }
    return encodeURIComponent(String(value));
  });
  if (missing) {
    return fallbackOf(field);
  }
  return filled;
}

/**
 * The `name=value` pairs a response set, in the order it set them.
 *
 * Only the pair is kept: attributes such as `Path` and `HttpOnly` belong to a
 * browser's policy, and this client has exactly one origin to send them to.
 */
function cookiesFrom(headers: Headers): string[] {
  const raw =
    typeof (headers as { getSetCookie?: () => string[] }).getSetCookie === "function"
      ? (headers as { getSetCookie: () => string[] }).getSetCookie()
      : (headers.get("set-cookie") === null ? [] : [headers.get("set-cookie") as string]);
  return raw
    .map((entry) => entry.split(";")[0]?.trim() ?? "")
    .filter((entry) => entry.length > 0);
}

/** How many skip reasons one search remembers. Bounded: a bad page is not a log. */
const MAX_SKIP_RECORDS = 50;

export interface DefinitionSearchDiagnostics {
  readonly definitionId: string;
  /** The request the interpreter built, after placeholder substitution. */
  readonly path: string;
  /** Rows the response carried, before any were skipped. */
  readonly rows: number;
  /** Rows that did not become a release, with the reason for each. */
  readonly skipped: readonly { readonly index: number; readonly reason: string }[];
  /** Rows dropped because the caller's limit was reached. */
  readonly truncated: number;
}

export class DefinitionIndexer implements Indexer {
  readonly id: string;
  readonly name: string;
  readonly protocol: IndexerDefinition["protocol"];
  readonly privacy: IndexerDefinition["privacy"];
  /** The declared pacing, clamped; the manager reads this like any other adapter's. */
  readonly requestDelayMs: number;

  private readonly definition: IndexerDefinition;
  private readonly http: HttpClient;
  private readonly credentials: Readonly<Partial<Record<DefinitionCredential, string>>>;
  /** The session a login established; one cookie header, reused until refused. */
  private session: string | null = null;
  private loggingIn: Promise<string | null> | null = null;
  private diagnostics: DefinitionSearchDiagnostics | null = null;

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
    this.credentials = options.credentials ?? {};
    this.id = options.id ?? definition.id;
    this.name = options.name ?? definition.name;
    this.protocol = definition.protocol;
    this.privacy = definition.privacy;

    const pace = CONFIG.indexer.requestDelayMs;
    const asked = definition.requestDelayMs ?? pace.default;
    // `num()` always sets a maximum; `SettingSpec` types it optional because a
    // text leaf has none. An absent bound is no bound, never a second number.
    this.requestDelayMs = Math.min(Math.max(asked, 0), pace.max ?? Number.MAX_SAFE_INTEGER);

    this.http = createHttpClient({
      baseUrl: definition.baseUrl,
      timeoutMs: CONFIG.http.timeoutMs.default,
      maxRedirects: CONFIG.http.maxRedirects.default,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
  }

  /** Whether the search response is an HTML page rather than a JSON document. */
  private get html(): boolean {
    return this.definition.response === "html";
  }

  private headers(accept: string): Record<string, string> {
    return {
      accept,
      ...this.requestHeaders(),
      ...(this.session === null ? {} : { cookie: this.session }),
    };
  }

  /**
   * The definition's headers, with `{apiKey}` filled from the stored secret.
   *
   * UNIT3D-style APIs authenticate with `Authorization: Bearer <key>`, not a
   * query parameter. The document stays secret-free: it names the hole, and the
   * value never appears in the file, the listing or a search report. A key with a
   * newline is refused rather than allowed to become a second header.
   */
  private requestHeaders(): Record<string, string> {
    const declared = this.definition.request.headers ?? {};
    const filled: Record<string, string> = {};
    for (const [name, value] of Object.entries(declared)) {
      if (!value.includes("{apiKey}")) {
        filled[name] = value;
        continue;
      }
      const key = this.credentialFor("apiKey");
      if (/[\r\n]/.test(key)) {
        throw new IndexerError("auth", `${this.name}: the stored apiKey contains a line break`);
      }
      filled[name] = value.replaceAll("{apiKey}", key);
    }
    return filled;
  }

  /**
   * The stored credential a login field asks for, or a refusal naming it.
   *
   * `twoFactor` is the one that may be absent: a site with 2FA optional expects
   * its field with an empty value, and sends that itself. A site that requires it
   * answers with its failure page, which is the honest outcome rather than a
   * refusal invented here.
   */
  private credentialFor(name: DefinitionCredential): string {
    const value = this.credentials[name];
    if (name === "twoFactor") return value ?? "";
    if (name === "apiKey") {
      if (value === undefined || value.trim().length === 0) {
        throw new IndexerError("auth", `${this.name} needs an API key to search, and none is stored`);
      }
      return value.trim();
    }
    if (value === undefined || value.trim().length === 0) {
      throw new IndexerError("auth", `${this.name} needs a ${name} to log in, and none is stored`);
    }
    return value;
  }

  /**
   * Log in once and keep the cookie.
   *
   * Two requests, both of which a form login needs: the page first, because a
   * site often sets its session cookie there and validates it on the POST, then
   * the form itself. The POST is sent with `redirects: "manual"` so the hop that
   * carries `set-cookie` is observed rather than followed and discarded.
   *
   * A 2xx answer is read: a page that still shows the failure selector is a
   * refused credential even though the status was fine, which is how most PHP
   * logins report a wrong password.
   */
  private async login(signal: AbortSignal | undefined): Promise<string | null> {
    const auth = this.definition.auth;
    if (auth === undefined) return null;
    if (this.session !== null) return this.session;
    if (this.loggingIn !== null) return this.loggingIn;

    this.loggingIn = (async () => {
      const jar = new Map<string, string>();
      const absorb = (headers: Headers): void => {
        for (const pair of cookiesFrom(headers)) {
          const at = pair.indexOf("=");
          if (at > 0) jar.set(pair.slice(0, at), pair.slice(at + 1));
        }
      };
      const cookieHeader = (): string =>
        [...jar.entries()].map(([name, value]) => `${name}=${value}`).join("; ");

      const form = new URLSearchParams();
      for (const [field, credential] of Object.entries(auth.fields)) {
        form.set(field, this.credentialFor(credential));
      }

      try {
        const form_page = await this.http.request({
          url: this.relative(auth.path),
          headers: this.headers("text/html"),
          redirects: "manual",
          // A login page is a document, not a payload: same bound as the
          // results page, not the 16 MiB torrent one.
          maxBytes: CONFIG.http.maxXmlBytes.default,
          ...(signal === undefined ? {} : { signal }),
        });
        absorb(form_page.headers);

        const response = await this.http.request({
          url: this.relative(auth.path),
          method: "POST",
          headers: {
            ...this.headers("text/html"),
            "content-type": "application/x-www-form-urlencoded",
            ...(jar.size === 0 ? {} : { cookie: cookieHeader() }),
          },
          body: form.toString(),
          redirects: "manual",
          retryable: false,
          maxBytes: CONFIG.http.maxXmlBytes.default,
          ...(signal === undefined ? {} : { signal }),
        });
        absorb(response.headers);

        if (response.status >= 300 && response.status < 400) {
          // The usual success answer. The cookie the hop set is the session; if
          // it set none, an existing one from the page request is what it kept.
          if (jar.size === 0) {
            throw new IndexerError("auth", `${this.name} accepted the login but set no session cookie`);
          }
          return cookieHeader();
        }
        if (response.status < 200 || response.status >= 300) {
          throw new IndexerError("auth", `${this.name} refused the login (HTTP ${response.status})`);
        }

        const answered = parseHtml(response.text());
        if (auth.failureSelector !== undefined) {
          const failure = selectFirst(answered, auth.failureSelector);
          if (failure !== null) {
            const detail = textContent(failure);
            throw new IndexerError(
              "auth",
              `${this.name} refused the login${detail.length === 0 ? "" : `: ${detail}`}`,
            );
          }
        }
        if (auth.successSelector !== undefined && selectFirst(answered, auth.successSelector) === null) {
          throw new IndexerError(
            "auth",
            `${this.name} answered the login without the page a signed-in session shows`,
          );
        }
        if (jar.size === 0) {
          throw new IndexerError("auth", `${this.name} accepted the login but set no session cookie`);
        }
        return cookieHeader();
      } catch (error) {
        if (HttpError.is(error)) throw indexerErrorFromHttp(error, `${this.name} could not log in`);
        throw error;
      }
    })().finally(() => {
      this.loggingIn = null;
    });

    this.session = await this.loggingIn;
    return this.session;
  }

  /** Establish the session when the definition has one, before a site request. */
  private async withSession(signal: AbortSignal | undefined): Promise<string | null> {
    if (this.definition.auth === undefined) return null;
    return this.login(signal);
  }

  private async fetchJson(path: string, signal: AbortSignal | undefined): Promise<unknown> {
    return this.withSessionRetry(signal, () =>
      this.http.getJson(this.relative(path), {
        headers: this.headers("application/json"),
        ...(signal === undefined ? {} : { signal }),
      }),
    );
  }

  private async fetchText(path: string, signal: AbortSignal | undefined): Promise<string> {
    return this.withSessionRetry(signal, () =>
      this.http.getText(this.relative(path), {
        headers: this.headers("text/html"),
        // A results page is a document, not a payload: parse it under the
        // caps-document bound instead of inheriting the 16 MiB torrent one.
        maxBytes: CONFIG.http.maxXmlBytes.default,
        ...(signal === undefined ? {} : { signal }),
      }),
    );
  }

  /**
   * One request, with one re-login when the session has expired.
   *
   * A site that logs the session out answers with its login page or a 401; both
   * mean the cookie is gone, not that the definition is wrong. The retry is
   * capped at one so a site that refuses every attempt cannot loop.
   */
  private async withSessionRetry<T>(
    signal: AbortSignal | undefined,
    send: () => Promise<T>,
    classify?: (error: HttpError) => IndexerError,
  ): Promise<T> {
    const mapped = (error: HttpError): IndexerError =>
      classify?.(error) ?? indexerErrorFromHttp(error, `${this.name} could not answer`);
    await this.withSession(signal);
    try {
      return await send();
    } catch (error) {
      const refused =
        (HttpError.is(error) && error.kind === "auth") ||
        (!HttpError.is(error) && IndexerError.is(error) && error.kind === "auth");
      if (!refused || this.definition.auth === undefined || this.session === null) {
        if (HttpError.is(error)) throw mapped(error);
        throw error;
      }
      this.session = null;
      await this.withSession(signal);
      try {
        return await send();
      } catch (retryError) {
        if (HttpError.is(retryError)) throw mapped(retryError);
        throw retryError;
      }
    }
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
    return this.diagnostics;
  }

  /**
   * Build the request path from the caller's request.
   *
   * The placeholder values are the only place caller input reaches a URL, and each
   * is encoded: `query` through `encodeURIComponent`, the numbers through a strict
   * integer check. A category set is joined from the definition's own site ids, so
   * a caller cannot inject one.
   */
  private pathFor(request: SearchRequest, limit: number, offset: number): string {
    const declared = this.definition.categories;
    const wanted = request.categories ?? [];
    // Canonical → the site's own ids, through the definition's declared pairs
    // only. A caller cannot put a value into a URL that the definition did not
    // already name.
    const siteCategories =
      wanted.length === 0 ? [] : declared.filter((pair) => wanted.includes(pair.canonical)).map((pair) => pair.site);
    const separator = this.definition.request.categorySeparator ?? ",";

    const wantsKey = this.definition.request.path.includes("{apiKey}");
    const values: Record<string, string> = {
      query: request.kind === "text" ? encodeURIComponent(request.query) : encodeURIComponent(request.query ?? ""),
      limit: String(limit),
      offset: String(offset),
      categories: siteCategories.map((site) => encodeURIComponent(site)).join(separator),
      season: "season" in request && request.season !== undefined ? String(request.season) : "",
      episode: "episode" in request && request.episode !== undefined ? String(request.episode) : "",
      // Refused by name when absent: an empty key would be a request the site
      // answers with its login page, which reads as "no results".
      apiKey: wantsKey ? encodeURIComponent(this.credentialFor("apiKey")) : "",
    };

    return this.definition.request.path.replace(/\{([A-Za-z]+)\}/g, (_match, name: string) => values[name] ?? "");
  }

  /**
   * The declared path is site-absolute (`/search`); the client is given it as a
   * path *relative to its base*, so a definition whose `baseUrl` carries a prefix
   * (`https://api.example.test/v1`) keeps that prefix. Handing the client the
   * leading slash would resolve it from the origin and silently drop `/v1`.
   */
  private relative(path: string): string {
    return path.replace(/^\/+/, "");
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
    const path = this.pathFor(request, limit, offset);

    this.diagnostics = this.html
      ? this.mapHtmlRows(await this.fetchText(path, options.signal), limit)
      : this.mapRows(await this.fetchJson(path, options.signal), limit);
    return this.lastReleases ?? [];
  }

  private lastReleases: Release[] = [];

  /** Where the rows are, in the shape the response mode declares. */
  private mapRows(payload: unknown, limit: number): DefinitionSearchDiagnostics {
    const declared = this.definition.rows;
    const at = "at" in declared ? parseDefinitionPath(declared.at) : null;
    const rowsAt = at === null ? null : readDefinitionPath(payload, at);
    return this.mapRowList(Array.isArray(rowsAt) ? rowsAt : [], limit);
  }

  /** The same row mapping over the nodes a selector matched. */
  private mapHtmlRows(html: string, limit: number): DefinitionSearchDiagnostics {
    const declared = this.definition.rows;
    const rows = "selector" in declared ? selectAll(parseHtml(html), declared.selector) : [];
    return this.mapRowList(rows, limit);
  }

  /**
   * Walk the rows and map each into a `Release`.
   *
   * Both ends are bounded: the row set is capped at the definition's own `maxLimit`
   * (a definition cannot ask the interpreter to walk a million rows) and the
   * caller's limit decides how many are returned. A row with no title, or with
   * neither a download link nor an info page, is skipped with a reason.
   */
  private mapRowList(rows: readonly unknown[], limit: number): DefinitionSearchDiagnostics {
    const ceiling = this.definition.capabilities.maxLimit;
    const considered = rows.slice(0, ceiling);
    const skipped: { index: number; reason: string }[] = [];
    const releases: Release[] = [];

    considered.forEach((row, index) => {
      if (releases.length >= limit) return;
      const mapped = this.releaseOf(row, index);
      if (typeof mapped === "string") {
        if (skipped.length < MAX_SKIP_RECORDS) skipped.push({ index, reason: mapped });
        return;
      }
      releases.push(mapped);
    });

    this.lastReleases = releases;
    const truncated = Math.max(rows.length - considered.length, 0) + Math.max(considered.length - limit - skipped.length, 0);

    return {
      definitionId: this.definition.id,
      path: this.definition.request.path,
      rows: rows.length,
      skipped,
      truncated: Math.max(truncated, 0),
    };
  }

  /** One row as a `Release`, or the reason it is not one. */
  private releaseOf(row: unknown, index: number): Release | string {
    if (!isRecord(row)) return "the row is not an object";
    const fields = this.definition.rows.fields;

    const title = this.fieldValue(row, fields.title);
    if (title === null) return "rows.fields.title did not resolve to a title";

    const download = fields.downloadUrl === undefined ? null : this.fieldValue(row, fields.downloadUrl);
    const info = fields.infoUrl === undefined ? null : this.fieldValue(row, fields.infoUrl);
    if (download === null && info === null) {
      return "no downloadUrl and no infoUrl: the release could not be fetched";
    }

    const guid = (fields.guid === undefined ? null : this.fieldValue(row, fields.guid)) ?? download ?? info ?? `${index}:${title}`;
    const size = this.numberField(row, fields.size);
    const publishedAt = fields.publishedAt === undefined ? null : this.fieldValue(row, fields.publishedAt);
    const siteCategory = fields.category === undefined ? null : this.fieldValue(row, fields.category);
    const seeders = this.numberField(row, fields.seeders);
    const peers = this.numberField(row, fields.peers);

    // The link the caller is handed must be absolute. A relative href is resolved
    // against the definition's base, never against the interpreter's own origin.
    const absolute = (value: string | null): string | null => {
      if (value === null) return null;
      try {
        return new URL(value, `${this.definition.baseUrl}/`).toString();
      } catch {
        return null;
      }
    };

    const downloadUrl = absolute(download) ?? absolute(info);
    if (downloadUrl === null) return "the download link did not resolve to an absolute URL";

    return {
      id: guid,
      title,
      sizeBytes: size,
      publishedAt,
      categories: this.canonicalCategoriesOf(siteCategory),
      indexerCategories: siteCategory === null ? [] : [siteCategory],
      downloadUrl,
      infoUrl: absolute(info),
      guid,
      protocol: this.protocol,
      seeders,
      peers,
      magnetUri: downloadUrl.startsWith("magnet:") ? downloadUrl : null,
      infoHash: null,
    };
  }

  /**
   * One field out of one row, read the way the response mode declares.
   *
   * The two readers stay separate on purpose: a JSON field names a path, an HTML
   * field names a selector, and validation has already refused a document whose
   * shape disagrees with its `response`.
   */
  private fieldValue(row: unknown, field: DefinitionFieldSpec): string | null {
    if ("template" in field) return readTemplateField(row, field);
    if (this.html && "selector" in field) return readSelectorField(row as HtmlNode, field);
    return readField(row, field as DefinitionField);
  }

  /**
   * A numeric field: the definition's own transform when it declares one, `number`
   * when it does not.
   *
   * The declared transform must win — a `size` field says `"1.5 GB"` and only the
   * `size` transform turns that into bytes. Forcing `number` here would silently
   * ignore the author's choice and yield `null` for every human-readable size.
   */
  private numberField(row: unknown, field: DefinitionFieldSpec | undefined): number | null {
    if (field === undefined || "template" in field) return null;
    const text = this.fieldValue(row, { ...field, transform: field.transform ?? "number" });
    if (text === null) return null;
    const value = Number(text);
    return Number.isFinite(value) && value >= 0 ? value : null;
  }

  /** The site's category for a row, mapped back to our canonical ids. */
  private canonicalCategoriesOf(siteCategory: string | null): readonly number[] {
    if (siteCategory === null) return [];
    const declared = this.definition.categories;
    if (declared.length === 0) return [];
    const wanted = siteCategory.trim().toLowerCase();
    const matches = declared.filter((pair) => pair.site.trim().toLowerCase() === wanted);
    return matches.map((pair) => pair.canonical);
  }

  /**
   * Fetch the payload with the session the login established.
   *
   * A definition still declares one search request; this is not a second,
   * definition-controlled request. It is the same `downloadUrl` the row already
   * carried, fetched through the shared client so the origin lock, redirects,
   * byte cap and retries stay the client's. The whole point is the cookie: a
   * private tracker's download link is only valid for the signed-in session,
   * and a download client cannot hold that cookie.
   *
   * `unsupported` is for a definition that declares no `downloadUrl` at all: its
   * release link is handed to the client unchanged. Every other failure is
   * classified, so a deleted release is `gone`, a lost session is `auth` and an
   * HTML error page is not mistaken for a torrent.
   */
  async resolve(downloadUrl: string): Promise<DownloadPayload> {
    if (this.definition.rows.fields.downloadUrl === undefined) {
      throw new IndexerError(
        "unsupported",
        `${this.name} declares no downloadUrl; the client fetches the release's info link`,
      );
    }
    const target = downloadUrl.trim();
    if (target.startsWith("magnet:")) return { kind: "magnet", uri: target };

    let absolute: string;
    try {
      absolute = new URL(target, `${this.definition.baseUrl}/`).toString();
    } catch {
      throw new IndexerError("invalid-response", `${this.name}: download url is not absolute`);
    }

    const response = await this.withSessionRetry(
      undefined,
      () =>
        this.http.request({
          url: absolute,
          headers: this.headers("application/x-bittorrent, application/x-nzb, */*"),
          maxBytes: CONFIG.http.maxPayloadBytes.default,
        }),
      (error) => {
        if (error.status === 404 || error.status === 410) {
          return new IndexerError(
            "gone",
            `${this.name}: the release is gone (HTTP ${error.status})`,
            { cause: error },
          );
        }
        return indexerErrorFromHttp(error, `${this.name} could not fetch the release`);
      },
    );

    if (looksLikeTorrent(response.bytes)) {
      return { kind: "torrent", bytes: response.bytes };
    }
    if (looksLikeNzb(response.bytes)) {
      return { kind: "nzb", bytes: response.bytes };
    }
    throw new IndexerError(
      "invalid-response",
      `${this.name}: payload is neither a torrent nor an nzb (received ${response.bytes.byteLength} bytes)`,
    );
  }

  /** Proves the endpoint answers now: one minimal search, never a cached answer. */
  async test(): Promise<void> {
    const path = this.pathFor({ kind: "text", query: "test", limit: 1 }, 1, 0);
    if (this.html) {
      // A page that parses is the proof that the site answered. Whether it holds
      // rows is the search's business; an empty result is a legitimate answer.
      parseHtml(await this.fetchText(path, undefined));
      return;
    }

    let payload: unknown;
    try {
      payload = await this.fetchJson(path, undefined);
    } catch (error) {
      if (HttpError.is(error)) throw indexerErrorFromHttp(error, `${this.name} did not answer`);
      throw error;
    }
    const declared = this.definition.rows;
    const at = "at" in declared ? parseDefinitionPath(declared.at) : null;
    if (at === null || !Array.isArray(readDefinitionPath(payload, at))) {
      const rowsAt = "at" in declared ? declared.at : "";
      throw new IndexerError(
        "invalid-response",
        `${this.name} answered, but rows.at (${rowsAt}) is not an array`,
      );
    }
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
