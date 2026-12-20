/**
 * The provider registry: configured download clients and indexers.
 *
 * A provider view never carries a secret, only a mask computed at write time
 * (`••••f9bc`), and every command here passes those masks through untouched.
 * The one place a plaintext secret exists is `--secret <field>=<value>` on
 * `add` and `update`; it is replaced with `<redacted>` in a dry-run preview and
 * never put in a table, a summary or an error. CLI output is logged, so a
 * preview that can be pasted into an issue must not contain the value.
 *
 * `test` changes no row, but it is not a read either: the server opens a
 * connection to the third-party host. It is declared non-mutating because the
 * record is unchanged, and its summary says what it reaches.
 *
 * `settings` on `update` replaces the whole object, exactly as the registry
 * documents: a merge is how a form that omitted a field silently drops it. The
 * command states that in its summary instead of quietly adding a preflight read
 * that a dry-run would have to skip anyway.
 */

import type { ArgSpec, CommandDefinition, ParsedArgs } from "../command.js";
import type {
  ProviderArchiveResponse,
  ProviderImplementationsResponse,
  ProviderResponse,
  ProviderTestResponse,
  ProviderView,
  ProvidersResponse,
} from "../api-types.js";
import { UsageError } from "../errors.js";
import {
  booleanText,
  csvList,
  keyValues,
  requireOption,
  requirePositional,
} from "./helpers.js";

const BASE = "/api/providers";

/** Printed instead of a submitted secret in a dry-run preview. */
const SECRET_PLACEHOLDER = "<redacted>";

/** `settings` fields the registry declares, one flag each; the server validates. */
const SETTINGS_ARGS: readonly ArgSpec[] = [
  {
    name: "--base-url",
    required: false,
    type: "string",
    description: "settings.baseUrl; the client's or site's absolute http(s) URL",
  },
  {
    name: "--port",
    required: false,
    type: "number",
    description: "settings.port; optional port override",
  },
  {
    name: "--username",
    required: false,
    type: "string",
    description: "settings.username; web UI sign-in name",
  },
  {
    name: "--category",
    required: false,
    type: "string",
    description: "settings.category; category a grab is added into",
  },
  {
    name: "--save-path",
    required: false,
    type: "string",
    description: "settings.savePath; download path the client is asked to use",
  },
  {
    name: "--download-dir",
    required: false,
    type: "string",
    description:
      "settings.downloadDir; directory the client is asked to download into when the request names none",
  },
  {
    name: "--protocol",
    required: false,
    type: "string",
    description: "settings.protocol; torrent or usenet",
  },
  {
    name: "--privacy",
    required: false,
    type: "string",
    description: "settings.privacy; public, semi-private or private",
  },
  {
    name: "--download-hosts",
    required: false,
    type: "string",
    description: "settings.downloadHosts; comma-separated extra hosts",
  },
  {
    name: "--definition-id",
    required: false,
    type: "string",
    description:
      "settings.definitionId; only for `--implementation definition`, where it names the stored document. A shipped site is its own id: `--implementation torrentleech` needs no definition id, because the implementation supplies it",
  },
  {
    name: "--path-mapping",
    required: false,
    type: "string",
    repeatable: true,
    description:
      "settings.pathMappings; <client path>=<local path>, repeatable; settings replace the whole object, so on update pass every mapping to keep",
  },
];

const SECRET_ARG: ArgSpec = {
  name: "--secret",
  required: false,
  type: "string",
  repeatable: true,
  description:
    "secret as <field>=<value>, repeatable for a site whose login needs several (username, password, twoFactor); an empty value clears it; never printed",
};

