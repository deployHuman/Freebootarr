/**
 * Taste: "what I want", as the page and the terminal both express it.
 *
 * Every command is a thin call over `packages/server/src/taste.ts`; the route
 * owns the whole-map replacement and the settings validation, so the CLI never
 * re-derives the merge or guesses a genre's canonical form. Artist names are
 * resolved at lookup time and never sent: the seed and blocked lists hold
 * MusicBrainz ids, because a name is display and an id is identity.
 */

import type { CommandDefinition } from "../command.js";
import type {
  FavouriteSyncResponse,
  TasteArtistDetailsResponse,
  TasteArtistEntry,
  TasteArtistLookupResponse,
  TasteArtistWriteResponse,
  TasteCandidateDecisionResponse,
  TasteChangedResponse,
  TasteGenreWriteResponse,
  TasteInboxResponse,
  TastePayload,
} from "../api-types.js";
import { UsageError } from "../errors.js";
import {
  csvList,
  decimalText,
  keyValues,
  requireOption,
  requirePositional,
} from "./helpers.js";

/** The doc's "click a chip" weight; the route takes a number per genre. */
const DEFAULT_GENRE_WEIGHT = 1;

function writeResult(payload: TasteChangedResponse) {
  return {
    data: payload,
    table: keyValues([
      ["changed", payload.changed.join(", ")],
      ["active genres", String(payload.genres.length)],
    ]),
    quiet: payload.changed,
  };
}

export const tasteShowCommand: CommandDefinition = {
  name: "taste show",
  summary: "Show the active taste: every genre the run would apply, with its weight and origin.",
  mutates: false,
  endpoint: "GET /api/taste",
  args: [],
  example: "freebootarr taste show --json",
  async run({ client }) {
    const payload = await client.get<TastePayload>("/api/taste");
    return {
      data: payload,
      table: {
        columns: ["genre", "weight", "origin"],
        rows: payload.genres.map((entry) => [entry.genre, entry.weight, entry.origin]),
      },
      quiet: payload.genres.map((entry) => entry.genre),
    };
  },
};

export const tasteCatalogueCommand: CommandDefinition = {
  name: "taste catalogue",
  summary: "List the offered genre chips by group, marking the ones the taste already holds.",
  mutates: false,
  endpoint: "GET /api/taste",
  args: [],
  example: "freebootarr taste catalogue --json",
  async run({ client }) {
    const payload = await client.get<TastePayload>("/api/taste");
    const selected = new Set(payload.genres.map((entry) => entry.genre));
    return {
      data: payload,
      table: {
        columns: ["group", "genres"],
        rows: payload.catalogue.map((group) => [
          group.label,
          group.genres.map((genre) => (selected.has(genre) ? `*${genre}` : genre)).join(", "),
        ]),
      },
      quiet: payload.catalogue.flatMap((group) => group.genres),
    };
  },
};

export const tasteAddGenreCommand: CommandDefinition = {
  name: "taste add-genre",
  summary: "Add one genre to the weighted taste, replacing the whole map in one write.",
  mutates: true,
  endpoint: "PATCH /api/taste/genres",
  args: [
    {
      name: "genre",
      required: true,
      type: "string",
      positional: true,
      description: "genre name; the server stores it canonicalised",
    },
    {
      name: "--weight",
      required: false,
      type: "string",
      description: `multiplier, a decimal such as 4.5 (default ${DEFAULT_GENRE_WEIGHT})`,
    },
  ],
  example: 'freebootarr taste add-genre "power metal" --weight 2 --json',
  async run({ client }, args) {
    const genre = requirePositional(args, 0, "genre");
    const weight = decimalText(args.string("--weight"), "--weight") ?? DEFAULT_GENRE_WEIGHT;
    const payload = await client.request<TasteGenreWriteResponse>(
      "PATCH",
      "/api/taste/genres",
      { body: { additions: { [genre]: weight } } },
    );
    return writeResult(payload);
  },
};

export const tasteRemoveGenreCommand: CommandDefinition = {
  name: "taste remove-genre",
  summary: "Remove one genre from the weighted taste, replacing the whole map in one write.",
  mutates: true,
  endpoint: "PATCH /api/taste/genres",
  args: [
    {
      name: "genre",
      required: true,
      type: "string",
      positional: true,
      description: "genre name; the server stores it canonicalised",
    },
  ],
  example: "freebootarr taste remove-genre country --json",
  async run({ client }, args) {
    const genre = requirePositional(args, 0, "genre");
    const payload = await client.request<TasteGenreWriteResponse>(
      "PATCH",
      "/api/taste/genres",
      { body: { removals: [genre] } },
    );
    return writeResult(payload);
  },
};

