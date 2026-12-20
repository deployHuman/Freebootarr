/**
 * A site definition: the facts an indexer's adapter needs, as data.
 *
 * This module implements the data/code boundary rather than introducing a new
 * decision:
 *
 * - **Data owns site facts** — identity, URL, protocol, privacy, the capability
 *   declaration, the canonical↔site category map, the request path and its
 *   template variables, per-field extraction with a fixed set of transforms.
 * - **Code owns invariants** — the interpreter, dispatch, the shared HTTP client
 *   (timeouts, redirects, byte caps), the request cap, the row cap and every
 *   refusal. A definition cannot express control flow, a loop, a condition or a
 *   script; it names a path and a transform, and both come from closed sets.
 *
 * That is what makes a definition safe to treat as data even though it arrives
 * from outside this process: the worst a malformed one can do is produce no
 * results and a reason, never a request the interpreter did not build.
 *
 * The shape is versioned. `version: 1` is the only accepted value, because a
 * definition written against another schema is a refusal that says so rather than
 * a set of fields quietly interpreted as something else.
 *
 * **JSON responses only, in version 1.** An HTML site needs a selector engine,
 * and choosing one is its own decision; a catalogue entry stays
 * `definition-required` until then. The vertical this proves is the whole
 * pipeline — capability declaration, request template, row walk, transforms,
 * release mapping — over a response shape the interpreter already understands.
 */

import type { IndexerPrivacy, IndexerProtocol, SearchMode } from "../types.js";

/** The schema a JSON definition is written against. */
export const DEFINITION_VERSION = 1;

/**
 * Version 2 is version 1 plus an HTML response mode.
 *
 * It is a new version, not an option on the old one, because the *shape* of a
 * field changes: a JSON field names a `path`, an HTML field names a `selector`.
 * A version-1 document therefore stays exactly as strict as it was — a selector
 * in it is refused, not silently honoured — and the loader can say which
 * interpreter a file needs.
 */
export const DEFINITION_VERSION_HTML = 2;
export type DefinitionVersion = typeof DEFINITION_VERSION | typeof DEFINITION_VERSION_HTML;
export const DEFINITION_VERSIONS: readonly DefinitionVersion[] = [DEFINITION_VERSION, DEFINITION_VERSION_HTML];

/** How a definition's search response is read. Absent means JSON. */
export const DEFINITION_RESPONSE_MODES = ["json", "html"] as const;
export type DefinitionResponseMode = (typeof DEFINITION_RESPONSE_MODES)[number];

/** Transforms a field may name. Fixed here so a definition cannot invent one. */
export const DEFINITION_TRANSFORMS = ["text", "number", "size", "date", "regex", "fold"] as const;
export type DefinitionTransform = (typeof DEFINITION_TRANSFORMS)[number];

/** Date shapes the `date` transform understands. */
export const DEFINITION_DATE_FORMATS = ["iso", "unix", "unix-ms", "rfc2822", "ymd"] as const;
export type DefinitionDateFormat = (typeof DEFINITION_DATE_FORMATS)[number];

/**
 * Variables a request path may interpolate. A path naming anything else is a
 * refusal: an unknown variable is a request the definition's author meant and the
 * interpreter cannot honour, which is worse than a failed validation.
 */
export const DEFINITION_VARIABLES = [
  "query",
  "limit",
  "offset",
  "categories",
  "season",
  "episode",
  // A key in the query is how an API site authenticates (`?apikey=…`). It is a
  // secret, never a page fact, and the interpreter fills it from the provider's
  // stored credential. Diagnostics report the template, not the filled path, so
  // the value does not travel into a search report.
  "apiKey",
] as const;
/**
 * What to do with one column of an HTML result row.
 *
 * `selector` finds the cell inside the row; `attr` reads one of its attributes
 * instead of its text (`href` on a link, `title` on an anchor). The selector
 * grammar is the closed subset in `html.ts`: a selector it does not understand is
 * a refusal at load, never an empty column at search time.
 */
export interface DefinitionSelectorField {
  readonly selector: string;
  /** Attribute to read; absent reads the cell's text. */
  readonly attr?: string;
  readonly transform?: DefinitionTransform;
  /** `regex`: the pattern. The first capture group is used when there is one. */
  readonly pattern?: string;
  /** `date`: which shape the text is in. Defaults to `iso`. */
  readonly format?: DefinitionDateFormat;
  /** Used when the selector misses or the extracted value is empty. */
  readonly fallback?: string;
}

/**
 * The credentials a login form may be filled with.
 *
 * A closed set, for the same reason the request variables are closed: the values
 * travel into a site's form fields, and a definition may say *where* each goes
 * (`alt2FAToken` is one site's name for the second factor) but never invent a
 * fifth credential this build does not collect.
 */
export const DEFINITION_CREDENTIALS = ["username", "password", "twoFactor", "apiKey"] as const;
export type DefinitionCredential = (typeof DEFINITION_CREDENTIALS)[number];

/**
 * A login step: one form POST, then the session cookie every later request carries.
 *
 * It is deliberately one request. No JavaScript, no challenge token to solve, no
 * second factor beyond a token the operator already has. `successSelector` and
 * `failureSelector` are read against whatever the login answers; a 2xx page that
 * still shows the form is a refused credential, not a session.
 */
export interface DefinitionAuth {
  /** Site-relative path of the form's `action`. */
  readonly path: string;
  /** The site's field name → the credential that fills it. */
  readonly fields: Readonly<Record<string, DefinitionCredential>>;
  /** Selector that means "the credential was refused", read on a 2xx answer. */
  readonly failureSelector?: string;
  /** Selector that must be present after login; also what `test()` proves. */
  readonly successSelector?: string;
}