function settingsFrom(args: ParsedArgs): Record<string, unknown> | undefined {
  const settings: Record<string, unknown> = {};
  const baseUrl = args.string("--base-url");
  const port = args.number("--port");
  const username = args.string("--username");
  const category = args.string("--category");
  const savePath = args.string("--save-path");
  const downloadDir = args.string("--download-dir");
  const protocol = args.string("--protocol");
  const privacy = args.string("--privacy");
  const downloadHosts = csvList(args.string("--download-hosts"));
  const definitionId = args.string("--definition-id");
  const pathMappings = args.strings("--path-mapping");

  if (baseUrl !== undefined) settings.baseUrl = baseUrl;
  if (port !== undefined) settings.port = port;
  if (username !== undefined) settings.username = username;
  if (category !== undefined) settings.category = category;
  if (savePath !== undefined) settings.savePath = savePath;
  if (downloadDir !== undefined) settings.downloadDir = downloadDir;
  if (protocol !== undefined) settings.protocol = protocol;
  if (privacy !== undefined) settings.privacy = privacy;
  if (downloadHosts !== undefined) settings.downloadHosts = downloadHosts;
  if (definitionId !== undefined) settings.definitionId = definitionId;
  if (pathMappings.length > 0) settings.pathMappings = pathMappings;

  return Object.keys(settings).length === 0 ? undefined : settings;
}

/**
 * `--secret field=value` becomes `{ [field]: value }`. The refusal names the
 * shape and never the text, because a mistyped flag is still a leaked secret
 * if the error quotes it.
 */
function secretsFrom(
  args: ParsedArgs,
  dryRun: boolean,
): Record<string, string | null> | undefined {
  const raw = args.strings("--secret");
  if (raw.length === 0) return undefined;

  // A Map, not an object: the field name comes from the caller, and a plain
  // `secrets["__proto__"] = …` would change the prototype instead of adding a
  // field. `Object.fromEntries` then writes it as an own property.
  const secrets = new Map<string, string | null>();
  for (const entry of raw) {
    const equals = entry.indexOf("=");
    if (equals <= 0) {
      throw new UsageError("--secret expects <field>=<value>, for example --secret apiKey=...");
    }
    const field = entry.slice(0, equals);
    if (secrets.has(field)) {
      throw new UsageError(`--secret was given twice for ${field}; give each field once`);
    }
    const value = entry.slice(equals + 1);
    // An empty value is the registry's "clear this secret", so the preview shows
    // `null` rather than a redaction that would read as a value being sent.
    const stored = value.length === 0 ? null : value;
    secrets.set(field, dryRun && stored !== null ? SECRET_PLACEHOLDER : stored);
  }
  return Object.fromEntries(secrets);
}

function providerRows(provider: ProviderView): (readonly [string, unknown])[] {
  return [
    ["id", provider.id],
    ["kind", provider.kind],
    ["implementation", provider.implementation],
    ["name", provider.name],
    ["enabled", provider.enabled],
    ["archived", provider.archived],
    ["available", provider.available],
    ["unavailableReason", provider.unavailableReason ?? null],
    ["hasSecrets", provider.hasSecrets],
    ["secrets", provider.secrets],
    ["settings", provider.settings],
    ["createdAt", provider.createdAt],
    ["updatedAt", provider.updatedAt],
    ["archivedAt", provider.archivedAt],
  ];
}

function providerResult(provider: ProviderView) {
  return {
    data: { provider },
    table: keyValues(providerRows(provider)),
    quiet: [provider.id],
  };
}

export const providersListCommand: CommandDefinition = {
  name: "providers list",
  summary: "List configured download clients and sites; secrets are shown as masks only.",
  mutates: false,
  endpoint: `GET ${BASE}`,
  args: [
    { name: "--kind", required: false, type: "string", description: "site or download-client" },
    {
      name: "--include-archived",
      required: false,
      type: "boolean",
      target: "includeArchived",
      description: "include archived tombstones",
    },
  ],
  example: "freebootarr providers list --kind download-client --json",
  async run({ client }, args) {
    const payload = await client.get<ProvidersResponse>(BASE, {
      kind: args.string("--kind"),
      includeArchived: args.boolean("--include-archived") ? true : undefined,
    });
    return {
      data: payload,
      table: {
        columns: ["id", "kind", "implementation", "name", "enabled", "archived", "available"],
        rows: payload.providers.map((provider) => [
          provider.id,
          provider.kind,
          provider.implementation,
          provider.name,
          provider.enabled,
          provider.archived,
          provider.available,
        ]),
      },
      quiet: payload.providers.map((provider) => provider.id),
    };
  },
};

