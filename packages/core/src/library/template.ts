/**
 * The one naming-template renderer, shared by preview and apply.
 *
 * A template is a setting, and a run may override it once. The renderer is the
 * only place that turns `{albumartist}/{release}/{track:02} {title}.{ext}` into
 * a path: a preview that rendered differently than the move would be a plan
 * describing a different operation.
 *
 * Values are sanitised before they become part of a path, because a title with
 * `AC/DC` or a colon must not invent a directory or a Windows-invalid name. A
 * missing value is an error, never an empty segment: `undefined` in a path is a
 * wrong path with a confident label.
 */

import { displaySafe, isSafePathSegment, MAX_PATH_SEGMENT_BYTES } from "../text/names.js";
import type { Settings } from "../settings/specs.js";
import type { MediaType } from "../domain.js";
import type { ScanTemplateValues } from "./scan-types.js";
import { mediaNaming } from "../media/index.js";

export const TEMPLATE_TOKENS = [
  "albumartist",
  "release",
  "disc",
  "track",
  "title",
  "year",
  "quality",
  "ext",
  "series",
  "season",
  "episode",
  "absolute",
] as const;
export type TemplateToken = (typeof TEMPLATE_TOKENS)[number];

const TOKEN_SET: ReadonlySet<string> = new Set(TEMPLATE_TOKENS);
const TOKEN_PATTERN = /\{([a-z]+)(?::(\d{1,2}))?\}/gi;
const FORBIDDEN_IN_SEGMENT = /[\\/:*?"<>|]/g;
const FORMAT_WIDTH = /^\d{1,2}$/;

export type TemplateErrorCode =
  | "unknown-token"
  | "bad-format"
  | "missing-value"
  | "empty-segment"
  | "invalid-segment";

export interface TemplateError {
  readonly code: TemplateErrorCode;
  readonly message: string;
}

export interface TemplateRender {
  readonly ok: true;
  readonly relativePath: string;
}

export type TemplateResult = TemplateRender | { readonly ok: false; readonly error: TemplateError };

function truncateUtf8(value: string, maxBytes: number): string {
  let result = "";
  for (const character of value) {
    if (Buffer.byteLength(result + character, "utf8") > maxBytes) break;
    result += character;
  }
  return result;
}

/**
 * One token value as a path-component-safe string, or null when nothing usable
 * is left. The replacement is display-safe first, so a control character never
 * reaches a path, then the characters a filesystem forbids become `-`.
 */
export function sanitiseTemplateValue(value: string | number): string | null {
  let safe = displaySafe(String(value)).replace(FORBIDDEN_IN_SEGMENT, "-");
  safe = safe.replace(/\s+/g, " ").trim().replace(/[. ]+$/g, "");
  if (safe.length === 0) return null;
  if (safe === "." || safe === "..") safe = "_";
  let check = isSafePathSegment(safe);
  if (!check.ok && check.reason === "reserved") {
    safe = `_${safe}`;
    check = isSafePathSegment(safe);
  }
  if (!check.ok && check.reason === "too-long") {
    safe = truncateUtf8(safe, MAX_PATH_SEGMENT_BYTES);
    check = isSafePathSegment(safe);
  }
  return check.ok ? safe : null;
}

function valueOf(
  values: ScanTemplateValues,
  token: TemplateToken,
): string | number | null {
  const value = values[token];
  if (typeof value === "string") return value.length === 0 ? null : value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return null;
}

interface PartFailure {
  readonly error: TemplateError;
  /** A missing value may be omitted by an optional [bracket] group. */
  readonly missing: boolean;
}

function renderTokens(
  text: string,
  values: ScanTemplateValues,
): { readonly ok: true; readonly text: string } | { readonly ok: false; readonly failure: PartFailure } {
  let failure: PartFailure | null = null;
  const rendered = text.replace(
    TOKEN_PATTERN,
    (whole: string, rawToken: string, rawFormat: string | undefined): string => {
      if (failure !== null) return whole;
      const token = rawToken.toLowerCase();
      if (!TOKEN_SET.has(token)) {
        failure = {
          error: {
            code: "unknown-token",
            message: `the template names {${rawToken}}, which is not a template token`,
          },
          missing: false,
        };
        return whole;
      }
      if (rawFormat !== undefined && !FORMAT_WIDTH.test(rawFormat)) {
        failure = {
          error: {
            code: "bad-format",
            message: `{${rawToken}:${rawFormat}} needs a one- or two-digit width`,
          },
          missing: false,
        };
        return whole;
      }
      const typed = token as TemplateToken;
      const value = valueOf(values, typed);
      if (value === null) {
        failure = {
          error: {
            code: "missing-value",
            message: `the template needs {${rawToken}} and the file has no ${rawToken}`,
          },
          missing: true,
        };
        return whole;
      }
      const safe = sanitiseTemplateValue(value);
      if (safe === null) {
        failure = {
          error: {
            code: "empty-segment",
            message: `{${rawToken}} is empty after it is made safe for a path`,
          },
          missing: false,
        };
        return whole;
      }
      if (rawFormat !== undefined && typeof value === "number") {
        return String(Math.trunc(value)).padStart(Number(rawFormat), "0");
      }
      return safe;
    },
  );
  if (failure !== null) return { ok: false, failure };
  return { ok: true, text: rendered };
}

interface RenderedSegment {
  readonly text: string;
  readonly omitted: boolean;
}

/**
 * One path segment, with optional `[bracketed]` spans. A span whose token is
 * absent is omitted whole; any other template error still refuses the path.
 */
function renderSegment(
  segment: string,
  values: ScanTemplateValues,
): { readonly ok: true; readonly segment: RenderedSegment } | { readonly ok: false; readonly error: TemplateError } {
  if (segment.length === 0) {
    return { ok: false, error: { code: "empty-segment", message: "the template renders an empty path component" } };
  }
  let out = "";
  let hadOptional = false;
  let index = 0;
  while (index < segment.length) {
    const open = segment.indexOf("[", index);
    if (open === -1) {
      const literal = renderTokens(segment.slice(index), values);
      if (!literal.ok) return { ok: false, error: literal.failure.error };
      out += literal.text;
      break;
    }
    const close = segment.indexOf("]", open + 1);
    if (close === -1) {
      return {
        ok: false,
        error: { code: "bad-format", message: "the template has an unclosed [ optional span" },
      };
    }
    if (segment.indexOf("[", open + 1) !== -1 && segment.indexOf("[", open + 1) < close) {
      return {
        ok: false,
        error: { code: "bad-format", message: "the template nests [ optional spans" },
      };
    }
    const before = renderTokens(segment.slice(index, open), values);
    if (!before.ok) return { ok: false, error: before.failure.error };
    out += before.text;
    hadOptional = true;
    const optional = renderTokens(segment.slice(open + 1, close), values);
    if (optional.ok) out += optional.text;
    else if (!optional.failure.missing) return { ok: false, error: optional.failure.error };
    index = close + 1;
  }
  const text = out.trim();
  if (text.length === 0) {
    if (hadOptional) return { ok: true, segment: { text: "", omitted: true } };
    return { ok: false, error: { code: "empty-segment", message: "the template renders an empty path component" } };
  }
  return { ok: true, segment: { text, omitted: false } };
}

/**
 * Render one relative path. Unknown tokens and absent required values are
 * refused, never left as literal braces or empty components. A whole or inline
 * `[optional]` span disappears when a token it names is absent.
 */
export function renderTemplate(
  template: string,
  values: ScanTemplateValues,
): TemplateResult {
  if (typeof template !== "string" || template.trim().length === 0) {
    return {
      ok: false,
      error: { code: "missing-value", message: "the template is empty" },
    };
  }

  const segments: string[] = [];
  for (const raw of template.split("/")) {
    const rendered = renderSegment(raw.trim(), values);
    if (!rendered.ok) return { ok: false, error: rendered.error };
    if (rendered.segment.omitted) continue;
    const segment = rendered.segment.text;
    const check = isSafePathSegment(segment);
    if (!check.ok) {
      return {
        ok: false,
        error: {
          code: "invalid-segment",
          message: `"${segment}" cannot be a path component: ${check.detail}`,
        },
      };
    }
    segments.push(segment);
  }
  if (segments.length === 0) {
    return {
      ok: false,
      error: { code: "empty-segment", message: "the template renders an empty path component" },
    };
  }
  return { ok: true, relativePath: segments.join("/") };
}

/** The effective template for one item, including a run's one-time override. */
export function templateFor(
  settings: Settings,
  mediaType: MediaType,
  _values: ScanTemplateValues,
  override?: string,
): string {
  const chosen = override?.trim() ?? "";
  if (chosen.length > 0) return chosen;
  const naming = mediaNaming(mediaType, settings);
  const folder = naming.folder_template.trim().replace(/^\/+|\/+$/g, "");
  const file = naming.template.trim().replace(/^\/+/, "");
  if (folder.length === 0) return file;
  if (file.length === 0) return folder;
  return `${folder}/${file}`;
}
