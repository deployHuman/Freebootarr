/**
 * Integration instances: media servers and download clients.
 *
 * The server keeps the secret and hands back `hasApiKey`; nothing here can read
 * it, and `--secret` is the one option whose value is never sent to stdout. A
 * dry-run therefore shows the field with a placeholder instead of the value:
 * `--dry-run` is meant to be pasted into an issue, and a password in an issue
 * is a leaked password.
 *
 * `test`, `refresh` and `search` are media-server operations. A qBittorrent
 * instance is not broken, it just does not have them; the server answers with a
 * 400 naming `/api/qbit/:id/probe`, so the command stays thin and lets the
 * server decide which kind a route applies to.
 */

import type { CommandDefinition } from "../command.js";
import type {
  IntegrationPlaylistsResponse,
  IntegrationRemoval,
  IntegrationResponse,
  IntegrationSearchResponse,
  IntegrationTestResponse,
  IntegrationUsersResponse,
  IntegrationsResponse,
  IntegrationInstanceView,
  MediaItemView,
  MediaPlaylistsSyncReport,
  MediaServerImplementationsResponse,
  MusicBrainzTenantResponse,
} from "../api-types.js";
import { UsageError } from "../errors.js";
import {
  booleanText,
  keyValues,
  requireOption,
  requirePositional,
} from "./helpers.js";

/** Printed instead of a secret in a dry-run preview; the real body always carries it. */
const SECRET_PLACEHOLDER = "[redacted]";

function instanceRows(
  instance: IntegrationInstanceView,
): (readonly [string, unknown])[] {
  return [
    ["id", instance.id],
    ["kind", instance.kind],
    ["name", instance.name],
    ["baseUrl", instance.baseUrl],
    ["username", instance.username ?? null],
    ["category", instance.category ?? null],
    ["playlistUserId", instance.playlistUserId ?? null],
    ["enabled", instance.enabled],
    ["hasApiKey", instance.hasApiKey],
    ["secretLabel", instance.secretLabel],
    ["available", instance.available],
    ["unavailableReason", instance.unavailableReason],
    ["source", instance.source],
    ["createdAt", instance.createdAt],
  ];
}

export const integrationsImplementationsCommand: CommandDefinition = {
  name: "integrations implementations",
  summary: "List the media-server implementations this build can configure.",
  mutates: false,
  endpoint: "GET /api/integrations/implementations",
  args: [],
  example: "freebootarr integrations implementations --json",
  async run({ client }) {
    const payload = await client.get<MediaServerImplementationsResponse>(
      "/api/integrations/implementations",
    );
    return {
      data: payload,
      table: {
        columns: [
          "id",
          "label",
          "available",
          "secretLabel",
          "search",
          "refresh",
          "libraries",
          "playlists",
        ],
        rows: payload.implementations.map((implementation) => [
          implementation.id,
          implementation.label,
          implementation.available,
          implementation.secretLabel,
          implementation.capabilities.search,
          implementation.capabilities.refresh,
          implementation.capabilities.libraries,
          implementation.capabilities.playlists,
        ]),
      },
      quiet: payload.implementations.map((implementation) => implementation.id),
    };
  },
};

export const integrationsListCommand: CommandDefinition = {
  name: "integrations list",
  summary: "List configured integration instances; no secret is ever included.",
  mutates: false,
  endpoint: "GET /api/integrations",
  args: [],
  example: "freebootarr integrations list --json",
  async run({ client }) {
    const payload = await client.get<IntegrationsResponse>("/api/integrations");
    return {
      data: payload,
      table: {
        columns: ["id", "kind", "name", "baseUrl", "enabled", "hasApiKey", "source"],
        rows: payload.instances.map((instance) => [
          instance.id,
          instance.kind,
          instance.name,
          instance.baseUrl,
          instance.enabled,
          instance.hasApiKey,
          instance.source,
        ]),
      },
      quiet: payload.instances.map((instance) => instance.id),
    };
  },
};

