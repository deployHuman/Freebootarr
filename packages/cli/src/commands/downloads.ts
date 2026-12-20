/**
 * Downloads: the queue and the history, read through the grab manager.
 *
 * The queue is what is not finished; history is what is, with the attempt chain
 * that explains a failover. Both are reads: cancelling a grab needs a manager
 * entry point that does not exist yet, so the command set stops at looking.
 *
 * `history` takes a limit because it is the one list that grows; `queue` does
 * not need one because a queue is naturally small and a caller who has to page
 * it has a bigger problem.
 */

import type { CommandDefinition } from "../command.js";
import type {
  AcquisitionClientsResponse,
  AcquisitionGrabResponse,
  DownloadFolderApplyResponse,
  DownloadFolderPlanResponse,
  DownloadsDetailResponse,
  DownloadsHistoryResponse,
  DownloadsQueueResponse,
  GrabChainEntry,
} from "../api-types.js";
import { UsageError } from "../errors.js";
import { keyValues, requirePositional } from "./helpers.js";

const BASE = "/api/downloads";

function formatChain(chain: readonly GrabChainEntry[]): string {
  return chain.map(({ clientId, state }) => `${clientId}:${state}`).join(" -> ");
}

export const downloadsQueueCommand: CommandDefinition = {
  name: "downloads queue",
  summary: "List grabs that are not finished, with their canonical state.",
  mutates: false,
  endpoint: `GET ${BASE}/queue`,
  args: [],
  example: "freebootarr downloads queue --json",
  async run({ client }) {
    const payload = await client.get<DownloadsQueueResponse>(`${BASE}/queue`);
    return {
      data: payload,
      table: {
        columns: ["id", "state", "client", "attempts", "title"],
        rows: payload.grabs.map((grab) => [
          grab.id,
          grab.state,
          grab.clientId ?? "",
          grab.attempts,
          grab.releaseId,
        ]),
      },
      quiet: payload.grabs.map((grab) => grab.id),
    };
  },
};

export const downloadsHistoryCommand: CommandDefinition = {
  name: "downloads history",
  summary: "List finished grabs with their outcome and attempt chain.",
  mutates: false,
  endpoint: `GET ${BASE}/history`,
  args: [{ name: "--limit", required: false, type: "number", description: "newest N grabs" }],
  example: "freebootarr downloads history --limit 20 --json",
  async run({ client }, args) {
    const payload = await client.get<DownloadsHistoryResponse>(`${BASE}/history`, {
      limit: args.number("--limit"),
    });
    return {
      data: payload,
      table: {
        columns: ["id", "state", "outcome", "attempts", "chain"],
        rows: payload.grabs.map((grab) => [
          grab.id,
          grab.state,
          grab.outcome,
          grab.attempts,
          formatChain(grab.chain),
        ]),
      },
      quiet: payload.grabs.map((grab) => grab.id),
    };
  },
};

export const downloadsShowCommand: CommandDefinition = {
  name: "downloads show",
  summary: "Show one grab and the attempt chain that explains its failover.",
  mutates: false,
  endpoint: `GET ${BASE}/:id`,
  args: [{ name: "id", required: true, type: "string", positional: true, description: "grab id" }],
  example: "freebootarr downloads show grab-1 --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.get<DownloadsDetailResponse>(`${BASE}/${encodeURIComponent(id)}`);
    return {
      data: payload,
      table: keyValues([
        ["id", payload.grab.id],
        ["state", payload.grab.state],
        ["attempts recorded", payload.attemptsRecorded],
        ["chain", formatChain(payload.chain)],
      ]),
      quiet: [payload.grab.id],
    };
  },
};

/**
 * The link is the one field a grab cannot omit and must never print: a Torznab
 * download URL carries the indexer's key, and a magnet carries a tracker
 * passkey. The server does not echo it; the dry-run preview replaces it, so a
 * logged invocation is not a leaked credential.
 */
const REDACTED_LINK = "<redacted: a download link can carry an indexer key>";

