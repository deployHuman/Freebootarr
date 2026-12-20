/**
 * The genre vocabulary the Taste page offers as clickable chips.
 *
 * This is data, not policy. The stored taste is the `preferred_genres` map; the
 * catalogue is a curated shortlist a person clicks, so it is deliberately much
 * smaller than what providers report. Membership is therefore not a validation
 * rule — a genre outside the catalogue stays legal — and the page has to render
 * an active key the catalogue does not know, or a stored taste would go
 * invisible the day the list is curated differently. What *is* enforced is the
 * shape: every name is lowercase, trimmed and single-spaced, because the map
 * key is the join between a click, an exclusion and a provider tag.
 *
 * Everything here must survive `normaliseGenre` unchanged. The test asserts it,
 * because a chip that stores a key the settings validator then refuses is a
 * page that cannot save.
 */

/** One section of chips. The `id` is a stable slug; the label is display text. */
export interface GenreGroup {
  readonly id: string;
  readonly label: string;
  readonly genres: readonly string[];
}

export const GENRE_CATALOGUE: readonly GenreGroup[] = [
  {
    id: "metal",
    label: "Metal",
    genres: [
      "heavy metal",
      "death metal",
      "black metal",
      "thrash metal",
      "doom metal",
      "power metal",
      "progressive metal",
      "symphonic metal",
      "metalcore",
    ],
  },
  {
    id: "rock",
    label: "Rock",
    genres: [
      "classic rock",
      "hard rock",
      "progressive rock",
      "psychedelic rock",
      "alternative rock",
      "indie rock",
      "punk rock",
      "post-punk",
      "shoegaze",
    ],
  },
  {
    id: "electronic",
    label: "Electronic",
    genres: [
      "ambient",
      "techno",
      "house",
      "trance",
      "drum and bass",
      "dubstep",
      "synthpop",
      "idm",
    ],
  },
  {
    id: "pop",
    label: "Pop",
    genres: [
      "pop",
      "art pop",
      "dream pop",
      "electropop",
      "chamber pop",
      "dance-pop",
      "indie pop",
    ],
  },
  {
    id: "hip-hop",
    label: "Hip hop",
    genres: [
      "hip hop",
      "trap",
      "boom bap",
      "conscious hip hop",
      "gangsta rap",
      "grime",
      "lo-fi hip hop",
    ],
  },
  {
    id: "jazz",
    label: "Jazz",
    genres: ["jazz", "bebop", "cool jazz", "free jazz", "jazz fusion", "smooth jazz", "swing"],
  },
  {
    id: "classical",
    label: "Classical",
    genres: [
      "classical",
      "baroque",
      "romantic",
      "modern classical",
      "opera",
      "choral",
      "chamber music",
    ],
  },
  {
    id: "folk",
    label: "Folk",
    genres: [
      "folk",
      "folk rock",
      "indie folk",
      "americana",
      "bluegrass",
      "country",
      "singer-songwriter",
    ],
  },
  {
    id: "soul-funk",
    label: "Soul and funk",
    genres: ["soul", "funk", "rhythm and blues", "disco", "gospel", "motown", "blues"],
  },
];

/** Flat, de-duplicated list for a CLI listing or a search field. */
export const CATALOGUE_GENRES: readonly string[] = Object.freeze([
  ...new Set(GENRE_CATALOGUE.flatMap((group) => group.genres)),
]);