export const integrationsAddCommand: CommandDefinition = {
  name: "integrations add",
  summary: "Add an integration instance; the secret is sent once and never printed.",
  mutates: true,
  endpoint: "POST /api/integrations",
  args: [
    {
      name: "--kind",
      required: true,
      type: "string",
      description: "an implementation id from `integrations implementations`",
    },
    { name: "--name", required: true, type: "string" },
    { name: "--base-url", required: true, type: "string", target: "baseUrl" },
    {
      name: "--secret",
      required: true,
      type: "string",
      target: "apiKey",
      description: "API key or password; never printed, redacted in --dry-run",
    },
    { name: "--username", required: false, type: "string" },
    { name: "--category", required: false, type: "string" },
    {
      name: "--playlist-user",
      required: false,
      type: "string",
      target: "playlistUserId",
      description: "media-server account id or name that owns Freebootarr-managed playlists; blank uses the administrator",
    },
    { name: "--enabled", required: false, type: "string", description: "true or false" },
  ],
  example:
    "freebootarr integrations add --kind jellyfin --name Jellyfin --base-url http://jellyfin.lan:8096 --secret \"$JELLYFIN_KEY\" --json",
  async run({ client, dryRun }, args) {
    const username = args.string("--username");
    const category = args.string("--category");
    const playlistUserId = args.string("--playlist-user");
    const enabled = booleanText(args.string("--enabled"), "--enabled");
    const secret = requireOption(args, "--secret");

    const payload = await client.request<IntegrationResponse>("POST", "/api/integrations", {
      body: {
        kind: requireOption(args, "--kind"),
        name: requireOption(args, "--name"),
        baseUrl: requireOption(args, "--base-url"),
        apiKey: dryRun ? SECRET_PLACEHOLDER : secret,
        ...(username === undefined ? {} : { username }),
        ...(category === undefined ? {} : { category }),
        ...(playlistUserId === undefined ? {} : { playlistUserId }),
        ...(enabled === undefined ? {} : { enabled }),
      },
    });
    return {
      data: payload,
      table: keyValues(instanceRows(payload.instance)),
      quiet: [payload.instance.id],
    };
  },
};

export const integrationsUpdateCommand: CommandDefinition = {
  name: "integrations update",
  summary: "Change an instance's metadata or secret; the kind cannot change.",
  mutates: true,
  endpoint: "POST /api/integrations",
  args: [
    { name: "id", required: true, type: "string", positional: true },
    { name: "--name", required: false, type: "string" },
    { name: "--base-url", required: false, type: "string", target: "baseUrl" },
    {
      name: "--secret",
      required: false,
      type: "string",
      target: "apiKey",
      description: "replacement API key or password; never printed",
    },
    {
      name: "--username",
      required: false,
      type: "string",
      description: 'pass "" to clear',
    },
    { name: "--category", required: false, type: "string", description: 'pass "" to clear' },
    {
      name: "--playlist-user",
      required: false,
      type: "string",
      target: "playlistUserId",
      description: 'media-server account id or name; pass "" to fall back to the administrator',
    },
    { name: "--enabled", required: false, type: "string", description: "true or false" },
  ],
  example: 'freebootarr integrations update jellyfin-1 --name "Jellyfin" --json',
  async run({ client, dryRun }, args) {
    const id = requirePositional(args, 0, "id");
    const name = args.string("--name");
    const baseUrl = args.string("--base-url");
    const secret = args.string("--secret");
    const username = args.string("--username");
    const category = args.string("--category");
    const playlistUserId = args.string("--playlist-user");
    const enabled = booleanText(args.string("--enabled"), "--enabled");

    const patch: Record<string, unknown> = {};
    if (name !== undefined) patch.name = name;
    if (baseUrl !== undefined) patch.baseUrl = baseUrl;
    if (secret !== undefined) patch.apiKey = dryRun ? SECRET_PLACEHOLDER : secret;
    if (username !== undefined) patch.username = username;
    if (category !== undefined) patch.category = category;
    if (playlistUserId !== undefined) patch.playlistUserId = playlistUserId;
    if (enabled !== undefined) patch.enabled = enabled;

    if (Object.keys(patch).length === 0) {
      throw new UsageError(
        "pass at least one of --name, --base-url, --secret, --username, --category, --playlist-user or --enabled",
      );
    }

    const payload = await client.request<IntegrationResponse>("POST", "/api/integrations", {
      body: { id, ...patch },
    });
    return {
      data: payload,
      table: keyValues(instanceRows(payload.instance)),
      quiet: [payload.instance.id],
    };
  },
};

