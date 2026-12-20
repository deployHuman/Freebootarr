import type { CommandDefinition } from "../../command.js";
import { UsageError } from "../../errors.js";
import type { ProviderResponse, SetupClientPathsResponse } from "../../api-types.js";
import { BASE } from "./shared.js";

/**
 * The path-mapping step, mirrored from `POST /api/setup/client-paths`.
 *
 * The server reduces the client's listing to a covering set and derives each
 * entry; this command prints the exact `providers update` invocation that would
 * apply one, so the decision is visible before it is made. Read-only, so there is
 * no `--dry-run` — a preview of a preview is noise.
 *
 * `providers update` replaces the whole `settings` object, so a command carrying
 * only `--path-mapping` would drop `baseUrl` and every other setting. The
 * command therefore reads the provider first and restates each existing setting
 * as its own flag, including every mapping already configured, before adding the
 * new one. When a stored key has no flag, no runnable command is printed at all:
 * a command that looks runnable and silently loses configuration is worse than
 * a bare mapping plus a sentence saying what to do by hand.
 *
 * A path already inside `import.download_root` prints "no mapping needed": an
 * identity entry is not an improvement, it is a second name for the same place.
 */

/** The settings keys `providers update` has a flag for, in the command's own order. */
const SETTING_FLAGS = [
  ["baseUrl", "--base-url"],
  ["port", "--port"],
  ["username", "--username"],
  ["category", "--category"],
  ["savePath", "--save-path"],
  ["protocol", "--protocol"],
  ["privacy", "--privacy"],
  ["downloadHosts", "--download-hosts"],
  ["definitionId", "--definition-id"],
] as const;

const PATH_MAPPINGS_KEY = "pathMappings";

/**
 * One shell word. Anything outside a conservative safe set is double-quoted,
 * with the four characters a double-quoted string still interprets escaped, so
 * a path with a space (or a `$`, a backtick, a quote) survives a copy-paste.
 */
function shellWord(value: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) return value;
  return `"${value.replace(/["\\$`]/g, (character) => `\\${character}`)}"`;
}

/** The flag and value one stored setting restates, or null when it cannot. */
function settingTokens(
  key: string,
  flag: string,
  value: unknown,
): readonly string[] | null {
  if (key === "downloadHosts") {
    // `csvList` reads an empty string as "the flag was not given", so an empty
    // list cannot be restated and must not be papered over.
    if (!Array.isArray(value) || value.length === 0) return null;
    if (!value.every((entry): entry is string => typeof entry === "string" && entry.length > 0)) {
      return null;
    }
    return [flag, shellWord(value.join(","))];
  }
  if (typeof value === "string") return [flag, shellWord(value)];
  if (typeof value === "number" && Number.isFinite(value)) return [flag, String(value)];
  return null;
}

/** Keys a `providers update` line cannot restate, by name, so none is silently dropped. */
function unsupportedSettingKeys(settings: Record<string, unknown>): string[] {
  const known = new Set<string>([...SETTING_FLAGS.map(([key]) => key), PATH_MAPPINGS_KEY]);
  const unsupported: string[] = [];
  for (const [key, value] of Object.entries(settings)) {
    if (!known.has(key)) {
      unsupported.push(key);
      continue;
    }
    if (key === PATH_MAPPINGS_KEY) {
      if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
        unsupported.push(key);
      }
      continue;
    }
    const spec = SETTING_FLAGS.find(([name]) => name === key);
    if (spec === undefined || settingTokens(spec[0], spec[1], value) === null) {
      unsupported.push(key);
    }
  }
  return unsupported;
}

/** The runnable update line: every existing setting, every existing mapping, then the new one. */
function updateCommand(
  providerId: string,
  settings: Record<string, unknown>,
  mapping: string,
): string {
  const tokens = ["freebootarr", "providers", "update", shellWord(providerId)];
  for (const [key, flag] of SETTING_FLAGS) {
    if (!(key in settings)) continue;
    const rendered = settingTokens(key, flag, settings[key]);
    if (rendered !== null) tokens.push(...rendered);
  }
  const existing = settings[PATH_MAPPINGS_KEY];
  if (Array.isArray(existing)) {
    for (const entry of existing) {
      if (typeof entry === "string") tokens.push("--path-mapping", shellWord(entry));
    }
  }
  tokens.push("--path-mapping", shellWord(mapping));
  return tokens.join(" ");
}

export const setupClientPathsCommand: CommandDefinition = {
  name: "setup client-paths",
  summary:
    "Ask a download client where it writes and print the providers update command that maps each reported path onto import.download_root, restating the provider's current settings. It only reads.",
  mutates: false,
  endpoint: `POST ${BASE}/client-paths`,
  args: [
    {
      name: "--provider",
      required: true,
      type: "string",
      description: "the download-client provider id, for example qbt-1",
    },
  ],
  example: "freebootarr setup client-paths --provider qbt-1 --json",
  async run({ client }, args) {
    const provider = args.string("--provider")?.trim();
    // The ArgSpec already makes it required; this is the same answer for a
    // direct caller.
    if (provider === undefined || provider.length === 0) {
      throw new UsageError("setup client-paths needs --provider");
    }

    // `settings` is replaced whole by PATCH, so read the row first. The view
    // carries masks in `secrets`, never in `settings`; only `settings` is read,
    // and a test pins that no secret can reach the printed line.
    const detail = await client.get<ProviderResponse>(
      `/api/providers/${encodeURIComponent(provider)}`,
    );
    const settings = detail.provider.settings;

    const payload = await client.request<SetupClientPathsResponse>(
      "POST",
      `${BASE}/client-paths`,
      { body: { providerId: provider } },
    );

    const unsupported = unsupportedSettingKeys(settings);
    const applyLines = payload.proposals.map((proposal) =>
      unsupported.length === 0
        ? updateCommand(payload.providerId, settings, proposal.mapping)
        : // A command that would drop an unrepresentable key is not printed at
          // all; the sentence below says what has to be carried by hand.
          proposal.mapping,
    );
    const caveat =
      unsupported.length === 0
        ? null
        : `The CLI has no flag for settings.${unsupported.join(", settings.")}, so the mapping ` +
          "is printed alone; applying it needs " +
          `${unsupported.length === 1 ? "that key" : "those keys"} preserved by hand.`;
    const localLines = payload.alreadyLocal.map(
      (path) => `${path}: no mapping needed — it is already inside ${payload.downloadRoot}`,
    );
    const refusalLines = payload.refused.map(
      (refusal) => `${refusal.clientPath}: ${refusal.detail}`,
    );
    const text = [
      ...applyLines,
      ...localLines,
      ...refusalLines,
      ...(payload.hint === null ? [] : [payload.hint]),
      ...(caveat === null ? [] : [caveat]),
    ].join("\n");

    return {
      data: payload,
      ...(text.length === 0 ? {} : { text }),
      // The mappings a script would apply, in the order the server offered them.
      quiet: payload.proposals.map((proposal) => proposal.mapping),
    };
  },
};
