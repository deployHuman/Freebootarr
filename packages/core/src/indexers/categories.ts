/**
 * One canonical category tree, projected onto Newznab ids.
 *
 * Tracker categories are a projection, never a second taxonomy. An id that
 * cannot be projected is preserved on the release as provenance and dropped
 * from the canonical list, so downstream policy only ever compares canonical
 * ids. Canonical ids are ours and small; Newznab ids are wire values.
 *
 * Mapping is deliberately asymmetric in one direction: a parent request
 * expands into every mapped child (and a child request offers its parent),
 * because an indexer often declares only the coarsest category it supports.
 * A release is mapped exactly — the tracker said "TV/HD", not "TV" — so the
 * result never claims more than the feed did.
 */

import type { MediaType } from "../domain.js";

export interface CategoryNode {
  readonly id: number;
  /** Stable slug; safe for logs and UI keys. */
  readonly name: string;
  /** Human label for pickers; every node has one so UI never shows a bare id. */
  readonly label: string;
  /** Null for a root. */
  readonly parent: number | null;
  /** The standard Newznab id this category projects onto. */
  readonly newznab: number;
}

export const CATEGORY_TREE: readonly CategoryNode[] = Object.freeze([
  { id: 100, name: "movie", label: "Movies", parent: null, newznab: 2000 },
  { id: 110, name: "movie-sd", label: "Movies · SD", parent: 100, newznab: 2030 },
  { id: 111, name: "movie-hd", label: "Movies · HD", parent: 100, newznab: 2040 },
  { id: 112, name: "movie-uhd", label: "Movies · UHD", parent: 100, newznab: 2045 },
  { id: 119, name: "movie-other", label: "Movies · Other", parent: 100, newznab: 2020 },

  { id: 200, name: "tv", label: "TV", parent: null, newznab: 5000 },
  { id: 210, name: "tv-sd", label: "TV · SD", parent: 200, newznab: 5030 },
  { id: 211, name: "tv-hd", label: "TV · HD", parent: 200, newznab: 5040 },
  { id: 212, name: "tv-uhd", label: "TV · UHD", parent: 200, newznab: 5045 },
  { id: 213, name: "tv-sport", label: "TV · Sport", parent: 200, newznab: 5060 },
  { id: 219, name: "tv-other", label: "TV · Other", parent: 200, newznab: 5050 },
  { id: 214, name: "tv-anime", label: "TV · Anime", parent: 200, newznab: 5070 },

  { id: 300, name: "audio", label: "Music", parent: null, newznab: 3000 },
  { id: 310, name: "audio-mp3", label: "Music · MP3", parent: 300, newznab: 3010 },
  { id: 311, name: "audio-lossless", label: "Music · Lossless", parent: 300, newznab: 3040 },
  { id: 312, name: "audio-audiobook", label: "Music · Audiobook", parent: 300, newznab: 3030 },
  { id: 313, name: "audio-video", label: "Music · Videos", parent: 300, newznab: 3020 },

  // The tree must cover every category the catalogue advertises. A live search
  // against a real Torznab proxy returned software with ids 4000/4020 and a
  // canonical list of zero, because a release whose ids are all unmapped is
  // invisible to filtering and looks broken in the UI.
  { id: 400, name: "book", label: "Books", parent: null, newznab: 7000 },
  { id: 401, name: "book-ebook", label: "Books · eBook", parent: 400, newznab: 7020 },
  { id: 402, name: "book-comic", label: "Books · Comic", parent: 400, newznab: 7030 },
  { id: 403, name: "book-magazine", label: "Books · Magazine", parent: 400, newznab: 7010 },
  { id: 404, name: "book-technical", label: "Books · Technical", parent: 400, newznab: 7040 },
  { id: 405, name: "book-foreign", label: "Books · Foreign", parent: 400, newznab: 7060 },
  { id: 409, name: "book-other", label: "Books · Other", parent: 400, newznab: 7050 },

  { id: 500, name: "game", label: "Games", parent: null, newznab: 1000 },
  { id: 510, name: "game-console", label: "Games · Console", parent: 500, newznab: 1080 },
  { id: 511, name: "game-handheld", label: "Games · Handheld", parent: 500, newznab: 1010 },
  { id: 519, name: "game-other", label: "Games · Other", parent: 500, newznab: 1090 },

  { id: 600, name: "software", label: "Software", parent: null, newznab: 4000 },
  { id: 610, name: "software-0day", label: "Software · 0-day", parent: 600, newznab: 4010 },
  { id: 611, name: "software-iso", label: "Software · ISO", parent: 600, newznab: 4020 },
  { id: 612, name: "software-mac", label: "Software · Mac", parent: 600, newznab: 4030 },
  { id: 613, name: "software-mobile", label: "Software · Mobile", parent: 600, newznab: 4040 },
  { id: 614, name: "software-game", label: "Software · Games", parent: 600, newznab: 4050 },

  // Newznab "Other" is a real declaration, not an absence: a tracker that says
  // 8000 has classified the release. Dropping it made every unmatched release
  // look unclassifiable when the feed had in fact answered.
  { id: 900, name: "other", label: "Other", parent: null, newznab: 8000 },
]);