export const integrationsTestCommand: CommandDefinition = {
  name: "integrations test",
  summary: "Test an instance's connection; the answer names the failure kind.",
  mutates: false,
  endpoint: "POST /api/integrations/:id/test",
  args: [{ name: "id", required: true, type: "string", positional: true }],
  example: "freebootarr integrations test jellyfin-1 --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.request<IntegrationTestResponse>(
      "POST",
      `/api/integrations/${encodeURIComponent(id)}/test`,
    );
    return {
      data: payload,
      table: keyValues([
        ["id", id],
        ["ok", payload.ok],
        ["kind", payload.kind],
        ["version", payload.version ?? null],
        ["apiVersion", payload.apiVersion ?? null],
        ["categoryCount", payload.categoryCount ?? null],
        ["error.kind", payload.error?.kind ?? null],
        ["error.message", payload.error?.message ?? null],
      ]),
      quiet: [id],
    };
  },
};

export const integrationsMusicBrainzCommand: CommandDefinition = {
  name: "integrations musicbrainz",
  summary:
    "Ask a media server whether it also queries MusicBrainz; the two of you share one rate limit.",
  mutates: false,
  endpoint: "GET /api/integrations/:id/musicbrainz-tenant",
  args: [{ name: "id", required: true, type: "string", positional: true }],
  example: "freebootarr integrations musicbrainz jellyfin-1 --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.request<MusicBrainzTenantResponse>(
      "GET",
      `/api/integrations/${encodeURIComponent(id)}/musicbrainz-tenant`,
    );
    const tenant = payload.tenant;
    return {
      data: payload,
      table: keyValues([
        ["id", id],
        ["verdict", tenant.verdict],
        ["plugins", tenant.plugins.length === 0 ? "none" : tenant.plugins.join(", ")],
        ["libraries", tenant.libraries.length === 0 ? "none" : tenant.libraries.join(", ")],
        ["reason", tenant.reason ?? null],
      ]),
      quiet: [id],
    };
  },
};

export const integrationsRefreshCommand: CommandDefinition = {
  name: "integrations refresh",
  summary: "Ask a media server to rescan its library.",
  mutates: true,
  endpoint: "POST /api/integrations/:id/refresh",
  args: [{ name: "id", required: true, type: "string", positional: true }],
  example: "freebootarr integrations refresh jellyfin-1 --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.request<{ ok: boolean; kind: string }>(
      "POST",
      `/api/integrations/${encodeURIComponent(id)}/refresh`,
    );
    return {
      data: payload,
      table: keyValues([
        ["id", id],
        ["ok", payload.ok],
        ["kind", payload.kind],
      ]),
      quiet: [id],
    };
  },
};

export const integrationsSearchCommand: CommandDefinition = {
  name: "integrations search",
  summary: "Search a media server's library by name.",
  mutates: false,
  endpoint: "GET /api/integrations/:id/search",
  args: [
    { name: "id", required: true, type: "string", positional: true },
    {
      name: "--term",
      required: true,
      type: "string",
      description: "search text; sent as ?term= and never printed",
    },
    { name: "--limit", required: false, type: "number" },
  ],
  example: 'freebootarr integrations search jellyfin-1 --term "Show" --json',
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.get<IntegrationSearchResponse>(
      `/api/integrations/${encodeURIComponent(id)}/search`,
      { term: requireOption(args, "--term"), limit: args.number("--limit") },
    );
    return {
      data: payload,
      table: {
        columns: ["id", "type", "name", "year", "path"],
        rows: payload.items.map((item: MediaItemView) => [
          item.id,
          item.type,
          item.name,
          item.productionYear ?? "",
          item.path ?? "",
        ]),
      },
      quiet: payload.items.map((item) => item.id),
    };
  },
};

export const integrationsUsersCommand: CommandDefinition = {
  name: "integrations users",
  summary: "List the accounts a media server can read favourites for.",
  mutates: false,
  endpoint: "GET /api/integrations/:id/users",
  args: [{ name: "id", required: true, type: "string", positional: true }],
  example: "freebootarr integrations users jellyfin-1 --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.get<IntegrationUsersResponse>(
      `/api/integrations/${encodeURIComponent(id)}/users`,
    );
    return {
      data: payload,
      table: {
        columns: ["id", "name"],
        rows: payload.users.map((user) => [user.id, user.name]),
      },
      quiet: payload.users.map((user) => user.id),
    };
  },
};

