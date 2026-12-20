/**
 * Search across every configured indexer.
 *
 * One route, because fan-out is a query: it writes nothing, so there is no
 * dry-run mode to offer. The server merges the copies and returns one receipt
 * per indexer, so an empty candidate list can be told apart from every indexer
 * refusing; the CLI prints both rather than hiding the receipts.
 *
 * Links are not part of the response and are not asked for: a Torznab URL
 * carries the indexer's key and a magnet can carry a passkey, and this output
 * is read from a terminal whose scrollback is logged. The search text travels as
 * `?q=` through the shared client, so it is encoded once and never printed as a
 * query string.
 *
 * `handleSearch` is mounted, so the command is live. It still answers an empty
 * list until an indexer instance exists, and the response says which indexers
 * were asked rather than pretending the library is empty.
 */

import type { CommandDefinition } from "../command.js";
import type { SearchResponse } from "../api-types.js";

const PATH = "/api/search";

export const searchCommand: CommandDefinition = {
  name: "search",
  summary: "Search every configured indexer and list the merged candidates.",
  mutates: false,
  endpoint: `GET ${PATH}`,
  args: [
    {
      name: "--mode",
      required: false,
      type: "string",
      description: "text (default), tv, movie or music",
    },
    {
      name: "--query",
      required: false,
      type: "string",
      target: "q",
      description: "search text; sent as ?q=, never printed as a query string",
    },
    {
      name: "--category",
      required: false,
      type: "string",
      target: "categories",
      description: "comma-separated canonical category ids",
    },
    { name: "--season", required: false, type: "number" },
    { name: "--episode", required: false, type: "number" },
    { name: "--absolute", required: false, type: "number" },
    { name: "--year", required: false, type: "number" },
    { name: "--imdb", required: false, type: "string", target: "imdbId" },
    { name: "--tmdb", required: false, type: "string", target: "tmdbId" },
    { name: "--artist", required: false, type: "string" },
    { name: "--album", required: false, type: "string" },
    { name: "--limit", required: false, type: "number" },
    { name: "--offset", required: false, type: "number" },
  ],
  example: 'freebootarr search --mode movie --query "Arrival" --year 2016 --json',
  async run({ client }, args) {
    const payload = await client.get<SearchResponse>(PATH, {
      mode: args.string("--mode"),
      q: args.string("--query"),
      categories: args.string("--category"),
      season: args.number("--season"),
      episode: args.number("--episode"),
      absolute: args.number("--absolute"),
      year: args.number("--year"),
      imdbId: args.string("--imdb"),
      tmdbId: args.string("--tmdb"),
      artist: args.string("--artist"),
      album: args.string("--album"),
      limit: args.number("--limit"),
      offset: args.number("--offset"),
    });
    return {
      data: payload,
      table: {
        columns: ["id", "title", "indexers", "protocol", "seeders", "sizeBytes"],
        rows: payload.candidates.map((candidate) => [
          candidate.id,
          candidate.release.title,
          candidate.indexerCount,
          candidate.release.protocol,
          candidate.release.seeders,
          candidate.release.sizeBytes,
        ]),
      },
      quiet: payload.candidates.map((candidate) => candidate.id),
    };
  },
};
