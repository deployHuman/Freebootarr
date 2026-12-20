import type { CommandDefinition } from "../../command.js";
import type {
  LibraryBackfillReportView,
  LibraryMetadataCandidateView,
  LibraryReviewResponse,
  LibraryReviewSearchResponse,
} from "../../api-types.js";
import { requirePositional } from "../helpers.js";

const REVIEW_PATH = "/api/library/review";

export const libraryReviewCommand: CommandDefinition = {
  name: "library review",
  summary: "List metadata candidates waiting for a person to accept, reject or never-suggest them.",
  mutates: false,
  endpoint: `GET ${REVIEW_PATH}`,
  args: [
    {
      name: "--state",
      required: false,
      type: "string",
      description: "pending, accepted, rejected or never",
    },
    { name: "--media-type", required: false, type: "string", description: "tv, movie or music" },
    { name: "--query", required: false, type: "string", description: "candidate or subject text" },
    { name: "--limit", required: false, type: "number", description: "page size" },
    { name: "--offset", required: false, type: "number", description: "page offset" },
  ],
  example: "freebootarr library review --state pending --json",
  async run({ client }, args) {
    const payload = await client.get<LibraryReviewResponse>(REVIEW_PATH, {
      state: args.string("--state"),
      mediaType: args.string("--media-type"),
      q: args.string("--query"),
      limit: args.number("--limit"),
      offset: args.number("--offset"),
    });
    return {
      data: payload,
      table: {
        columns: ["id", "subject", "candidate", "provider", "score", "state"],
        rows: payload.candidates.map((candidate) => [
          candidate.id,
          candidate.subjectName,
          candidate.name,
          `${candidate.provider}:${candidate.providerId}`,
          candidate.score ?? "",
          candidate.state,
        ]),
      },
      quiet: payload.candidates.map((candidate) => String(candidate.id)),
    };
  },
};

function reviewDecideCommand(
  action: "accept" | "reject" | "never",
  summary: string,
): CommandDefinition {
  return {
    name: `library review ${action}`,
    summary,
    mutates: true,
    endpoint: `POST ${REVIEW_PATH}/:id/${action}`,
    args: [
      { name: "id", required: true, type: "string", positional: true, description: "candidate id" },
      { name: "--reason", required: false, type: "string", description: "why it was decided" },
      { name: "--dry-run", required: false, type: "boolean", description: "preview; write nothing" },
    ],
    example: `freebootarr library review ${action} 12 --json`,
    async run({ client }, args) {
      const id = requirePositional(args, 0, "id");
      const payload = await client.request<{ candidate: LibraryMetadataCandidateView; dryRun?: boolean }>(
        "POST",
        `${REVIEW_PATH}/${encodeURIComponent(id)}/${action}`,
        {
          body: {
            ...(args.string("--reason") === undefined ? {} : { reason: args.string("--reason") }),
            dryRun: args.boolean("--dry-run"),
          },
        },
      );
      return {
        data: payload,
        text:
          `${payload.dryRun === true ? "dry run: " : ""}` +
          `candidate ${payload.candidate.id} → ${payload.candidate.state}`,
        quiet: [String(payload.candidate.id)],
      };
    },
  };
}

export const libraryReviewSearchCommand: CommandDefinition = {
  name: "library review search",
  summary: "Re-query the metadata provider for a review candidate and store fresh pending matches.",
  mutates: true,
  endpoint: `POST ${REVIEW_PATH}/:id/search`,
  args: [
    { name: "id", required: true, type: "string", positional: true, description: "candidate id" },
    { name: "--query", required: false, type: "string", description: "search text; defaults to the candidate name" },
    { name: "--year", required: false, type: "number", description: "release year filter" },
    { name: "--dry-run", required: false, type: "boolean", description: "show matches; write nothing" },
  ],
  example: "freebootarr library review search 12 --query \"The Matrix\" --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.request<LibraryReviewSearchResponse>(
      "POST",
      `${REVIEW_PATH}/${encodeURIComponent(id)}/search`,
      {
        body: {
          ...(args.string("--query") === undefined ? {} : { query: args.string("--query") }),
          ...(args.number("--year") === undefined ? {} : { year: args.number("--year") }),
          dryRun: args.boolean("--dry-run"),
        },
      },
    );
    return {
      data: payload,
      text:
        `${payload.dryRun ? "dry run: " : ""}` +
        `found ${payload.found}, wrote ${payload.written}` +
        (payload.warnings.length === 0 ? "" : ` · ${payload.warnings.join("; ")}`),
      quiet: [String(payload.candidate.id)],
    };
  },
};

export const libraryReviewAcceptCommand = reviewDecideCommand(
  "accept",
  "Accept a metadata candidate. The candidate is recorded; metadata is not rewritten in this group.",
);
export const libraryReviewRejectCommand = reviewDecideCommand(
  "reject",
  "Reject a metadata candidate; a later refresh may propose it again only as a new pending candidate.",
);
export const libraryReviewNeverCommand = reviewDecideCommand(
  "never",
  "Never suggest this metadata candidate again. The subject policy is a separate decision.",
);

export const libraryBackfillCommand: CommandDefinition = {
  name: "library backfill",
  summary:
    "Turn tracking=all policies into missing wanted items, bounded and dry-run by default; --apply creates them and records the run.",
  mutates: true,
  endpoint: "POST /api/library/backfill",
  args: [
    {
      name: "--media-type",
      required: false,
      type: "string",
      description: "limit the backfill to music, movie or tv",
    },
    {
      name: "--key",
      required: false,
      type: "string",
      repeatable: true,
      description: "catalog key to include; repeat to name several (default: every matching policy)",
    },
    { name: "--limit", required: false, type: "number", description: "most policies to inspect" },
    { name: "--offset", required: false, type: "number", description: "skip this many matching policies; use with --limit" },
    { name: "--apply", required: false, type: "boolean", description: "create the wanted items and record the run" },
    { name: "--dry-run", required: false, type: "boolean", description: "preview; write nothing (default)" },
  ],
  example: "freebootarr library backfill --limit 50 --apply --json",
  async run({ client }, args) {
    const keys = args.strings("--key");
    const report = await client.request<LibraryBackfillReportView>(
      "POST",
      "/api/library/backfill",
      {
        body: {
          dryRun: args.boolean("--apply") !== true,
          ...(args.string("--media-type") === undefined
            ? {}
            : { mediaType: args.string("--media-type") }),
          ...(keys.length === 0 ? {} : { catalogKeys: keys }),
          ...(args.number("--limit") === undefined ? {} : { limit: args.number("--limit") }),
          ...(args.number("--offset") === undefined ? {} : { offset: args.number("--offset") }),
        },
      },
    );
    const created = report.items.filter(
      (item) => item.action === "created" || item.action === "would-create",
    );
    return {
      data: report,
      table: {
        columns: ["catalogKey", "action", "reason"],
        rows: report.items.map((item) => [item.catalogKey, item.action, item.reason ?? ""]),
      },
      text:
        `${report.dryRun ? "dry run: " : ""}` +
        `${report.scanned} scanned · ${report.wouldCreate} would create · ` +
        `${report.created} created · ${report.skipped} skipped` +
        (report.complete
          ? ""
          : ` · stopped early: continue with --offset ${String(report.nextOffset ?? 0)}`),
      quiet: created.map((item) => item.catalogKey),
    };
  },
};
