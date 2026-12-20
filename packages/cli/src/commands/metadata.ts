/**
 * Metadata providers: who is configured, and what one of them knows.
 *
 * One route per action rather than one route with an action field, and the
 * provider id is a path segment because a second provider is a second id, never
 * a second route. `entity` and `aliases` need the provider's own entity id; the
 * CLI asks for it with `--id` because the route reads `id` from the query for
 * both.
 *
 * `include` is repeatable on the route, so it is a comma-separated option here
 * and the client sends one parameter per value.
 *
 * `app.ts` does not mount `handleMetadata` yet, so every command refuses before
 * sending; `commands --json` reports them as unavailable and says why.
 */

import type { CommandDefinition } from "../command.js";
import type {
  MetadataAliasesResponse,
  MetadataEntityView,
  MetadataProvidersResponse,
  MetadataSearchResponse,
} from "../api-types.js";
import { csvList, keyValues, requireOption, requirePositional } from "./helpers.js";


export const metadataProvidersCommand: CommandDefinition = {
  name: "metadata providers",
  summary: "List the metadata provider ids the server has configured.",
  mutates: false,
  endpoint: "GET /api/metadata",
  args: [],
  example: "freebootarr metadata providers --json",
  async run({ client }) {
    const payload = await client.get<MetadataProvidersResponse>("/api/metadata");
    return {
      data: payload,
      table: { columns: ["provider"], rows: payload.providers.map((id) => [id]) },
      quiet: payload.providers,
    };
  },
};

export const metadataSearchCommand: CommandDefinition = {
  name: "metadata search",
  summary: "Search one provider for entities of one kind.",
  mutates: false,
  endpoint: "GET /api/metadata/:provider/search",
  args: [
    { name: "provider", required: true, type: "string", positional: true },
    {
      name: "--kind",
      required: true,
      type: "string",
      description: "artist, release-group, release or recording",
    },
    {
      name: "--title",
      required: false,
      type: "string",
      description: "the entity's own title; preferred over --term",
    },
    { name: "--artist", required: false, type: "string", description: "artist name" },
    {
      name: "--term",
      required: false,
      type: "string",
      description: "one field for both; use --title or --artist when you mean one",
    },
    { name: "--limit", required: false, type: "number" },
  ],
  example:
    'freebootarr metadata search musicbrainz --kind release-group --title "Homogenic" --artist "Björk" --json',
  async run({ client }, args) {
    const provider = requirePositional(args, 0, "provider");
    const payload = await client.get<MetadataSearchResponse>(
      `/api/metadata/${encodeURIComponent(provider)}/search`,
      {
        kind: requireOption(args, "--kind"),
        title: args.string("--title"),
        artist: args.string("--artist"),
        term: args.string("--term"),
        limit: args.number("--limit"),
      },
    );
    return {
      data: payload,
      table: {
        columns: ["providerId", "name", "artist", "date", "confidence", "score"],
        rows: payload.candidates.map((candidate) => [
          candidate.providerId,
          candidate.name,
          candidate.artist ?? "",
          candidate.date?.value ?? "",
          candidate.confidence,
          candidate.score,
        ]),
      },
      quiet: payload.candidates.map((candidate) => candidate.providerId),
    };
  },
};

export const metadataEntityCommand: CommandDefinition = {
  name: "metadata entity",
  summary: "Look up one provider entity by its provider id.",
  mutates: false,
  endpoint: "GET /api/metadata/:provider/entity",
  args: [
    { name: "provider", required: true, type: "string", positional: true },
    { name: "--kind", required: true, type: "string" },
    { name: "--id", required: true, type: "string", description: "the provider's own id" },
    {
      name: "--include",
      required: false,
      type: "string",
      description: "comma-separated related data, e.g. aliases,artist-credits",
    },
  ],
  example:
    'freebootarr metadata entity musicbrainz --kind artist --id 83d91898-7763-47d7-b03b-b92132375c47 --json',
  async run({ client }, args) {
    const provider = requirePositional(args, 0, "provider");
    const payload = await client.get<MetadataEntityView>(
      `/api/metadata/${encodeURIComponent(provider)}/entity`,
      {
        kind: requireOption(args, "--kind"),
        id: requireOption(args, "--id"),
        include: csvList(args.string("--include")),
      },
    );
    return {
      data: payload,
      table: keyValues([
        ["provider", payload.provider],
        ["id", payload.id],
        ["kind", payload.kind],
        ["name", payload.name],
        ["sortName", payload.sortName],
        ["disambiguation", payload.disambiguation],
        ["fetchedAt", payload.fetchedAt],
        ["confidence", payload.confidence],
        ["score", payload.score],
        ["providerIds", payload.providerIds],
      ]),
      quiet: [payload.id],
    };
  },
};

export const metadataAliasesCommand: CommandDefinition = {
  name: "metadata aliases",
  summary: "List one provider entity's aliases.",
  mutates: false,
  endpoint: "GET /api/metadata/:provider/aliases",
  args: [
    { name: "provider", required: true, type: "string", positional: true },
    { name: "--kind", required: true, type: "string" },
    { name: "--id", required: true, type: "string" },
  ],
  example: "freebootarr metadata aliases musicbrainz --kind artist --id 83d91898 --json",
  async run({ client }, args) {
    const provider = requirePositional(args, 0, "provider");
    const payload = await client.get<MetadataAliasesResponse>(
      `/api/metadata/${encodeURIComponent(provider)}/aliases`,
      { kind: requireOption(args, "--kind"), id: requireOption(args, "--id") },
    );
    return {
      data: payload,
      table: {
        columns: ["name", "sortName", "locale", "type", "primary", "begin", "end"],
        rows: payload.aliases.map((alias) => [
          alias.name,
          alias.sortName ?? "",
          alias.locale ?? "",
          alias.type ?? "",
          alias.primary,
          alias.begin ?? "",
          alias.end ?? "",
        ]),
      },
      quiet: payload.aliases.map((alias) => alias.name),
    };
  },
};