export const downloadsGrabCommand: CommandDefinition = {
  name: "downloads grab",
  summary:
    "Send a release to a configured client. Records a send intent before the request leaves; the link is never printed. Pass --decision: with acquisition.require_approval on, a grab without an approved decision is refused.",
  mutates: true,
  endpoint: "POST /api/acquisition/grab",
  args: [
    {
      name: "--release-id",
      required: false,
      type: "string",
      description: "the release's stable id; required with --link",
    },
    {
      name: "--title",
      required: true,
      type: "string",
      description: "release title; also the search term when resolving a candidate",
    },
    {
      name: "--link",
      required: false,
      type: "string",
      description:
        "the indexer's download URL; redacted in a dry run and never echoed. Omit it and pass --indexer + --guid to let the server fetch the link",
    },
    {
      name: "--protocol",
      required: false,
      type: "string",
      description: "torrent or usenet; required with --link, resolved from the indexer otherwise",
    },
    {
      name: "--indexer",
      required: false,
      type: "string",
      description: "resolve the candidate through this indexer instead of sending a link",
    },
    {
      name: "--guid",
      required: false,
      type: "string",
      description: "the release's guid on that indexer; pairs with --indexer",
    },
    {
      name: "--client-id",
      required: false,
      type: "string",
      description: "try this configured client first",
    },
    { name: "--size", required: false, type: "number", description: "size in bytes, when known" },
    {
      name: "--decision",
      required: false,
      type: "number",
      description: "the recorded grab decision to link; enables automatic import",
    },
    {
      name: "--approve",
      required: false,
      type: "boolean",
      description:
        "record an approved manual decision for the candidate before sending, so it imports automatically; pairs with --indexer/--guid",
    },
    {
      name: "--media-type",
      required: false,
      type: "string",
      description: "movie, tv or music; helps --approve file a text-search result",
    },
  ],
  example:
    'freebootarr downloads grab --release-id rel-1 --title "Album" --link <url> --protocol torrent --json',
  async run({ client, dryRun }, args) {
    const releaseId = args.string("--release-id");
    const title = args.string("--title") ?? "";
    const link = args.string("--link");
    const protocol = args.string("--protocol");
    const indexerId = args.string("--indexer");
    const guid = args.string("--guid");
    const clientId = args.string("--client-id");
    const sizeBytes = args.number("--size");
    const decisionId = args.number("--decision");
    const approve = args.boolean("--approve") === true;
    const mediaType = args.string("--media-type");
    if (approve && decisionId !== undefined) {
      throw new UsageError("--approve and --decision are mutually exclusive");
    }
    if (approve && link !== undefined) {
      throw new UsageError("--approve needs --indexer and --guid so the server can judge the release");
    }

    // Two shapes, exactly one per call: a release the caller holds, or a
    // candidate reference the server resolves. The server refuses both at once,
    // so the CLI refuses before it sends.
    const hasLink = link !== undefined;
    const hasCandidate = indexerId !== undefined || guid !== undefined;
    if (hasLink === hasCandidate) {
      throw new UsageError(
        "downloads grab needs either --link (with --release-id and --protocol) or --indexer + --guid",
      );
    }

    let body: Record<string, unknown>;
    if (hasCandidate) {
      if (indexerId === undefined || guid === undefined) {
        throw new UsageError("--indexer and --guid go together");
      }
      body = { candidate: { indexerId, guid: dryRun ? REDACTED_LINK : guid, title } };
    } else {
      if (releaseId === undefined || protocol === undefined) {
        throw new UsageError("--link needs --release-id and --protocol");
      }
      body = {
        release: {
          id: releaseId,
          title,
          link: dryRun ? REDACTED_LINK : link,
          protocol,
          ...(sizeBytes === undefined ? {} : { sizeBytes }),
        },
      };
    }
    if (clientId !== undefined) body.clientId = clientId;
    if (decisionId !== undefined) body.decisionId = decisionId;
    if (approve) body.approve = true;
    if (mediaType !== undefined) body.mediaType = mediaType;

    const payload = await client.request<AcquisitionGrabResponse>("POST", "/api/acquisition/grab", {
      body,
    });

    return {
      data: payload,
      table: keyValues([
        ["id", payload.grab.id],
        ["release", payload.grab.releaseId],
        ["state", payload.grab.state],
        ["client", payload.grab.clientId ?? ""],
        ["attempts", payload.grab.attempts],
      ]),
      quiet: [payload.grab.id],
    };
  },
};

