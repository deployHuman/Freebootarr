/**
 * The rule that reads the name table.
 *
 * A name is a suggestion, never a decision: it can point the folders step at the
 * right row, and the person still chooses. What that means is a ladder, tried in
 * order for each name, so the weaker tier only speaks when the stronger ones are
 * silent:
 *
 * 1. **exact** — the whole name is one word from `MEDIA_TOKENS`.
 * 2. **all-words** — every word is a word from the table and they agree on one
 *    purpose. `TV Shows` is this tier.
 * 3. **one-purpose** — at least one word is from the table and no word belongs
 *    to a different purpose. `Filmer backup` still names movies, and that is the
 *    deliberate relaxation: an unknown word is not evidence against a guess the
 *    known words agree on. A *conflicting* purpose still blocks, which is what
 *    keeps `music videos` silent.
 * 4. **substring** — only for tokens in a script written without spaces (Han,
 *    Hiragana, Katakana, Hangul, Thai): a token of two or more characters found
 *    anywhere in the name. `映画コレクション` is a movie folder. Latin, Cyrillic,
 *    Greek, Arabic and Hebrew never use this tier, so `film` cannot match inside
 *    `filming`.
 *
 * A name that names two purposes is ambiguous rather than a coin flip, and the
 * first name that decides wins, so a share's own name is asked before a path
 * segment's.
 */
import { type StoragePurpose } from "./types.js";
import { LETTER_FOLD, MEDIA_TOKENS } from "./vocabulary.js";

/** The folders step asks in this order; the table uses the same keys. */
const PURPOSES: readonly StoragePurpose[] = ["music", "movie", "tv", "download"];

/** A token as the table spells it, with the purpose and language it came from. */
interface NamedToken {
  readonly purpose: StoragePurpose;
  readonly token: string;
  readonly language: string;
}

/** Scripts that write a phrase without spaces, the only ones where a substring is a word. */
const UNSPACED_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;

/**
 * NFC, then NFKD, no combining marks, folded letters, lower case, one space
 * between runs of anything else. The fold runs before the lower-casing because
 * `ı` and `I` must not land on different letters.
 */
