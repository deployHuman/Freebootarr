/**
 * What people call a folder, in the languages a homelab actually uses.
 *
 * This module is **data**: the language blocks live in `languages-*.ts` beside
 * it and are joined here into one table. The rule that reads it lives in
 * `hints.ts`, and the specs import these constants, so a word cannot be added
 * in one place and forgotten in the other. One block per language, one token
 * per line, because that is how it is reviewed: someone who speaks the
 * language reads the block, not the code.
 *
 * Four properties are deliberate.
 *
 * - **Real spellings, not translations.** `Filmerna`, `nedladdning`, `herunterladen`
 *   are words a person types when they name a share; a machine translation would
 *   produce a word nobody uses. Plurals and the compound spellings that show up
 *   in folder names are included, because that is what a share is called.
 * - **One purpose per word within a language.** A language that used one word
 *   for two libraries would make every folder of that name a coin flip, so the
 *   invariant test refuses the duplicate instead of ranking it.
 * - **Tokens are compared folded, never as written.** `hints.ts` applies NFC,
 *   then NFKD, drops combining marks, folds the letters NFKD cannot break up
 *   (`LETTER_FOLD`), then case-folds. So `Música` matches `Musica` and `Müzik`
 *   matches `Muzik`, from a single spelling in this table.
 * - **`download` is a purpose too.** The download root is a path a person
 *   configures, so its folder names are suggested like a library's.
 *
 * Cross-language repetition is expected: `film` is a word in a dozen languages
 * and each block lists it, because a block is read on its own.
 */
import { LANGUAGES_A_F } from "./languages-a-f.js";
import { LANGUAGES_G_P } from "./languages-g-p.js";
import { LANGUAGES_R_Z } from "./languages-r-z.js";
import type { LanguageTable } from "./types.js";

/** One token per line, grouped by language, because that is how it is reviewed. */
export const MEDIA_TOKENS: LanguageTable = {
  ...LANGUAGES_A_F,
  ...LANGUAGES_G_P,
  ...LANGUAGES_R_Z,
};