export const tasteSetCommand: CommandDefinition = {
  name: "taste set",
  summary: "Set extra genres, excluded genres, the genre sweep depth or the lookback window.",
  mutates: true,
  endpoint: "PATCH /api/taste",
  args: [
    {
      name: "--extra-genres",
      required: false,
      type: "string",
      target: "extraGenres",
      description: "comma-separated genres that are wanted but unweighted",
    },
    {
      name: "--exclude-genres",
      required: false,
      type: "string",
      target: "excludeGenres",
      description: "comma-separated genres the taste must ignore",
    },
    {
      name: "--genre-top-n",
      required: false,
      type: "number",
      target: "genreTopN",
      description: "titles taken per genre in a sweep",
    },
    {
      name: "--lookback-days",
      required: false,
      type: "number",
      target: "lookbackDays",
      description: "how far back a run looks",
    },
  ],
  example: "freebootarr taste set --extra-genres \"viking metal,neo-classical\" --genre-top-n 25 --json",
  async run({ client }, args) {
    const body: Record<string, unknown> = {};
    const extraGenres = csvList(args.string("--extra-genres"));
    if (extraGenres !== undefined) body.extraGenres = extraGenres;
    const excludeGenres = csvList(args.string("--exclude-genres"));
    if (excludeGenres !== undefined) body.excludeGenres = excludeGenres;
    const genreTopN = args.number("--genre-top-n");
    if (genreTopN !== undefined) body.genreTopN = genreTopN;
    const lookbackDays = args.number("--lookback-days");
    if (lookbackDays !== undefined) body.lookbackDays = lookbackDays;

    if (Object.keys(body).length === 0) {
      throw new UsageError(
        "taste set needs at least one of --extra-genres, --exclude-genres, --genre-top-n or --lookback-days",
      );
    }

    const payload = await client.request<TasteChangedResponse>("PATCH", "/api/taste", { body });
    return writeResult(payload);
  },
};

export const tasteLookupCommand: CommandDefinition = {
  name: "taste lookup",
  summary: "Search MusicBrainz for an artist; the id is what a seed or a block stores.",
  mutates: false,
  endpoint: "GET /api/taste/artists?q=",
  args: [
    {
      name: "query",
      required: true,
      type: "string",
      positional: true,
      description: "artist name, at least three characters",
    },
  ],
  example: 'freebootarr taste lookup "Björk" --json',
  async run({ client }, args) {
    const query = requirePositional(args, 0, "query");
    const payload = await client.get<TasteArtistLookupResponse>("/api/taste/artists", {
      q: query,
    });

    // An unconfigured provider is an honest state with a fallback, not a
    // failure: the operator pastes the id instead of picking a candidate.
    if (payload.unavailable !== undefined) {
      return {
        data: payload,
        text: `${payload.unavailable}\npaste a MusicBrainz id instead`,
        quiet: [],
      };
    }

    return {
      data: payload,
      table: {
        columns: ["mbid", "name", "type", "country", "disambiguation", "score"],
        rows: payload.artists.map((artist) => [
          artist.mbid,
          artist.name ?? "",
          artist.type ?? "",
          artist.country ?? artist.area ?? "",
          artist.disambiguation ?? "",
          artist.score ?? "",
        ]),
      },
      quiet: payload.artists.map((artist) => artist.mbid),
    };
  },
};

export const tasteArtistCommand: CommandDefinition = {
  name: "taste artist",
  summary: "Show an artist's MusicBrainz details by exact id, without changing taste.",
  mutates: false,
  endpoint: "GET /api/taste/artists?mbid=",
  args: [{ name: "mbid", required: true, type: "string", positional: true, description: "MusicBrainz artist id or URL" }],
  example: "freebootarr taste artist 87edfd78-f124-4050-b5c5-d7634c47d360 --json",
  async run({ client }, args) {
    const mbid = requirePositional(args, 0, "mbid");
    const payload = await client.get<TasteArtistDetailsResponse>("/api/taste/artists", { mbid });
    const { artist } = payload;
    return {
      data: payload,
      table: keyValues([
        ["name", artist.name ?? artist.mbid],
        ["type", artist.type ?? ""],
        ["area", artist.area ?? artist.country ?? ""],
        ["birth / formation place", artist.beginArea ?? ""],
        ["begin", artist.lifeSpan?.begin ?? ""],
        ["end", artist.lifeSpan?.end ?? ""],
        ["genres", artist.genres?.join(", ") ?? ""],
        ["tags", artist.tags?.join(", ") ?? ""],
        ["MusicBrainz", artist.profileUrl ?? ""],
      ]),
      quiet: [artist.mbid],
    };
  },
};

