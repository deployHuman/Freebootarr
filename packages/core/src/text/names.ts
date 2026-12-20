/**
 * The four views of a text name, and the one key that compares them.
 *
 * One bad name has taken whole scans down: a decomposed or invalid-UTF-8
 * filename stops an import run in the reference, and punctuation and
 * diacritics break search and matching there (`Lidarr/Lidarr#5411`, `#326`,
 * `#4625`, `#6220`, `#6232`, `#5733`). So every name gets one of four
 * treatments, chosen by what the caller is about to do with it:
 *
 * | View | Shape | Use |
 * | --- | --- | --- |
 * | `displaySafe` | NFC, no controls, single-spaced | anything shown, logged or written into a name |
 * | `fold` | NFKC, no marks, lower-case, alphanumeric words | a transient comparison form |
 * | `foldKey` | `fold(displaySafe(s))` | the only key two callers compare |
 * | `isSafePathSegment` | accepted, or a refusal with a reason | before a name becomes one path component |
 *
 * `asciiSlug` and `unicodeSlug` are the two id-shaped forms, for a generated
 * subject id and the *arr `titleSlug`. They collapse separator runs to dashes
 * because an id has to survive a URL or a filename; that is a different
 * contract from the comparison key, not a fifth view of it.
 *
 * Nothing here throws on a value a decoder produced, and that is deliberate: a
 * damaged name is one item to quarantine and record, never a reason to abort a
 * scan. The caller owns that policy; this module only guarantees the bad value
 * has a usable display form, a stable key and a refusal reason to record.
 *
 * `displaySafe` is not an HTML or SQL escaper, and it keeps formatting
 * characters such as the zero-width joiner so an emoji sequence survives. It
 * removes what would corrupt a line or a path: unpaired surrogates, control
 * characters and line/paragraph separators.
 *
 * `fold` runs NFKC first so compatibility spellings collapse (`①` → `1`,
 * full-width `Ａ` → `A`, `ﬁ` → `fi`), lower-cases, then decomposes with NFD
 * before stripping marks. The NFD step is not redundant: NFKC *composes*
 * accents, so stripping marks straight after it leaves a precomposed `é`
 * untouched and `Beyoncé` would never fold to `beyonce`. A final NFC recomposes
 * scripts whose letters decompose under NFD, so a Hangul key stays `한` instead
 * of arriving as Jamo. Both orders produce the same key for NFC and NFD input,
 * which is the property every caller relies on.
 *
 * None of the numbers in this module is an operator setting, so none of them
 * takes a `config/` entry: a filesystem limit is a fact, not a preference.
 */

/**
 * The largest path component accepted: 255 UTF-8 bytes.
 *
 * That is the component limit on ext4, XFS and APFS (255 bytes), and NTFS's
 * limit of 255 UTF-16 units is never tighter than the byte count on the same
 * string, so one bound is safe on every target. A longer segment is refused
 * before the filesystem refuses it, with a reason the caller can record.
 */
export const MAX_PATH_SEGMENT_BYTES = 255;

/**
 * Replace each unpaired UTF-16 surrogate with U+FFFD.
 *
 * `String.prototype.normalize` passes ill-formed sequences through unchanged,
 * so they have to be found by hand. A valid pair is kept as one code point.
 */
function replaceUnpairedSurrogates(value: string): string {
  let safe = "";
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = index + 1 < value.length ? value.charCodeAt(index + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        safe += value.slice(index, index + 2);
        index += 1;
      } else {
        safe += "\uFFFD";
      }
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      safe += "\uFFFD";
    } else {
      safe += value.charAt(index);
    }
  }
  return safe;
}

/**
 * The display form: NFC, no unpaired surrogates, no control characters, single
 * spaces, no surrounding space. Never throws.
 *
 * Every run of control characters and line/paragraph separators becomes one
 * U+FFFD, so a log line or a UI row shows that the name was damaged instead of
 * silently dropping it or letting a terminal escape through.
 */
export function displaySafe(value: string): string {
  if (typeof value !== "string") return "";
  return replaceUnpairedSurrogates(value)
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, "\uFFFD")
    .trim()
    .replace(/\s+/gu, " ");
}

/**
 * The comparison form: NFKC, folding marks, case, punctuation and spacing away.
 *
 * `AC/DC` and `AC DC` both fold to `ac dc` — punctuation becomes a space rather
 * than disappearing, so a separator cannot glue two different words together.
 * Prefer `foldKey`: this function trusts its input to be well-formed text.
 */
