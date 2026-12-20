import type { CommandDefinition } from "../../command.js";
import { UsageError } from "../../errors.js";
import type { MediaType } from "../../api-types.js";
import { BASE } from "./shared.js";

/**
 * The library step of the wizard, mirrored from `POST /api/setup/libraries`.
 *
 * `libraries` and `suggestions` are the server's own lists, verbatim; the CLI
 * adds no opinion about which folder is the right one.
 */
interface SetupLibrariesResponse {
  app: string;
  libraries: {
    id?: string;
    name: string;
    collectionType: string;
    mediaType: MediaType | null;
    locations: string[];
  }[];
  suggestions: {
    key: string;
    mediaType: MediaType;
    path: string;
    library: string;
  }[];
  /** What a person has to do next, or null when the suggestions are usable. */
  hint: string | null;
}

/**
 * Where the media server says its media lives.
 *
 * Read-only by design: printing the `settings set` line next to each suggestion
 * keeps the write where it has always been, so this command cannot become a
 * second writer of the roots. That is also why it has no `--dry-run` — there is
 * nothing to preview.
 */
export const setupLibrariesCommand: CommandDefinition = {
  name: "setup libraries",
  summary:
    "Read the libraries a Jellyfin already has and the import roots they suggest, printing the settings set command for each. It only reads, so there is no --dry-run.",
  mutates: false,
  endpoint: `POST ${BASE}/libraries`,
  args: [
    {
      name: "--url",
      required: true,
      type: "string",
      description: "the Jellyfin base URL, for example http://jellyfin.lan:8096",
    },
    {
      // Not `--api-key`: `main.ts` reads that one as Freebootarr's own key, so a
      // Jellyfin key written there would also be sent to our server as
      // `?apikey=`. `integrations add` calls its provider secret `--secret` for
      // the same reason, and this flag names the same kind of thing.
      name: "--secret",
      required: true,
      type: "string",
      description: "a Jellyfin API key; sent upstream once and never printed",
    },
    {
      name: "--timeout-ms",
      required: false,
      type: "number",
      description: "upstream timeout, if the default is too short for the network",
    },
  ],
  example:
    'freebootarr setup libraries --url http://jellyfin.lan:8096 --secret "$JELLYFIN_KEY" --json',
  async run({ client }, args) {
    const url = args.string("--url")?.trim();
    const apiKey = args.string("--secret")?.trim();
    // The ArgSpecs already make both required, so the dispatcher refuses first;
    // this is the same answer for a direct caller.
    if (url === undefined || url.length === 0) {
      throw new UsageError("setup libraries needs --url");
    }
    if (apiKey === undefined || apiKey.length === 0) {
      throw new UsageError("setup libraries needs --secret");
    }
    const timeoutMs = args.number("--timeout-ms");

    const payload = await client.request<SetupLibrariesResponse>("POST", `${BASE}/libraries`, {
      body: { baseUrl: url, apiKey, ...(timeoutMs === undefined ? {} : { timeoutMs }) },
    });

    const applyLines = payload.suggestions.map(
      (suggestion) =>
        `${suggestion.key} = ${suggestion.path}   (library "${suggestion.library}")   ` +
        `freebootarr settings set ${suggestion.key} ${suggestion.path}`,
    );
    const text = [...applyLines, ...(payload.hint === null ? [] : [payload.hint])].join("\n");

    return {
      data: payload,
      ...(text.length === 0 ? {} : { text }),
      // The keys a script would set, in the order the server offered them.
      quiet: payload.suggestions.map((suggestion) => suggestion.key),
    };
  },
};