export const downloadsClientsCommand: CommandDefinition = {
  name: "downloads clients",
  summary: "List the configured download clients and why an unavailable one cannot be used.",
  mutates: false,
  endpoint: "GET /api/acquisition/clients",
  args: [],
  example: "freebootarr downloads clients --json",
  async run({ client }) {
    const payload = await client.get<AcquisitionClientsResponse>("/api/acquisition/clients");
    return {
      data: payload,
      table: {
        columns: ["id", "implementation", "name", "available"],
        rows: payload.clients.map((entry) => [
          entry.id,
          entry.implementation,
          entry.name,
          entry.available ? "yes" : "no",
        ]),
      },
      quiet: payload.clients.map((entry) => entry.id),
    };
  },
};

/**
 * Media folders: the same plan and apply routes the Settings card uses.
 *
 * Apply is a dry run unless `--apply` is passed, matching the server's default
 * and every other file-changing command.
 */
export const downloadsFoldersCommand: CommandDefinition = {
  name: "downloads folders",
  summary: "Plan the media folders (movies, tv, music) for one download client.",
  mutates: false,
  endpoint: "GET /api/providers/:id/folders",
  args: [
    {
      name: "id",
      required: true,
      type: "string",
      positional: true,
      description: "download-client provider id",
    },
  ],
  example: "freebootarr downloads folders qbt-1 --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.get<DownloadFolderPlanResponse>(
      `/api/providers/${encodeURIComponent(id)}/folders`,
    );
    return {
      data: payload,
      text: `${payload.name}: ${payload.folders.length} media folders (${payload.mode})`,
      table: {
        columns: ["media", "folder", "path", "state", "local", "local exists"],
        rows: payload.folders.map((folder) => [
          folder.mediaType,
          folder.category,
          folder.path ?? "",
          folder.state,
          folder.localPath ?? "",
          folder.localExists,
        ]),
      },
      quiet: payload.folders.map((folder) => folder.category),
    };
  },
};

export const downloadsApplyFoldersCommand: CommandDefinition = {
  name: "downloads apply-folders",
  summary:
    "Create the missing media folders for one download client. Dry run by default; --apply creates them, --repair also gives a pathless category its folder.",
  mutates: true,
  endpoint: "POST /api/providers/:id/folders",
  args: [
    {
      name: "id",
      required: true,
      type: "string",
      positional: true,
      description: "download-client provider id",
    },
    {
      name: "--apply",
      required: false,
      type: "boolean",
      description: "create the missing folders; without it the server previews",
    },
    {
      name: "--repair",
      required: false,
      type: "boolean",
      description: "also give an existing category without a folder its canonical path",
    },
    { name: "--dry-run", required: false, type: "boolean", description: "preview only; the default" },
  ],
  example: "freebootarr downloads apply-folders qbt-1 --apply --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.request<DownloadFolderApplyResponse>(
      "POST",
      `/api/providers/${encodeURIComponent(id)}/folders`,
      {
        body: {
          dryRun: args.boolean("--apply") !== true,
          repair: args.boolean("--repair"),
        },
      },
    );
    const touched = payload.folders.filter(
      (folder) =>
        folder.clientAction === "created" ||
        folder.clientAction === "repaired" ||
        folder.localAction === "created",
    );
    return {
      data: payload,
      text:
        `${payload.dryRun ? "dry run: " : "applied: "}` +
        `${payload.created} created, ${payload.repaired} repaired, ` +
        `${payload.localCreated} local folders, ${payload.failed} failed`,
      table: {
        columns: ["media", "folder", "path", "client", "local", "detail"],
        rows: payload.folders.map((folder) => [
          folder.mediaType,
          folder.category,
          folder.path ?? "",
          folder.clientAction,
          folder.localAction,
          folder.clientDetail ?? folder.localDetail ?? "",
        ]),
      },
      quiet: touched.map((folder) => folder.category),
    };
  },
};