function normalise(name: string): string {
  const decomposed = name.normalize("NFC").normalize("NFKD").replace(/\p{M}+/gu, "");
  let folded = "";
  for (const character of decomposed) {
    // The table is keyed in lower case, and the fold runs before the lower-casing
    // turns `Ø` into `ø`, so the lower-case key is what an upper-case letter means.
    folded += LETTER_FOLD[character] ?? LETTER_FOLD[character.toLowerCase()] ?? character;
  }
  return folded
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Every token, keyed by its folded form.
 *
 * A spelling two languages share (`filmer` is Norwegian and Swedish) keeps the
 * last block in key order. Either language names the same purpose, and taking
 * the last makes the answer depend on this table rather than on iteration order.
 */
const TOKENS: ReadonlyMap<string, NamedToken> = buildTokens();

function buildTokens(): ReadonlyMap<string, NamedToken> {
  const tokens = new Map<string, NamedToken>();
  for (const [language, block] of Object.entries(MEDIA_TOKENS)) {
    for (const purpose of PURPOSES) {
      for (const token of block[purpose]) {
        tokens.set(normalise(token), { purpose, token, language });
      }
    }
  }
  return tokens;
}

/** Unspaced-script tokens long enough to be a word, longest first, for the substring tier. */
const UNSPACED_TOKENS: readonly (readonly [match: string, named: NamedToken])[] = buildUnspaced();

function buildUnspaced(): readonly (readonly [match: string, named: NamedToken])[] {
  const unspaced: (readonly [string, NamedToken])[] = [];
  for (const [match, named] of TOKENS) {
    if (Array.from(match).length < 2 || !UNSPACED_SCRIPT.test(match)) continue;
    unspaced.push([match, named]);
  }
  // Longest first, so a name that matches both `다운` and `다운로드` reports the
  // word a reader would pick.
  return unspaced.sort(([left], [right]) =>
    Array.from(right).length - Array.from(left).length || (left < right ? -1 : left > right ? 1 : 0),
  );
}

/** The one purpose the named tokens agree on, or `null` when they disagree. */
function agreement(named: readonly NamedToken[]): NamedToken | null {
  const [first] = named;
  if (first === undefined) return null;
  for (const token of named) {
    if (token.purpose !== first.purpose) return null;
  }
  return first;
}

/** The strongest reading of one name, with the tier that produced it. */
function matchOfName(name: string): PurposeMatch | null {
  const normalised = normalise(name);
  if (normalised.length === 0) return null;

  const direct = TOKENS.get(normalised);
  if (direct !== undefined) {
    return { purpose: direct.purpose, tier: "exact", token: direct.token, language: direct.language };
  }

  const words = normalised.split(" ");
  const named: NamedToken[] = [];
  for (const word of words) {
    const token = TOKENS.get(word);
    if (token !== undefined) named.push(token);
  }

  const agreed = agreement(named);
  if (agreed === null) return substringMatchOf(normalised);
  const tier = named.length === words.length ? "all-words" : "one-purpose";
  return { purpose: agreed.purpose, tier, token: agreed.token, language: agreed.language };
}

/** A token found inside the name, for scripts that do not separate words. */
function substringMatchOf(normalised: string): PurposeMatch | null {
  let found: PurposeMatch | null = null;
  for (const [match, named] of UNSPACED_TOKENS) {
    if (!normalised.includes(match)) continue;
    // Two purposes in one name is the ambiguity the whole module refuses.
    if (found !== null && found.purpose !== named.purpose) return null;
    found ??= { purpose: named.purpose, tier: "substring", token: named.token, language: named.language };
  }
  return found;
}

/** What one name suggested, and which tier and which word did the suggesting. */
export interface PurposeMatch {
  readonly purpose: StoragePurpose;
  readonly tier: "exact" | "all-words" | "one-purpose" | "substring";
  /** The table's own spelling of the token that matched, not the folded form. */
  readonly token: string;
  /** The ISO 639-1 key of the block the token came from. */
  readonly language: string;
}

/**
 * The purpose and the evidence one name suggests, or `null` when the name
 * cannot carry the guess.
 *
 * The first name that decides wins, so a share name is asked before the path
 * segment. `language` is reported for a diagnostic, never for the decision.
 */
export function purposeMatchOf(...names: readonly (string | null | undefined)[]): PurposeMatch | null {
  for (const name of names) {
    if (typeof name !== "string") continue;
    const match = matchOfName(name);
    if (match !== null) return match;
  }
  return null;
}

/** The purpose one name suggests; the thin form of `purposeMatchOf` for callers that rank. */
export function purposeOfName(...names: readonly (string | null | undefined)[]): StoragePurpose | null {
  return purposeMatchOf(...names)?.purpose ?? null;
}

/**
 * Every token per purpose, across languages.
 *
 * Derived from `MEDIA_TOKENS` and **not to be edited**: change the language block
 * and this follows. It exists for a caller that wants a purpose's whole word list
 * without caring which language a word came from.
 */
export const STORAGE_NAME_TOKENS: Readonly<Record<StoragePurpose, readonly string[]>> = flattenTokens();

function flattenTokens(): Record<StoragePurpose, readonly string[]> {
  const flat: Record<StoragePurpose, Set<string>> = {
    music: new Set(),
    movie: new Set(),
    tv: new Set(),
    download: new Set(),
  };
  for (const block of Object.values(MEDIA_TOKENS)) {
    for (const purpose of PURPOSES) {
      for (const token of block[purpose]) flat[purpose].add(token);
    }
  }
  return {
    music: [...flat.music].sort(),
    movie: [...flat.movie].sort(),
    tv: [...flat.tv].sort(),
    download: [...flat.download].sort(),
  };
}