export const integrationsRemoveCommand: CommandDefinition = {
  name: "integrations remove",
  summary: "Remove an integration instance and its stored secret.",
  mutates: true,
  endpoint: "DELETE /api/integrations/:id",
  args: [{ name: "id", required: true, type: "string", positional: true }],
  example: "freebootarr integrations remove jellyfin-1 --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.request<IntegrationRemoval>(
      "DELETE",
      `/api/integrations/${encodeURIComponent(id)}`,
    );
    return {
      data: payload,
      table: keyValues([
        ["id", payload.id],
        ["removed", payload.removed],
      ]),
      quiet: [payload.id],
    };
  },
};

export const integrationsPlaylistsCommand: CommandDefinition = {
  name: "integrations playlists",
  summary: "List the playlists Freebootarr tracks for a media-server instance.",
  mutates: false,
  endpoint: "GET /api/integrations/:id/playlists",
  args: [{ name: "id", required: true, type: "string", positional: true }],
  example: "freebootarr integrations playlists jellyfin-1 --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.get<IntegrationPlaylistsResponse>(
      `/api/integrations/${encodeURIComponent(id)}/playlists`,
    );
    return {
      data: payload,
      table: {
        columns: ["kind", "period", "name", "remoteId", "owner", "items", "syncedAt", "error"],
        rows: payload.playlists.map((playlist) => [
          playlist.kind,
          playlist.period,
          playlist.name,
          playlist.remotePlaylistId ?? "",
          playlist.ownerUserId ?? "",
          playlist.itemCount,
          playlist.lastSyncedAt ?? "",
          playlist.lastError ?? "",
        ]),
      },
      quiet: payload.playlists.map((playlist) => playlist.name),
    };
  },
};

export const integrationsPlaylistsSyncCommand: CommandDefinition = {
  name: "integrations playlists sync",
  summary:
    "Preview or apply one media server's playlist sync. Dry-run by default; --apply writes.",
  mutates: true,
  endpoint: "POST /api/integrations/:id/playlists/sync",
  args: [
    { name: "id", required: true, type: "string", positional: true },
    {
      name: "--apply",
      required: false,
      type: "boolean",
      description: "create, update and prune the server's tracked playlists",
    },
    { name: "--dry-run", required: false, type: "boolean", description: "preview only; the default" },
  ],
  example: "freebootarr integrations playlists sync jellyfin-1 --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const apply = args.boolean("--apply") === true;
    const report = await client.request<MediaPlaylistsSyncReport>(
      "POST",
      `/api/integrations/${encodeURIComponent(id)}/playlists/sync`,
      { body: { dryRun: !apply, ...(apply ? { confirm: true } : {}) } },
    );
    return {
      data: report,
      text:
        `${report.dryRun ? "dry run" : "applied"}${report.enabled ? "" : " (playlists.enabled is off)"}: ` +
        `${report.totals.created} created · ${report.totals.updated} updated · ` +
        `${report.totals.deleted} deleted · ${report.totals.unchanged} unchanged · ` +
        `${report.totals.pendingAlbums} albums pending · ${report.totals.errors} errors`,
      table: {
        columns: [
          "integration",
          "kind",
          "period",
          "name",
          "action",
          "desired",
          "current",
          "add",
          "remove",
          "pendingAlbums",
          "pendingFiles",
          "message",
        ],
        rows: report.integrations.flatMap((integration) =>
          integration.playlists.length === 0
            ? [
                [
                  integration.integrationName,
                  "",
                  "",
                  "",
                  integration.status,
                  "",
                  "",
                  "",
                  "",
                  "",
                  "",
                  integration.message ?? "",
                ],
              ]
            : integration.playlists.map((item) => [
                integration.integrationName,
                item.kind,
                item.period,
                item.name,
                item.action,
                item.desiredCount,
                item.currentCount,
                item.addCount,
                item.removeCount,
                item.pendingAlbums,
                item.pendingFiles,
                item.message ?? "",
              ]),
        ),
      },
      quiet: report.integrations.map((integration) => integration.integrationId),
    };
  },
};
