/**
 * Discover → New from the CLI.
 *
 * `browse` and `search` read the same annotated shelves and cards the page
 * shows; `want` and `dismiss` post the same two mutations. Without `--media`
 * the screen reads default to movies, while the two writes need the media
 * named so a bare id cannot be sent to the wrong TMDB namespace.
 */

import type { CommandDefinition, ParsedArgs } from "../command.js";
import type {
  DiscoverBrowseResponse,
  DiscoverCardView,
  DiscoverDismissResponse,
  DiscoverSearchResponse,
  DiscoverTitleDetails,
  DiscoverWantResponse,
} from "../api-types.js";
import { keyValues, requireOption } from "./helpers.js";

function cardRow(card: DiscoverCardView): readonly unknown[] {
  return [
    card.mediaType,
    card.year ?? "",
    card.title,
    card.state,
    card.genres.join(", "),
    card.catalogKey,
  ];
}

function cardColumns(): readonly string[] {
  return ["media", "year", "title", "state", "genres", "catalogKey"];
}

function mediaOption(args: ParsedArgs): string | undefined {
  return args.string("--media");
}

export const discoverBrowseCommand: CommandDefinition = {
  name: "discover browse",
  summary: "Read the Discover shelves for movies or TV, annotated with local state.",
  mutates: false,
  endpoint: "GET /api/discover",
  args: [
    { name: "--media", required: false, type: "string", description: "movie or tv" },
    { name: "--genre", required: false, type: "number", description: "TMDB genre id" },
  ],
  example: "freebootarr discover browse --media tv --json",
  async run({ client }, args) {
    const payload = await client.get<DiscoverBrowseResponse>("/api/discover", {
      media: mediaOption(args),
      genre: args.number("--genre"),
    });
    const cards = payload.shelves.flatMap((shelf) =>
      shelf.cards.map((card) => ({ shelf: shelf.id, card })),
    );
    return {
      data: payload,
      table: {
        columns: ["shelf", ...cardColumns()],
        rows: cards.map(({ shelf, card }) => [shelf, ...cardRow(card)]),
      },
      quiet: [...new Set(cards.map(({ card }) => card.catalogKey))],
    };
  },
};

export const discoverSearchCommand: CommandDefinition = {
  name: "discover search",
  summary: "Search TMDB for movies or TV and annotate the hits with local state.",
  mutates: false,
  endpoint: "GET /api/discover/search",
  args: [
    { name: "--media", required: false, type: "string", description: "movie or tv" },
    { name: "--query", required: true, type: "string", description: "title text" },
    { name: "--genre", required: false, type: "number", description: "TMDB genre id" },
  ],
  example: 'freebootarr discover search --media movie --query "The Matrix" --json',
  async run({ client }, args) {
    const payload = await client.get<DiscoverSearchResponse>("/api/discover/search", {
      media: mediaOption(args),
      q: requireOption(args, "--query"),
      genre: args.number("--genre"),
    });
    return {
      data: payload,
      table: {
        columns: cardColumns(),
        rows: payload.cards.map(cardRow),
      },
      quiet: payload.cards.map((card) => card.catalogKey),
    };
  },
};

export const discoverMusicCommand: CommandDefinition = {
  name: "discover music",
  summary: "Read the latest music recommendations without running discovery.",
  mutates: false,
  endpoint: "GET /api/discover/music",
  args: [],
  example: "freebootarr discover music --json",
  async run({ client }) {
    const payload = await client.get<{
      runId: string | null;
      generatedAt: string | null;
      cards: { subjectId: string; title: string; score: number | null; tasteMatch: boolean; explanation: string | null }[];
    }>("/api/discover/music");
    return {
      data: payload,
      table: {
        columns: ["title", "score", "evidence", "release id"],
        rows: payload.cards.map((card) => [card.title, card.score, card.explanation, card.subjectId]),
      },
      quiet: payload.cards.map((card) => card.subjectId),
    };
  },
};