/**
 * A field built from several others, e.g. `/download/{fid}/{filename}`.
 *
 * A site that serves a JSON row with the id in one key and the name in another
 * has no single link field to read. The template is the smallest honest answer:
 * a literal with `{path}` holes, each resolved through the same restricted path
 * reader and URL-encoded separately, so a filename cannot inject a path segment.
 */
export interface DefinitionTemplateField {
  readonly template: string;
  /** Used when a hole does not resolve; absent means the row is skipped. */
  readonly fallback?: string;
}

/** One column of a row, read the way the definition's response mode requires. */
export type DefinitionFieldSpec = DefinitionField | DefinitionSelectorField | DefinitionTemplateField;

/** What to do with one column of a result row. */
export interface DefinitionField {
  /**
   * A path *within one row*: dotted names and numeric indexes only
   * (`data.name`, `items[0].title`). No wildcard, no function, no comparison —
   * anything that would make it a language is absent on purpose.
   */
  readonly path: string;
  readonly transform?: DefinitionTransform;
  /** `regex`: the pattern. The first capture group is used when there is one. */
  readonly pattern?: string;
  /** `date`: which shape the text is in. Defaults to `iso`. */
  readonly format?: DefinitionDateFormat;
  /** Used when the path is missing or the extracted value is empty. */
  readonly fallback?: string;
}

export interface DefinitionFields {
  readonly title: DefinitionFieldSpec;
  readonly downloadUrl?: DefinitionFieldSpec;
  readonly infoUrl?: DefinitionFieldSpec;
  readonly guid?: DefinitionFieldSpec;
  readonly size?: DefinitionFieldSpec;
  readonly publishedAt?: DefinitionFieldSpec;
  readonly category?: DefinitionFieldSpec;
  readonly seeders?: DefinitionFieldSpec;
  readonly peers?: DefinitionFieldSpec;
}

/** A canonical category id and the site's own id for it, in both directions. */
export interface DefinitionCategory {
  /** Our id (`categories.ts`). */
  readonly canonical: number;
  /** The site's id or name, used verbatim in the request and matched on a row. */
  readonly site: string;
}

export interface DefinitionCapabilities {
  readonly modes: Readonly<Partial<Record<SearchMode, boolean>>>;
  readonly defaultLimit: number;
  readonly maxLimit: number;
  /** Canonical ids this definition can answer. */
  readonly categories: readonly number[];
}

export interface DefinitionRequest {
  /**
   * The path, relative to `baseUrl`, with `{variable}` placeholders. A `..`
   * segment is a refusal: a definition may not walk out of its own base.
   */
  readonly path: string;
  readonly headers?: Readonly<Record<string, string>>;
  /** How several canonical categories become one `{categories}` value. */
  readonly categorySeparator?: string;
}

/**
 * Where the rows are, in the response the mode names.
 *
 * Exactly one of the two shapes is valid, and which one is decided by `response`:
 * a JSON document says `at`, an HTML page says `selector`. The union exists so a
 * caller cannot read the field of the other mode by accident.
 */
export type DefinitionRows =
  | { readonly at: string; readonly fields: DefinitionFields }
  | { readonly selector: string; readonly fields: DefinitionFields };

export interface IndexerDefinition {
  readonly version: DefinitionVersion;
  /** How the search response is read. Absent means `json`. */
  readonly response?: DefinitionResponseMode;
  /** Stable slug; also the adapter id and the stored file name. */
  readonly id: string;
  readonly name: string;
  readonly protocol: IndexerProtocol;
  readonly privacy: IndexerPrivacy;
  /** `https://` only: a definition is untrusted, so plaintext is refused. */
  readonly baseUrl: string;
  /** Declared pacing; clamped to config bounds by the interpreter. */
  readonly requestDelayMs?: number;
  readonly capabilities: DefinitionCapabilities;
  readonly request: DefinitionRequest;
  /** A login step, version 2 only. Absent means the site answers anonymously. */
  readonly auth?: DefinitionAuth;
  readonly rows: DefinitionRows;
  /** Canonical↔site category pairs. Empty means "no category filtering". */
  readonly categories: readonly DefinitionCategory[];
}

/**
 * Why a definition was refused, as a code a caller can branch on.
 *
 * One code per rule rather than one message, for the same reason the import
 * refusal vocabulary exists: a system that reports only "invalid" cannot be
 * debugged, and an operator editing JSON needs to know which field failed.
 */
export const DEFINITION_REFUSALS = [
  "not-an-object",
  "unknown-version",
  "bad-id",
  "bad-name",
  "bad-protocol",
  "bad-privacy",
  "bad-base-url",
  "bad-delay",
  "no-modes",
  "bad-limits",
  "bad-categories",
  "bad-category-pair",
  "bad-path",
  "bad-variable",
  "bad-header",
  "bad-rows-path",
  "bad-response",
  "bad-selector",
  "bad-auth",
  "bad-template",
  "missing-title",
  "bad-field",
  "bad-transform",
  "bad-date-format",
  "bad-regex",
  "field-path-too-deep",
] as const;
export type DefinitionRefusalCode = (typeof DEFINITION_REFUSALS)[number];

export interface DefinitionRefusal {
  /** The field that failed, in dotted form: `rows.fields.title.transform`. */
  readonly field: string;
  readonly code: DefinitionRefusalCode;
  readonly message: string;
}

export type DefinitionValidation =
  | { readonly ok: true; readonly definition: IndexerDefinition }
  | { readonly ok: false; readonly errors: readonly DefinitionRefusal[] };

/** Bound on a path's depth, so a pathological chain cannot be walked. */
export const DEFINITION_MAX_PATH_DEPTH = 8;
/** Bound on a definition's serialised size, checked by the store and the route. */
export const DEFINITION_MAX_BYTES = 64 * 1024;
