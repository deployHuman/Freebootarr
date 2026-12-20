/** Public surface of the shared text normalisers. */

export {
  asciiSlug,
  displaySafe,
  fold,
  foldKey,
  isSafePathSegment,
  MAX_PATH_SEGMENT_BYTES,
  unicodeSlug,
  type PathSegmentAllowed,
  type PathSegmentCheck,
  type PathSegmentRefusal,
  type PathSegmentRefused,
} from "./names.js";
export { normalisePortablePath, optionalText, stripTrailingSlash, trimmedText } from "./values.js";