export const providersShowCommand: CommandDefinition = {
  name: "providers show",
  summary: "Show one provider: its settings, masked secrets and availability.",
  mutates: false,
  endpoint: `GET ${BASE}/:id`,
  args: [{ name: "id", required: true, type: "string", positional: true, description: "provider id" }],
  example: "freebootarr providers show qbt-1 --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.get<ProviderResponse>(`${BASE}/${encodeURIComponent(id)}`);
    return providerResult(payload.provider);
  },
};

export const providersAddCommand: CommandDefinition = {
  name: "providers add",
  summary: "Add a download client or site; the secret is sent once and never printed.",
  mutates: true,
  endpoint: `POST ${BASE}`,
  args: [
    { name: "--id", required: true, type: "string", description: "stable slug, e.g. qbt-1" },
    { name: "--kind", required: true, type: "string", description: "site or download-client" },
    {
      name: "--implementation",
      required: true,
      type: "string",
      description:
        "qbittorrent, sabnzbd, torznab, newznab, definition, or a shipped site's id (torrentleech, blutopia, …) as `providers implementations` lists them",
    },
    { name: "--name", required: true, type: "string" },
    { name: "--enabled", required: false, type: "string", description: "true or false" },
    ...SETTINGS_ARGS,
    SECRET_ARG,
  ],
  example:
    "freebootarr providers add --id qbt-1 --kind download-client --implementation qbittorrent --name qBittorrent --base-url http://qbt.lan:8080 --secret \"password=$QBT_PASSWORD\" --json. A shipped site needs no definition id, and its login takes one --secret per field: --kind site --implementation torrentleech --name TorrentLeech --secret username=$TL_USER --secret password=$TL_PASSWORD. Your own document: --implementation definition --definition-id <id>",
  async run({ client, dryRun }, args) {
    const enabled = booleanText(args.string("--enabled"), "--enabled");
    const settings = settingsFrom(args);
    const secrets = secretsFrom(args, dryRun);

    const payload = await client.request<ProviderResponse>("POST", BASE, {
      body: {
        id: requireOption(args, "--id"),
        kind: requireOption(args, "--kind"),
        implementation: requireOption(args, "--implementation"),
        name: requireOption(args, "--name"),
        ...(enabled === undefined ? {} : { enabled }),
        ...(settings === undefined ? {} : { settings }),
        ...(secrets === undefined ? {} : { secrets }),
      },
    });
    return providerResult(payload.provider);
  },
};

export const providersUpdateCommand: CommandDefinition = {
  name: "providers update",
  summary:
    "Change a provider; settings replace the whole object, so pass every field to keep.",
  mutates: true,
  endpoint: `PATCH ${BASE}/:id`,
  args: [
    { name: "id", required: true, type: "string", positional: true, description: "provider id" },
    { name: "--name", required: false, type: "string" },
    { name: "--enabled", required: false, type: "string", description: "true or false" },
    ...SETTINGS_ARGS,
    SECRET_ARG,
  ],
  example: "freebootarr providers update qbt-1 --name qBittorrent --enabled false --json",
  async run({ client, dryRun }, args) {
    const id = requirePositional(args, 0, "id");
    const name = args.string("--name");
    const enabled = booleanText(args.string("--enabled"), "--enabled");
    const settings = settingsFrom(args);
    const secrets = secretsFrom(args, dryRun);

    const patch: Record<string, unknown> = {};
    if (name !== undefined) patch.name = name;
    if (enabled !== undefined) patch.enabled = enabled;
    if (settings !== undefined) patch.settings = settings;
    if (secrets !== undefined) patch.secrets = secrets;

    if (Object.keys(patch).length === 0) {
      throw new UsageError(
        "pass at least one of --name, --enabled, a settings flag or --secret",
      );
    }

    const payload = await client.request<ProviderResponse>(
      "PATCH",
      `${BASE}/${encodeURIComponent(id)}`,
      { body: patch },
    );
    return providerResult(payload.provider);
  },
};