/** A saved entry reads as its name with the id in parentheses, never id alone. */
function entryLabel(entry: TasteArtistEntry): string {
  return entry.name === null ? entry.mbid : `${entry.name} (${entry.mbid})`;
}

function artistWriteResult(payload: TasteArtistWriteResponse, mbid: string) {
  const rows: (readonly [string, unknown])[] = [
    ["added", payload.added === true],
    ["updated", payload.updated === true],
    ["removed", payload.removed === true],
    ["seed artists", payload.seed_artists.map(entryLabel).join(", ")],
    ["blocked artists", payload.blocked_artists.map(entryLabel).join(", ")],
  ];
  return { data: payload, table: keyValues(rows), quiet: [mbid] };
}

function artistCommand(options: {
  name: string;
  summary: string;
  role: "seed" | "blocked";
  method: "POST" | "DELETE";
  example: string;
}): CommandDefinition {
  return {
    name: options.name,
    summary: options.summary,
    mutates: true,
    endpoint:
      options.method === "POST"
        ? "POST /api/taste/artists"
        : `DELETE /api/taste/artists/${options.role}/:mbid`,
    args: [
      {
        name: "mbid",
        required: true,
        type: "string",
        positional: true,
        description: "MusicBrainz artist id (8-4-4-4-12 hex)",
      },
    ],
    example: options.example,
    async run({ client }, args) {
      const mbid = requirePositional(args, 0, "mbid");
      const payload = await client.request<TasteArtistWriteResponse>(
        options.method,
        options.method === "POST"
          ? "/api/taste/artists"
          : `/api/taste/artists/${options.role}/${encodeURIComponent(mbid)}`,
        options.method === "POST" ? { body: { role: options.role, mbid } } : {},
      );
      return artistWriteResult(payload, mbid);
    },
  };
}

export const tasteSeedCommand = artistCommand({
  name: "taste seed",
  summary: "Save an artist to the seed list; current discovery sources do not use it yet.",
  role: "seed",
  method: "POST",
  example: "freebootarr taste seed 11111111-1111-1111-1111-111111111111 --json",
});

export const tasteUnseedCommand = artistCommand({
  name: "taste unseed",
  summary: "Remove an artist from the seed list.",
  role: "seed",
  method: "DELETE",
  example: "freebootarr taste unseed 11111111-1111-1111-1111-111111111111 --json",
});

export const tasteBlockCommand = artistCommand({
  name: "taste block",
  summary: "Block an artist so nothing of theirs is ever published.",
  role: "blocked",
  method: "POST",
  example: "freebootarr taste block 22222222-2222-2222-2222-222222222222 --json",
});

export const tasteUnblockCommand = artistCommand({
  name: "taste unblock",
  summary: "Remove an artist from the blocked list.",
  role: "blocked",
  method: "DELETE",
  example: "freebootarr taste unblock 22222222-2222-2222-2222-222222222222 --json",
});

function candidateLabel(entry: { name: string | null; subjectId: string }): string {
  return entry.name === null ? entry.subjectId : `${entry.name} (${entry.subjectId})`;
}

