/**
 * Entity decoding for text runs and attribute values. One decoder serves both
 * so a title read as text and the same title read from an attribute cannot
 * disagree about what the site wrote.
 */

import { decodeEntities as decodeSharedEntities, HTML_NAMED_ENTITIES } from "../../../text/index.js";

/**
 * Decode the entity set a results table actually carries. Unknown entities stay
 * literal on purpose: silently dropping an ampersand from a title is a fact the
 * interpreter would then hand to the release mapper as if the site had written it.
 */
export function decodeEntities(text: string): string {
  // A result table writes HTML's names (`&nbsp;` included) and treats a numeric
  // reference to anything but a Unicode scalar as a parse error; the replacement
  // character is the defined recovery and keeps lengths sane. The 6/7 digit
  // bounds are the original reader's ceiling on one reference.
  return decodeSharedEntities(text, {
    named: HTML_NAMED_ENTITIES,
    invalidCodePoint: "replacement",
    maxDigits: { hex: 6, decimal: 7 },
  });
}
