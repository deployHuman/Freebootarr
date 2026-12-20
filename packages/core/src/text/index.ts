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
export {
  decodeEntities,
  HTML_NAMED_ENTITIES,
  isUnicodeScalar,
  NAMED_ENTITIES,
  type DecodeEntitiesOptions,
  type EntityDigitBounds,
  type InvalidCodePointRecovery,
} from "./entities.js";
export { plural } from "./plural.js";
export { matchesTokens, normaliseSearch, searchTokens } from "./search.js";
export { normalisePortablePath, optionalText, stripTrailingSlash, trimmedText } from "./values.js";
