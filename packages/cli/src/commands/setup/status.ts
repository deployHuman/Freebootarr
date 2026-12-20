import type { CommandDefinition } from "../../command.js";
import { UsageError } from "../../errors.js";
import type {
  SetupFoldersResponse,
  SetupResponse,
  SetupRootsResponse,
  SetupStorageResponse,
  SetupVerifyResponse,
} from "../../api-types.js";

const BASE = "/api/setup";

export const setupStatusCommand: CommandDefinition = {
  name: "setup status",
  summary:
    "Read the first-run checks (roots, provider, site, informational library); every step is an existing command, so there is no setup apply and no second write path.",
  mutates: false,
  endpoint: `GET ${BASE}`,
  args: [],
  example: "freebootarr setup status --json",
  async run({ client }) {
    const payload = await client.get<SetupResponse>(BASE);

    return {
      data: payload,
      table: {
        columns: ["check", "ok", "detail"],
        rows: payload.checks.map((check) => [check.id, check.ok ? "yes" : "no", check.detail]),
      },
      // The next check to fix is the one identifier a script needs.
      quiet: payload.next === null ? [] : [payload.next],
    };
  },
};

/**
 * What this process can reach: the same discovery the wizard's pickers use.
 *
 * Read-only, and the reason it exists as a command is the rule that the UI is not
 * the only client: an install driven from a terminal must be able to see the same
 * candidate roots, and `mount` is the column that matters — a path that is not a
 * mount target is inside the container's writable layer and will not survive a
 * rebuild.
 */
export const setupRootsCommand: CommandDefinition = {
  name: "setup roots",
  summary:
    "List the directories this server can reach, marking mounted volumes from the container's own writable layer.",
  mutates: false,
  endpoint: `GET ${BASE}/roots`,
  args: [],
  example: "freebootarr setup roots --json",
  async run({ client }) {
    const payload = await client.get<SetupRootsResponse>(`${BASE}/roots`);

    return {
      data: payload,
      table: {
        columns: ["path", "durable", "writable", "children"],
        rows: payload.roots.map((root) => [
          root.path,
          root.mount ? "volume" : root.ephemeral ? "container only" : "in a volume",
          root.writable ? "yes" : "no",
          root.children.length === 0 ? "" : String(root.children.length),
        ]),
      },
      // A path that survives the container is the one a script should pick.
      quiet: payload.roots.filter((root) => root.mount && root.writable).map((root) => root.path),
    };
  },
};

/**
 * Which mounted share looks like which library.
 *
 * The answer comes from the mount table the server can already read, matched by
 * share or path name; nothing here scans a network or mounts anything, so an
 * empty list means "nothing already mounted looks like a library" rather than
 * "there is no NAS". The scan is what finds a NAS that is not mounted yet, and
 * this command must not invent a suggestion it cannot see.
 */
/**
 * One level of the folder tree, for a script that has to find a library root
 * without browsing by hand.
 *
 * The listing is the same one the picker reads: origins when no `--path`, one
 * directory's children when there is. Search is server-side because a media
 * share really does hold hundreds of folders, and `truncated` says when the cap
 * was reached instead of quietly hiding the rest.
 */
export const setupFoldersCommand: CommandDefinition = {
  name: "setup folders",
  summary:
    "List the folders a library root can be picked from: the mounted origins, or one directory's children. A truncation is reported, never hidden.",
  mutates: false,
  endpoint: `GET ${BASE}/folders`,
  args: [
    {
      name: "--path",
      required: false,
      type: "string",
      description: "an absolute directory to list; omitted lists the mounted origins",
    },
    {
      name: "--query",
      required: false,
      type: "string",
      description: "filter folder names (case-insensitive substring), applied before the cap",
    },
    {
      name: "--show-system",
      required: false,
      type: "boolean",
      description: "include the system and housekeeping folders the picker hides by default",
    },
  ],
  example: "freebootarr setup folders --path /mnt/nas/filmer --query alien --json",
  async run({ client }, args) {
    const params = new URLSearchParams();
    const path = args.string("--path");
    const query = args.string("--query");
    if (path !== undefined && path.trim().length > 0) params.set("path", path.trim());
    if (query !== undefined && query.trim().length > 0) params.set("query", query.trim());
    if (args.boolean("--show-system") === true) params.set("showSystem", "1");
    const suffix = params.size === 0 ? "" : `?${params.toString()}`;

    const payload = await client.get<SetupFoldersResponse>(`${BASE}/folders${suffix}`);
    const listing = payload.listing;
    const notes = [
      listing.truncated ? `showing the first ${listing.entries.length} of ${listing.total} folders; refine --query` : null,
      listing.unreadable,
    ].filter((entry): entry is string => entry !== null && entry.length > 0);

    return {
      data: payload,
      table: {
        columns: ["folder", "path", "kind", "writable"],
        rows: listing.entries.map((entry) => [
          entry.name,
          entry.path,
          entry.share === undefined ? (entry.mount ? "volume" : "inside a volume") : `${entry.share.protocol} share`,
          entry.writable ? "yes" : "no",
        ]),
      },
      quiet: listing.entries.map((entry) => entry.path),
      ...(notes.length === 0 ? {} : { text: notes.join("\n") }),
    };
  },
};

