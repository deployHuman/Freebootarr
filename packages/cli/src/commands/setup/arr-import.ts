import type { ArgSpec, CommandDefinition, ParsedArgs } from "../../command.js";
import { UsageError } from "../../errors.js";
import type { ArrImportAnswer, ArrImportApplyOutcome } from "../../api-types.js";

// ---------------------------------------------------------------------------
// The *arr import: one composite route, one preview and one apply command.
//
// `--dry-run` still sends nothing (the global contract), so the server-side
// preview is its own read command, exactly like `settings preview`.
// ---------------------------------------------------------------------------

const ARR_IMPORT_PATH = "/api/setup/import/arr";
const ARR_IMPORT_INCLUDES = ["roots", "mediaTypes", "clients", "indexers"] as const;
const ARR_IMPORT_KINDS = ["sonarr", "radarr", "lidarr", "prowlarr"] as const;
const REDACTED = "<redacted>";

type ArrImportInclude = (typeof ARR_IMPORT_INCLUDES)[number];
type ArrImportKindValue = (typeof ARR_IMPORT_KINDS)[number];

const ARR_IMPORT_ARGS: readonly ArgSpec[] = [
  {
    name: "--kind",
    required: true,
    type: "string",
    description: "sonarr, radarr, lidarr or prowlarr",
  },
  {
    name: "--base-url",
    required: true,
    type: "string",
    description: "the old app's address as this server can reach it",
  },
  {
    name: "--source-key",
    required: false,
    type: "string",
    description:
      "the old app's API key; omit to try its /initialize.json, and it is never printed",
  },
  {
    name: "--only",
    required: false,
    type: "string",
    description: "comma list of roots, mediaTypes, clients, indexers; media is an alias for mediaTypes",
  },
  {
    name: "--root",
    required: false,
    type: "string",
    repeatable: true,
    description: "<setting key>=<path>, for example media.tv.library_root=/media/tv",
  },
  {
    name: "--secret",
    required: false,
    type: "string",
    repeatable: true,
    description: "<itemKey>/<field>=<value>, for example sonarr:downloadClient:1/password=...; never printed",
  },
];

function requiredArg(args: ParsedArgs, name: string): string {
  const value = args.string(name);
  if (value === undefined || value.trim().length === 0) {
    throw new UsageError(`missing required option ${name}`);
  }
  return value.trim();
}

function arrKindOf(args: ParsedArgs): ArrImportKindValue {
  const kind = requiredArg(args, "--kind");
  if (!(ARR_IMPORT_KINDS as readonly string[]).includes(kind)) {
    throw new UsageError(`--kind must be one of ${ARR_IMPORT_KINDS.join(", ")}`);
  }
  return kind as ArrImportKindValue;
}

function arrIncludeOf(args: ParsedArgs): Record<ArrImportInclude, boolean> {
  const include = Object.fromEntries(
    ARR_IMPORT_INCLUDES.map((key) => [key, true]),
  ) as Record<ArrImportInclude, boolean>;
  const only = args.string("--only");
  if (only === undefined) return include;

  const wanted = only
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map((entry) => (entry === "media" ? "mediaTypes" : entry));
  for (const entry of wanted) {
    if (!(ARR_IMPORT_INCLUDES as readonly string[]).includes(entry)) {
      throw new UsageError(
        `--only accepts ${ARR_IMPORT_INCLUDES.join(", ")} (media means mediaTypes)`,
      );
    }
  }
  for (const key of ARR_IMPORT_INCLUDES) include[key] = wanted.includes(key);
  return include;
}

/** `<key>=<path>` pairs; a path may contain `=`, the key may not. */
function arrRootsOf(args: ParsedArgs): Record<string, string> {
  const roots: Record<string, string> = {};
  for (const entry of args.strings("--root")) {
    const equals = entry.indexOf("=");
    if (equals <= 0 || equals === entry.length - 1) {
      throw new UsageError("--root expects <setting key>=<path>");
    }
    roots[entry.slice(0, equals).trim()] = entry.slice(equals + 1).trim();
  }
  return roots;
}

/** `<itemKey>/<field>=<value>`; the item key never contains `/`. */
function arrSecretsOf(
  args: ParsedArgs,
  redact: boolean,
): Record<string, Record<string, string>> {
  const secrets: Record<string, Record<string, string>> = {};
  for (const entry of args.strings("--secret")) {
    const equals = entry.indexOf("=");
    if (equals <= 0) {
      throw new UsageError("--secret expects <itemKey>/<field>=<value>");
    }
    const left = entry.slice(0, equals);
    const slash = left.lastIndexOf("/");
    if (slash <= 0 || slash === left.length - 1) {
      throw new UsageError("--secret expects <itemKey>/<field>=<value>");
    }
    const itemKey = left.slice(0, slash);
    const field = left.slice(slash + 1);
    const value = entry.slice(equals + 1);
    if (value.length === 0) continue;
    (secrets[itemKey] ??= {})[field] = redact ? REDACTED : value;
  }
  return secrets;
}

function arrImportBody(
  args: ParsedArgs,
  serverDryRun: boolean,
  redact: boolean,
): Record<string, unknown> {
  const sourceKey = args.string("--source-key");
  return {
    kind: arrKindOf(args),
    baseUrl: requiredArg(args, "--base-url"),
    dryRun: serverDryRun,
    ...(sourceKey === undefined || sourceKey.length === 0
      ? {}
      : { apiKey: redact ? REDACTED : sourceKey }),
    include: arrIncludeOf(args),
    rootChoices: arrRootsOf(args),
    secrets: arrSecretsOf(args, redact),
  };
}