export const discoverDetailsCommand: CommandDefinition = {
  name: "discover details",
  summary: "Read a movie or series synopsis, credits, genres and available ratings.",
  mutates: false,
  endpoint: "GET /api/discover/details",
  args: [{ name: "--catalog-key", required: true, type: "string", description: "Movie or series catalog key" }],
  example: "freebootarr discover details --catalog-key movie:movie:tmdb:603 --json",
  async run({ client }, args) {
    const data = await client.get<DiscoverTitleDetails>("/api/discover/details", {
      catalogKey: requireOption(args, "--catalog-key"),
    });
    return {
      data,
      table: keyValues([
        ["Title", data.title],
        ["Year", data.year],
        ["Runtime (minutes)", data.runtimeMinutes],
        ["Synopsis", data.overview],
        ["Genres", data.genres.join(", ")],
        ["Cast", data.cast.map(({ name, character }) => character === null ? name : `${name} (${character})`).join(", ")],
        ["IMDb", data.imdbId === null ? "" : `https://www.imdb.com/title/${data.imdbId}/`],
        ...data.ratings.map(({ source, value, scale }) => [source, source === "Rotten Tomatoes" ? `${value}%` : `${value}/${scale}`] as const),
        ...(data.ratingsWarning === null ? [] : [["Ratings warning", data.ratingsWarning] as const]),
      ]),
      quiet: [data.catalogKey],
    };
  },
};

export const discoverWantCommand: CommandDefinition = {
  name: "discover want",
  summary: "Mark a Discover movie or TV show wanted; TV defaults to the latest aired season.",
  mutates: true,
  endpoint: "POST /api/discover/want",
  args: [
    { name: "--media", required: true, type: "string", description: "movie or tv" },
    { name: "--tmdb-id", required: true, type: "string", description: "TMDB movie or series id" },
    {
      name: "--mode",
      required: false,
      type: "string",
      description: "tv only: latest (latest aired season plus future) or all (every aired season)",
    },
  ],
  example: "freebootarr discover want --media tv --tmdb-id 1399 --json",
  async run({ client }, args) {
    const mode = args.string("--mode");
    const payload = await client.request<DiscoverWantResponse>("POST", "/api/discover/want", {
      body: {
        media: requireOption(args, "--media"),
        tmdbId: requireOption(args, "--tmdb-id"),
        ...(mode === undefined ? {} : { mode }),
      },
    });
    return {
      data: payload,
      table: keyValues([
        ["catalogKey", payload.catalogKey],
        ["title", payload.title],
        ["tracking", payload.tracking],
        ["seasons", payload.seasons.join(", ")],
        ["created", payload.created],
        ["createdIds", payload.createdIds.join(", ")],
      ]),
      quiet: payload.createdIds.length === 0 ? [payload.catalogKey] : payload.createdIds,
    };
  },
};

export const discoverDismissCommand: CommandDefinition = {
  name: "discover dismiss",
  summary: "Hide a Discover movie or TV show by recording a never policy.",
  mutates: true,
  endpoint: "POST /api/discover/dismiss",
  args: [
    { name: "--media", required: true, type: "string", description: "movie or tv" },
    { name: "--tmdb-id", required: true, type: "string", description: "TMDB movie or series id" },
  ],
  example: "freebootarr discover dismiss --media movie --tmdb-id 603 --json",
  async run({ client }, args) {
    const payload = await client.request<DiscoverDismissResponse>("POST", "/api/discover/dismiss", {
      body: {
        media: requireOption(args, "--media"),
        tmdbId: requireOption(args, "--tmdb-id"),
      },
    });
    return {
      data: payload,
      table: keyValues([
        ["catalogKey", payload.catalogKey],
        ["title", payload.title],
        ["tracking", payload.policy.tracking],
      ]),
      quiet: [payload.catalogKey],
    };
  },
};
