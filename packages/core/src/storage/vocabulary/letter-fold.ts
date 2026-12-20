/**
 * The letter-fold table the name matcher applies before case folding.
 *
 * Letters NFKD does not decompose; without this `Música` and `Musik` drift
 * apart. Applied per character before case folding, so `Ø` and `ø` both land on
 * the same `o`.
 */
export const LETTER_FOLD: Readonly<Record<string, string>> = {
  ß: "ss",
  ø: "o",
  æ: "ae",
  œ: "oe",
  ł: "l",
  đ: "d",
  ð: "d",
  þ: "th",
  ı: "i",
};