function toggleCommand(
  name: string,
  action: "enable" | "disable",
  summary: string,
): CommandDefinition {
  return {
    name,
    summary,
    mutates: true,
    endpoint: `POST ${BASE}/:id/${action}`,
    args: [
      { name: "id", required: true, type: "string", positional: true, description: "provider id" },
    ],
    example: `freebootarr ${name} qbt-1 --json`,
    async run({ client }, args) {
      const id = requirePositional(args, 0, "id");
      const payload = await client.request<ProviderResponse>(
        "POST",
        `${BASE}/${encodeURIComponent(id)}/${action}`,
      );
      return providerResult(payload.provider);
    },
  };
}

export const providersEnableCommand = toggleCommand(
  "providers enable",
  "enable",
  "Enable a provider so grabs and searches may use it.",
);

export const providersDisableCommand = toggleCommand(
  "providers disable",
  "disable",
  "Disable a provider without deleting its row or its secret.",
);

export const providersArchiveCommand: CommandDefinition = {
  name: "providers archive",
  summary: "Archive a provider: the row stays as a tombstone so history still resolves.",
  mutates: true,
  endpoint: `DELETE ${BASE}/:id`,
  args: [{ name: "id", required: true, type: "string", positional: true, description: "provider id" }],
  example: "freebootarr providers archive qbt-1 --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.request<ProviderArchiveResponse>(
      "DELETE",
      `${BASE}/${encodeURIComponent(id)}`,
    );
    return {
      data: payload,
      table: keyValues([
        ["archived", payload.archived],
        ...providerRows(payload.provider),
      ]),
      quiet: [payload.provider.id],
    };
  },
};

export const providersTestCommand: CommandDefinition = {
  name: "providers test",
  summary:
    "Open a real connection to the provider's host and report what it answered; no row changes.",
  mutates: false,
  endpoint: `POST ${BASE}/:id/test`,
  args: [{ name: "id", required: true, type: "string", positional: true, description: "provider id" }],
  example: "freebootarr providers test qbt-1 --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.request<ProviderTestResponse>(
      "POST",
      `${BASE}/${encodeURIComponent(id)}/test`,
    );
    const { result } = payload;
    return {
      data: payload,
      table: keyValues([
        ["id", result.providerId],
        ["ok", result.ok],
        ["kind", result.kind ?? null],
        ["protocol", result.protocol ?? null],
        ["privacy", result.privacy ?? null],
        ["code", result.code ?? null],
        ["message", result.message ?? null],
        ["retryAfterMs", result.retryAfterMs ?? null],
        ["elapsedMs", result.elapsedMs],
      ]),
      quiet: [result.providerId],
    };
  },
};

export const providersImplementationsCommand: CommandDefinition = {
  name: "providers implementations",
  summary:
    "List the implementations this build can configure, with their settings and secrets; a secret marked * is required, and its name is what --secret takes.",
  mutates: false,
  endpoint: `GET ${BASE}/implementations`,
  args: [
    { name: "--kind", required: false, type: "string", description: "site or download-client" },
  ],
  example:
    "freebootarr providers implementations --kind site --json. Add one by its id: providers add --kind site --implementation torrentleech --name TorrentLeech --secret apiKey=$KEY",
  async run({ client }, args) {
    const payload = await client.get<ProviderImplementationsResponse>(
      `${BASE}/implementations`,
      { kind: args.string("--kind") },
    );
    return {
      data: payload,
      table: {
        columns: ["id", "kind", "label", "available", "secrets", "protocol", "privacy", "requiresDefinition"],
        rows: payload.implementations.map((implementation) => [
          implementation.id,
          implementation.kind,
          implementation.label,
          implementation.available,
          implementation.secrets.map((spec) => (spec.required ? `${spec.field}*` : spec.field)).join(","),
          implementation.protocol ?? "",
          implementation.privacy ?? "",
          implementation.requiresDefinition,
        ]),
      },
      quiet: payload.implementations.map((implementation) => implementation.id),
    };
  },
};