/**
 * Wire families this tree declines to map, and what they are.
 *
 * Declining is a decision, not a gap: 6000 is XXX, and projecting it onto 900
 * ("other", a real declaration) made adult releases look like ordinary
 * unclassified ones to every policy that trusts the tree. Keeping the refusal
 * named is what lets `declaresFamily` tell "the tracker said XXX" apart from
 * "the tracker's ids are private and we cannot read them".
 */
export const UNMAPPED_WIRE_FAMILIES: ReadonlyMap<number, string> = new Map([[6000, "XXX"]]);

/** The Newznab family a 4-digit wire id belongs to; null for anything else. */
export function wireFamilyOf(newznab: number): number | null {
  if (!Number.isInteger(newznab) || newznab < 1000 || newznab > 9999) return null;
  return Math.floor(newznab / 1000) * 1000;
}

const BY_ID = new Map<number, CategoryNode>(CATEGORY_TREE.map((node) => [node.id, node]));
const BY_NEWZNAB = new Map<number, CategoryNode>(
  CATEGORY_TREE.map((node) => [node.newznab, node]),
);

/** Children in declaration order; empty for a leaf or an unknown id. */
export function childrenOf(id: number): readonly CategoryNode[] {
  return CATEGORY_TREE.filter((node) => node.parent === id);
}

/** Descendants in depth-first order, excluding the node itself. */
export function descendantsOf(id: number): readonly CategoryNode[] {
  const out: CategoryNode[] = [];
  const visit = (parent: number): void => {
    for (const child of childrenOf(parent)) {
      out.push(child);
      visit(child.id);
    }
  };
  visit(id);
  return out;
}

/** A requested id plus everything below it; unknown ids are ignored. */
export function expandCategories(ids: readonly number[]): number[] {
  const out = new Set<number>();
  for (const id of ids) {
    if (!BY_ID.has(id)) continue;
    out.add(id);
    for (const child of descendantsOf(id)) out.add(child.id);
  }
  return [...out].sort((left, right) => left - right);
}

export function newznabIdFor(category: number): number | null {
  return BY_ID.get(category)?.newznab ?? null;
}

/**
 * The root of the family a canonical id belongs to, or null for an unknown id.
 *
 * A release is mapped to the exact node the tracker declared (`movie-hd`, not
 * `movie`), so "is this a film" is a question about the family, never about the
 * specific node. The walk is bounded by the tree's own depth.
 *
 * The bound is "have I stood on this node before", not a depth literal. A
 * nesting cap is either so small it silently answers `null` for a valid deep id
 * or so large it is decoration — and it cannot catch the failure it looks like
 * it prevents. A visited set catches the only real one, a cycle, and says so
 * instead of returning a confident `null`.
 */
export function categoryRootOf(id: number): number | null {
  const seen = new Set<number>();
  let node = BY_ID.get(id);
  while (node !== undefined) {
    if (seen.has(node.id)) return null;
    seen.add(node.id);
    if (node.parent === null) return node.id;
    node = BY_ID.get(node.parent);
  }
  return null;
}

/** One category as a picker reads it: the tree's id, label and family, no wire ids. */
export interface CategoryOption {
  readonly id: number;
  readonly name: string;
  readonly label: string;
  readonly parent: number | null;
  /** The media family this category belongs to; null for books, games, software and other. */
  readonly mediaType: MediaType | null;
}