export function fold(value: string): string {
  if (typeof value !== "string") return "";
  return value
    .normalize("NFKC")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * The single key every caller compares with: `fold` over `displaySafe`.
 *
 * Stable for decomposed, compatibility and lossily decoded input: `Beyoncé`,
 * `BEYONCE` and `Beyonce` followed by a combining acute all become `beyonce`,
 * and a lone surrogate becomes U+FFFD and then a word break, never a throw.
 */
export function foldKey(value: string): string {
  return fold(displaySafe(value));
}

/**
 * Lower-case, every run of characters outside the kept class becomes one dash,
 * and the ends lose their dashes. The shape both slug forms share.
 */
function dashJoin(value: string, keep: RegExp): string {
  return value.toLowerCase().replace(keep, "-").replace(/^-+|-+$/g, "");
}

/**
 * The ASCII id form: `Amélie` and `Amelie` share `amelie`, `AC/DC` is `ac-dc`.
 *
 * This is not `foldKey` with dashes: an id has to survive a URL, a filename
 * and a `[a-z0-9-]` filter, so every script and every accent is dropped rather
 * than kept. `foldAccents: false` skips the NFKD folding step for a caller
 * whose ids were already derived without it; the MusicBrainz genre source is
 * the one such caller, and changing its stored ids is not this module's call.
 */
export function asciiSlug(
  value: string,
  options: { readonly foldAccents?: boolean } = {},
): string {
  const lowered = value.toLowerCase();
  const folded =
    options.foldAccents === false
      ? lowered
      : lowered.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  return dashJoin(folded, /[^a-z0-9]+/g);
}

/**
 * The slug that keeps every script: `Amélie` stays `amélie`, `AC/DC` is
 * `ac-dc`. The *arr title slug is cut from the title as written, so unlike
 * `foldKey` it must not fold accents; the caller appends the numeric id that
 * makes the field unique.
 */
export function unicodeSlug(value: string): string {
  return dashJoin(value, /[^\p{L}\p{N}]+/gu);
}

/** Why a candidate path component was refused. */
export type PathSegmentRefusal =
  | "not-text"
  | "empty"
  | "separator"
  | "control"
  | "forbidden"
  | "traversal"
  | "trailing"
  | "reserved"
  | "too-long";

export interface PathSegmentAllowed {
  readonly ok: true;
}

export interface PathSegmentRefused {
  readonly ok: false;
  readonly reason: PathSegmentRefusal;
  readonly detail: string;
}

export type PathSegmentCheck = PathSegmentAllowed | PathSegmentRefused;

/** Device names Windows reserves in every directory, with or without an extension. */
const WINDOWS_RESERVED = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  "CLOCK$",
  "CONIN$",
  "CONOUT$",
  "COM1",
  "COM2",
  "COM3",
  "COM4",
  "COM5",
  "COM6",
  "COM7",
  "COM8",
  "COM9",
  "LPT1",
  "LPT2",
  "LPT3",
  "LPT4",
  "LPT5",
  "LPT6",
  "LPT7",
  "LPT8",
  "LPT9",
  "COM¹",
  "COM²",
  "COM³",
  "LPT¹",
  "LPT²",
  "LPT³",
]);

/** Characters Windows forbids in a filename, including the alternate-data-stream colon. */
const WINDOWS_FORBIDDEN = /[:*?"<>|]/;

/**
 * Judge one path component before it is joined into a path.
 *
 * Refusals, in check order: not text at all, empty, a path separator (`/` or
 * `\`), a control character (a NUL truncates a path in C APIs), a character
 * Windows forbids, `.`/`..` (directory entries, not names), a trailing dot or
 * space (Windows strips it, so two distinct names collide), a Windows device
 * name (`CON`, `NUL`, `COM1`, … with or without an extension) and a segment
 * longer than `MAX_PATH_SEGMENT_BYTES`.
 *
 * The caller should pass `displaySafe` output — this validates the final
 * component, it does not rewrite it — and record a refusal as one quarantined
 * item rather than aborting the run.
 */
export function isSafePathSegment(value: unknown): PathSegmentCheck {
  if (typeof value !== "string") {
    return { ok: false, reason: "not-text", detail: "a path segment must be a string" };
  }
  if (value.length === 0) {
    return { ok: false, reason: "empty", detail: "a path segment cannot be empty" };
  }
  if (value.includes("/") || value.includes("\\")) {
    return { ok: false, reason: "separator", detail: "a path segment cannot contain / or \\" };
  }
  if (/\p{Cc}/u.test(value)) {
    return { ok: false, reason: "control", detail: "a path segment cannot contain a control character" };
  }
  if (WINDOWS_FORBIDDEN.test(value)) {
    return { ok: false, reason: "forbidden", detail: 'a path segment cannot contain : * ? " < > |' };
  }
  if (value === "." || value === "..") {
    return { ok: false, reason: "traversal", detail: `${value} is a directory entry, not a name` };
  }
  if (value.endsWith(".") || value.endsWith(" ")) {
    return { ok: false, reason: "trailing", detail: "a path segment cannot end with a dot or a space" };
  }
  const dot = value.indexOf(".");
  const stem = (dot === -1 ? value : value.slice(0, dot)).toUpperCase();
  if (WINDOWS_RESERVED.has(stem)) {
    return { ok: false, reason: "reserved", detail: `${stem} is a reserved device name on Windows` };
  }
  const bytes = Buffer.byteLength(value, "utf8");
  if (bytes > MAX_PATH_SEGMENT_BYTES) {
    return {
      ok: false,
      reason: "too-long",
      detail: `a path segment is at most ${MAX_PATH_SEGMENT_BYTES} UTF-8 bytes; this one is ${bytes}`,
    };
  }
  return { ok: true };
}