export const tasteInboxCommand: CommandDefinition = {
  name: "taste inbox",
  summary: "List favourite-derived candidates awaiting a decision, across music, movies and series.",
  mutates: false,
  endpoint: "GET /api/taste/inbox",
  args: [
    {
      name: "--status",
      required: false,
      type: "string",
      description: "pending, accepted, rejected, ignored or all (default pending)",
    },
    {
      name: "--media-type",
      required: false,
      type: "string",
      description: "filter to music, movie or tv",
    },
    {
      name: "--overlap",
      required: false,
      type: "boolean",
      description: "only candidates already accepted or overlapping the explicit taste",
    },
    { name: "--limit", required: false, type: "number" },
    { name: "--offset", required: false, type: "number" },
  ],
  example: "freebootarr taste inbox --status all --json",
  async run({ client }, args) {
    const status = args.string("--status");
    const mediaType = args.string("--media-type");
    const overlap = args.boolean("--overlap");
    const limit = args.number("--limit");
    const offset = args.number("--offset");
    const payload = await client.get<TasteInboxResponse>("/api/taste/inbox", {
      ...(status === undefined ? {} : { status }),
      ...(mediaType === undefined ? {} : { mediaType }),
      ...(overlap ? { overlap: "true" } : {}),
      ...(limit === undefined ? {} : { limit }),
      ...(offset === undefined ? {} : { offset }),
    });
    return {
      data: payload,
      table: {
        columns: ["id", "media", "kind", "name", "provider", "subjectId", "status", "relation", "evidence"],
        rows: payload.candidates.map((candidate) => [
          candidate.id,
          candidate.mediaType,
          candidate.subjectKind,
          candidate.name ?? "",
          candidate.provider,
          candidate.subjectId,
          candidate.status,
          candidate.relation,
          candidate.evidence.length,
        ]),
      },
      quiet: payload.candidates.map((candidate) => String(candidate.id)),
    };
  },
};

function candidateDecisionCommand(action: "accept" | "reject"): CommandDefinition {
  return {
    name: `taste ${action}`,
    summary:
      action === "accept"
        ? "Seed the artist behind a favourite candidate."
        : "Reject a favourite candidate without touching the taste.",
    mutates: true,
    endpoint: `POST /api/taste/inbox/:id/${action}`,
    args: [
      {
        name: "id",
        required: true,
        type: "number",
        positional: true,
        description: "candidate id from `taste inbox`",
      },
    ],
    example: `freebootarr taste ${action} 1 --json`,
    async run({ client }, args) {
      const id = requirePositional(args, 0, "id");
      const payload = await client.request<TasteCandidateDecisionResponse>(
        "POST",
        `/api/taste/inbox/${encodeURIComponent(id)}/${action}`,
        { body: {} },
      );
      return {
        data: payload,
        table: keyValues([
          ["candidate", payload.candidate.id],
          ["subject", candidateLabel(payload.candidate)],
          ["media", `${payload.candidate.mediaType} · ${payload.candidate.subjectKind}`],
          ["provider", `${payload.candidate.provider}:${payload.candidate.subjectId}`],
          ["status", payload.candidate.status],
          ["relation", payload.candidate.relation],
          ["changed", payload.changed],
        ]),
        quiet: [payload.candidate.subjectId],
      };
    },
  };
}

export const tasteAcceptCommand = candidateDecisionCommand("accept");
export const tasteRejectCommand = candidateDecisionCommand("reject");

export const tasteSyncJellyfinCommand: CommandDefinition = {
  name: "taste sync-jellyfin",
  summary: "Read one Jellyfin/Emby user's hearts into the taste inbox.",
  mutates: true,
  endpoint: "POST /api/integrations/:id/favourites/sync",
  args: [
    {
      name: "--instance",
      required: true,
      type: "string",
      description: "integration instance id from `integrations list`",
    },
    {
      name: "--user",
      required: true,
      type: "string",
      description: "media-server user id from `integrations users <id>`",
    },
  ],
  example: "freebootarr taste sync-jellyfin --instance jellyfin-1 --user USER_ID --json",
  async run({ client }, args) {
    const instanceId = requireOption(args, "--instance");
    const userId = requireOption(args, "--user");
    const payload = await client.request<FavouriteSyncResponse>(
      "POST",
      `/api/integrations/${encodeURIComponent(instanceId)}/favourites/sync`,
      { body: { userId } },
    );
    const sync = payload.sync;
    const rows: (readonly [string, unknown])[] = [
      ["instance", sync.instanceId],
      ["user", sync.userId],
      ["considered", sync.considered],
      ["resolved", sync.resolved],
      ["unresolved", sync.unresolved.length],
      ["candidates", sync.candidates],
      ["pending", sync.pending],
      ["accepted", sync.accepted],
      ["rejected", sync.rejected],
      ["ignored", sync.ignored],
      ["already seed", sync.alreadySeed],
      ["already blocked", sync.alreadyBlocked],
      ["evidence", sync.evidence],
    ];
    for (const entry of sync.unresolved.slice(0, 20)) {
      rows.push(["unresolved item", `${entry.itemName} (${entry.reason})`]);
    }
    if (sync.unresolved.length > 20) {
      rows.push(["unresolved item", `${sync.unresolved.length - 20} more not shown`]);
    }
    return {
      data: payload,
      table: keyValues(rows),
      quiet: [sync.instanceId],
    };
  },
};