/** Root ids the three media types search first; derived, never a second tree. */
const ROOT_MEDIA_TYPES: ReadonlyMap<number, MediaType> = new Map([
  [100, "movie"],
  [200, "tv"],
  [300, "music"],
]);

/**
 * The read view of `CATEGORY_TREE` for clients: one row per canonical id with
 * its human label and family. The picker, validator and Newznab projection all
 * read the same tree, so an id cannot exist in one and be missing in another.
 */
export const CATEGORY_CATALOGUE: readonly CategoryOption[] = Object.freeze(
  CATEGORY_TREE.map((node) => {
    const root = categoryRootOf(node.id);
    return {
      id: node.id,
      name: node.name,
      label: node.label,
      parent: node.parent,
      mediaType: root === null ? null : ROOT_MEDIA_TYPES.get(root) ?? null,
    };
  }),
);

/**
 * Wire -> canonical. Exact id first, then the family it belongs to.
 *
 * Newznab 4-digit ids are `family + two more digits`, so an unlisted child
 * (8010) still declares its family (8000). Mapping it to the family root loses
 * the sub-kind but keeps the release classifiable; the raw token stays on the
 * release as provenance, so nothing is invented. A family we do not map at all
 * (XXX) stays unmapped rather than being forced into a neighbour.
 */
export function canonicalIdFor(newznab: number): number | null {
  const exact = BY_NEWZNAB.get(newznab);
  if (exact) return exact.id;
  if (!Number.isInteger(newznab) || newznab < 1000 || newznab > 9999) return null;
  return BY_NEWZNAB.get(Math.floor(newznab / 1000) * 1000)?.id ?? null;
}

interface DeclaredFilter {
  readonly allowed: ReadonlySet<number> | null;
}

function declaredFilter(declared?: readonly number[]): DeclaredFilter {
  return {
    allowed: declared && declared.length > 0 ? new Set(declared) : null,
  };
}

/**
 * Canonical request -> wire ids. Parents expand to children, children offer
 * their parent, and the result is intersected with what the indexer declared.
 * An empty result with a non-empty request means "no declared category can
 * satisfy this", which the caller must treat as no results rather than an
 * unfiltered search.
 */
export function toNewznabCategories(
  canonical: readonly number[],
  declared?: readonly number[],
): number[] {
  const { allowed } = declaredFilter(declared);
  const out = new Set<number>();

  for (const id of canonical) {
    const node = BY_ID.get(id);
    if (!node) continue;

    const candidates = new Set<number>([node.newznab]);
    for (const descendant of descendantsOf(id)) candidates.add(descendant.newznab);
    for (let parent = node.parent; parent !== null; ) {
      const parentNode = BY_ID.get(parent);
      if (!parentNode) break;
      candidates.add(parentNode.newznab);
      parent = parentNode.parent;
    }

    for (const newznab of candidates) {
      if (allowed === null || allowed.has(newznab)) out.add(newznab);
    }
  }

  return [...out].sort((left, right) => left - right);
}

/** Wire ids -> canonical ids; unknown tracker ids are dropped. */
export function fromNewznabCategories(newznab: readonly number[]): number[] {
  const out = new Set<number>();
  for (const id of newznab) {
    const canonical = canonicalIdFor(id);
    if (canonical !== null) out.add(canonical);
  }
  return [...out].sort((left, right) => left - right);
}

export interface ReleaseCategories {
  readonly categories: readonly number[];
  readonly indexerCategories: readonly string[];
}

/**
 * Splits raw feed tokens into canonical ids and provenance. Numeric tokens are
 * ids; anything else is a label the tracker used (for example "TV > HD") and
 * is kept verbatim, because a label is evidence even when it cannot be mapped.
 */
export function mapReleaseCategories(tokens: readonly string[]): ReleaseCategories {
  const categories = new Set<number>();
  const indexerCategories: string[] = [];

  for (const raw of tokens) {
    const token = raw.trim();
    if (token.length === 0) continue;
    if (!indexerCategories.includes(token)) indexerCategories.push(token);
    if (/^\d+$/.test(token)) {
      const canonical = canonicalIdFor(Number(token));
      if (canonical !== null) categories.add(canonical);
    }
  }

  return {
    categories: [...categories].sort((left, right) => left - right),
    indexerCategories,
  };
}