export const setupStorageCommand: CommandDefinition = {
  name: "setup storage",
  summary:
    "Which mounted share looks like which library, matched by share or path name. It only reads this server's local mounts: no scan and no network call.",
  mutates: false,
  endpoint: `GET ${BASE}/storage/suggestions`,
  args: [],
  example: "freebootarr setup storage --json",
  async run({ client }) {
    const payload = await client.get<SetupStorageResponse>(`${BASE}/storage/suggestions`);

    return {
      data: payload,
      table: {
        columns: ["purpose", "path", "source", "status"],
        rows: payload.suggestions.map((suggestion) => [
          suggestion.purpose,
          suggestion.path,
          suggestion.source,
          suggestion.readOnly ? "read-only" : "writable",
        ]),
      },
      // A composite `purpose=path`, like `setup scan`'s `host:port` per row:
      // the purpose is the setting a script would write, so a bare path would
      // lose which one the server guessed.
      quiet: payload.suggestions.map(
        (suggestion) => `${suggestion.purpose}=${suggestion.path}`,
      ),
      ...(payload.suggestions.length === 0
        ? {
            text:
              "nothing mounted looks like a library; a NAS that is not mounted yet " +
              "is what `setup scan` finds.",
          }
        : {}),
    };
  },
};

/**
 * The same preflight the wizard runs before it saves.
 *
 * A scripted install has the identical problem a clicked one has: a root that
 * cannot be written fails at the first import, not at the setting. The server
 * creates a probe file, reads it back and removes it, which is the only honest
 * check — a permission test passes on a read-only network mount.
 */
export const setupVerifyCommand: CommandDefinition = {
  name: "setup verify",
  summary:
    "Preflight import roots with a real write probe and warn about separate mounts.",
  mutates: false,
  endpoint: "POST /api/setup/verify",
  args: [
    {
      name: "--download-root",
      required: false,
      type: "string",
      description: "the candidate for import.download_root",
    },
    {
      name: "--library-root",
      required: false,
      type: "string",
      description: "the candidate for import.library_root",
    },
    {
      name: "--media-root",
      required: false,
      type: "string",
      repeatable: true,
      description: "<music|movie|tv>=<library path>; repeat for each scoped root",
    },
  ],
  example: "freebootarr setup verify --download-root /downloads --library-root /library --json",
  async run({ client }, args) {
    const body: Record<string, unknown> = {};
    const downloadRoot = args.string("--download-root");
    const libraryRoot = args.string("--library-root");
    if (downloadRoot !== undefined) body.downloadRoot = downloadRoot;
    if (libraryRoot !== undefined) body.libraryRoot = libraryRoot;
    const mediaRoots: Record<string, string> = {};
    for (const entry of args.strings("--media-root")) {
      const split = entry.indexOf("=");
      const type = entry.slice(0, split);
      const root = entry.slice(split + 1);
      if (split < 1 || !["music", "movie", "tv"].includes(type) || root.trim() === "" ||
        Object.hasOwn(mediaRoots, type)) {
        throw new UsageError("--media-root expects one <music|movie|tv>=<path> per media type");
      }
      mediaRoots[type] = root;
    }
    if (Object.keys(mediaRoots).length > 0) body.mediaRoots = mediaRoots;
    if (Object.keys(body).length === 0) {
      throw new UsageError("setup verify needs --download-root, --library-root or --media-root");
    }

    const payload = await client.request<SetupVerifyResponse>("POST", `${BASE}/verify`, { body });

    return {
      data: payload,
      table: {
        columns: ["key", "path", "ok", "details"],
        rows: [
          ...payload.roots.map((root) => [
            root.key,
            root.path,
            root.probe === undefined
              ? root.readable
                ? root.writable
                  ? "yes"
                  : "read-only"
                : "no"
              : root.probe.ok
                ? "yes"
                : "no",
            [
              root.ephemeral ? "container only — a rebuild loses it" : null,
              !root.readable && root.serverUid !== null
                ? `this server runs as ${root.serverUid}:${root.serverGid}`
                : null,
            ]
              .filter((part): part is string => part !== null)
              .join("; "),
          ]),
          ...payload.problems.map((problem) => [problem.key, problem.path, "no", problem.reason]),
          ...(payload.warnings ?? []).map((warning) => [warning.key, warning.path, "", `Warning: ${warning.reason}`]),
        ],
      },
      // The paths a script may proceed with.
      quiet: payload.ok ? payload.roots.map((root) => root.path) : [],
      // A failed preflight must not look like a success to `&&` in a script.
      ...(payload.ok ? {} : { text: "the preflight failed; nothing should be written" }),
    };
  },
};
