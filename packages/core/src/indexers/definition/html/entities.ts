/**
 * Entity decoding for text runs and attribute values. One decoder serves both
 * so a title read as text and the same title read from an attribute cannot
 * disagree about what the site wrote.
 */

/**
 * Decode the entity set a results table actually carries. Unknown entities stay
 * literal on purpose: silently dropping an ampersand from a title is a fact the
 * interpreter would then hand to the release mapper as if the site had written it.
 */
export function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(
    /&(?:#(?:[xX]([0-9a-fA-F]{1,6})|([0-9]{1,7}))|(amp|lt|gt|quot|apos|nbsp));/g,
    (match: string, hex: string | undefined, decimal: string | undefined, named: string | undefined) => {
      if (named !== undefined) {
        switch (named) {
          case "amp":
            return "&";
          case "lt":
            return "<";
          case "gt":
            return ">";
          case "quot":
            return '"';
          case "apos":
            return "'";
          default:
            // `&nbsp;` is the only remaining alternative in the pattern.
            return "\u00A0";
        }
      }
      const digits = hex ?? decimal;
      if (digits === undefined) return match;
      const code = Number.parseInt(digits, hex === undefined ? 10 : 16);
      if (
        !Number.isFinite(code) ||
        code === 0 ||
        code > 0x10ffff ||
        (code >= 0xd800 && code <= 0xdfff)
      ) {
        // A numeric reference to anything but a Unicode scalar is a parse error;
        // the replacement character is the defined recovery and keeps lengths sane.
        return "\uFFFD";
      }
      return String.fromCodePoint(code);
    },
  );
}