function arrPreviewRows(answer: ArrImportAnswer): (readonly unknown[])[] {
  return [
    ...answer.plan.roots.map((root) => [
      root.key,
      root.action,
      root.to.length > 0 ? `${root.from} -> ${root.to}` : `${root.from} (choose a folder)`,
    ]),
    ...answer.plan.mediaTypes.map((media) => [media.key, media.action, media.value ? "on" : "off"]),
    ...answer.plan.clients.map((client) => [
      client.name,
      client.action,
      client.needs.length > 0 ? `needs ${client.needs.join(", ")}` : (client.reason ?? ""),
    ]),
    ...answer.plan.indexers.map((indexer) => [
      indexer.name,
      indexer.action,
      indexer.viaProwlarr
        ? "via Prowlarr"
        : indexer.definitionId !== null
          ? `direct site login${indexer.needs.length > 0 ? `; needs ${indexer.needs.join(", ")}` : ""}`
          : indexer.settings !== undefined
            ? "built-in site"
            : indexer.needs.length > 0
              ? `needs ${indexer.needs.join(", ")}`
              : (indexer.reason ?? ""),
    ]),
  ];
}

function creates(action: string): boolean {
  return action === "create" || action === "create-disabled";
}

function arrPreviewQuiet(answer: ArrImportAnswer): string[] {
  const ids: string[] = [];
  for (const root of answer.plan.roots) if (root.action === "set") ids.push(root.key);
  for (const media of answer.plan.mediaTypes) if (media.action === "set") ids.push(media.key);
  for (const client of answer.plan.clients) {
    if (creates(client.action)) ids.push(client.providerId);
  }
  for (const indexer of answer.plan.indexers) {
    if (creates(indexer.action)) ids.push(indexer.providerId);
  }
  return ids;
}

function arrApplyRows(outcome: ArrImportApplyOutcome): (readonly unknown[])[] {
  return outcome.items.map((item) => [item.name, item.result, item.detail]);
}

function arrSummary(answer: ArrImportAnswer): string {
  const lines = [
    `${answer.app.appName} ${answer.app.version} at ${answer.app.address} (key from ${answer.app.keySource})`,
  ];
  if (answer.result === null) {
    const wouldCreate =
      answer.plan.clients.filter((entry) => creates(entry.action)).length +
      answer.plan.indexers.filter((entry) => creates(entry.action)).length;
    lines.push(
      `${answer.plan.roots.length} root(s), ${answer.plan.clients.length} client(s), ` +
        `${answer.plan.indexers.length} indexer(s); ${wouldCreate} would be created, ` +
        `${answer.plan.needs.length} need input, ${answer.plan.skipped.length} left out`,
    );
    lines.push("Nothing was written. Run `setup import` to apply, or pass --json for the plan.");
    return lines.join("\n");
  }
  const counts = answer.result.counts;
  lines.push(
    `${counts.set} set, ${counts.kept} kept, ${counts.created} created, ` +
      `${counts.already} already here, ${counts.skipped} skipped, ${counts.failed} failed`,
  );
  if (answer.plan.needs.length > 0) {
    lines.push(`${answer.plan.needs.length} item(s) still need a value; see the table.`);
  }
  lines.push("No secret was printed; the provider registry stores what it was given.");
  return lines.join("\n");
}

export const setupImportPreviewCommand: CommandDefinition = {
  name: "setup import preview",
  summary:
    "Read a running Sonarr/Radarr/Lidarr/Prowlarr and show what would be imported, without writing anything.",
  mutates: false,
  endpoint: `POST ${ARR_IMPORT_PATH}`,
  args: ARR_IMPORT_ARGS,
  example:
    "freebootarr setup import preview --kind sonarr --base-url http://sonarr.lan:8989 --source-key \"$SONARR_KEY\" --json",
  async run({ client }, args) {
    const payload = await client.request<ArrImportAnswer>("POST", ARR_IMPORT_PATH, {
      body: arrImportBody(args, true, false),
    });
    return {
      data: payload,
      table: { columns: ["item", "action", "detail"], rows: arrPreviewRows(payload) },
      text: arrSummary(payload),
      quiet: arrPreviewQuiet(payload),
    };
  },
};

export const setupImportCommand: CommandDefinition = {
  name: "setup import",
  summary:
    "Import roots, clients and indexers from a running *arr; --dry-run prints the request and writes nothing.",
  mutates: true,
  endpoint: `POST ${ARR_IMPORT_PATH}`,
  args: ARR_IMPORT_ARGS,
  example:
    "freebootarr setup import --kind sonarr --base-url http://sonarr.lan:8989 --source-key \"$SONARR_KEY\" --secret \"sonarr:downloadClient:1/password=$QBT_PASSWORD\" --json",
  async run({ client, dryRun }, args) {
    const payload = await client.request<ArrImportAnswer>("POST", ARR_IMPORT_PATH, {
      body: arrImportBody(args, false, dryRun),
    });
    const outcome = payload.result;
    return {
      data: payload,
      table:
        outcome === null
          ? { columns: ["item", "action", "detail"], rows: arrPreviewRows(payload) }
          : { columns: ["item", "result", "detail"], rows: arrApplyRows(outcome) },
      text: arrSummary(payload),
      quiet:
        outcome === null
          ? arrPreviewQuiet(payload)
          : outcome.items
              .filter((item) => item.providerId !== null || item.result === "set")
              .map((item) => item.providerId ?? item.key),
    };
  },
};
