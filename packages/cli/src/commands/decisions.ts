/**
 * The decision record. Rejections are rows, not log lines, so this group reads
 * and writes the same table the dashboard shows.
 *
 * `evaluate` posts to `/api/evaluate`; the server decides whether to record.
 * The CLI never writes a decision itself when `--record` is absent.
 */

import type { ArgSpec, CommandDefinition, ParsedArgs } from "../command.js";
import type {
  Decision,
  DecisionListResponse,
  DecisionResponse,
  EvaluationResponse,
} from "../api-types.js";
import { UsageError } from "../errors.js";
import { isRecord, keyValues, readJsonInput, requirePositional } from "./helpers.js";

function decisionRows(decision: Decision): (readonly [string, unknown])[] {
  return [
    ["id", decision.id],
    ["at", decision.at],
    ["mediaType", decision.mediaType],
    ["subjectKind", decision.subjectKind],
    ["subjectId", decision.subjectId],
    ["subjectName", decision.subjectName],
    ["action", decision.action],
    ["outcome", decision.outcome],
    ["gate", decision.gate],
    ["score", decision.score],
    ["quality", decision.quality],
    ["reasons", decision.reasons],
    ["components", decision.components],
    ["release", decision.release],
    ["runId", decision.runId],
  ];
}

/**
 * The four flags that describe the release a decision judged.
 *
 * They overlay the JSON body rather than replacing it: a body with a release
 * and a flag that disagrees resolves to the flag, because a flag is what the
 * caller typed last, and an unset flag never erases a field the body carried.
 * `--indexer-id` is required for the other three: `releaseIdentity` keys a
 * release by `indexerId:guid` when no hash exists, so a guid with no indexer is
 * a key that matches nothing.
 */
const RELEASE_ARGS: readonly ArgSpec[] = [
  {
    name: "--indexer-id",
    required: false,
    type: "string",
    description: "settings.release.indexerId; the indexer the release came from",
  },
  {
    name: "--guid",
    required: false,
    type: "string",
    description: "settings.release.guid; the indexer's own id for the release",
  },
  {
    name: "--info-hash",
    required: false,
    type: "string",
    description: "settings.release.infoHash; a torrent's info hash, the strongest identity tier",
  },
  {
    name: "--size-bytes",
    required: false,
    type: "number",
    description: "settings.release.sizeBytes; the size the indexer stated",
  },
];

function withReleaseFlags(body: unknown, args: ParsedArgs): unknown {
  const indexerId = args.string("--indexer-id");
  const guid = args.string("--guid");
  const infoHash = args.string("--info-hash");
  const sizeBytes = args.number("--size-bytes");
  if (indexerId === undefined && guid === undefined && infoHash === undefined && sizeBytes === undefined) {
    return body;
  }
  if (!isRecord(body)) throw new UsageError("a release flag needs the decision body to be an object");
  if (indexerId === undefined) {
    throw new UsageError("--indexer-id is required with --guid, --info-hash or --size-bytes");
  }
  if (sizeBytes !== undefined && (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0)) {
    throw new UsageError("--size-bytes must be a non-negative integer");
  }

  const existing = isRecord(body.release) ? body.release : {};
  return {
    ...body,
    release: {
      ...existing,
      indexerId,
      ...(guid === undefined ? {} : { guid }),
      ...(infoHash === undefined ? {} : { infoHash }),
      ...(sizeBytes === undefined ? {} : { sizeBytes }),
    },
  };
}

export const decisionsListCommand: CommandDefinition = {
  name: "decisions list",
  summary: "List decisions, including rejections, filtered by media, outcome, gate or reason.",
  mutates: false,
  endpoint: "GET /api/decisions",
  args: [
    { name: "--media-type", required: false, type: "string", target: "mediaType" },
    { name: "--outcome", required: false, type: "string" },
    { name: "--gate", required: false, type: "string", description: "the indexed primary gate" },
    { name: "--reason", required: false, type: "string", target: "reasonCode", description: "any reason" },
    { name: "--subject", required: false, type: "string", target: "subjectId" },
    { name: "--subject-kind", required: false, type: "string", target: "subjectKind" },
    { name: "--action", required: false, type: "string" },
    { name: "--run", required: false, type: "string", target: "runId" },
    {
      name: "--release-identity",
      required: false,
      type: "string",
      target: "releaseIdentity",
      description: "the ledger key a release is deduplicated by (info hash, or indexerId:guid)",
    },
    { name: "--since", required: false, type: "string" },
    { name: "--until", required: false, type: "string" },
    { name: "--limit", required: false, type: "number" },
    { name: "--offset", required: false, type: "number" },
  ],
  example: "freebootarr decisions list --media-type tv --outcome rejected --limit 5 --json",
  async run({ client }, args) {
    const query = {
      mediaType: args.string("--media-type"),
      outcome: args.string("--outcome"),
      gate: args.string("--gate"),
      reasonCode: args.string("--reason"),
      subjectId: args.string("--subject"),
      subjectKind: args.string("--subject-kind"),
      action: args.string("--action"),
      runId: args.string("--run"),
      releaseIdentity: args.string("--release-identity"),
      since: args.string("--since"),
      until: args.string("--until"),
      limit: args.number("--limit"),
      offset: args.number("--offset"),
    };
    const payload = await client.get<DecisionListResponse>("/api/decisions", query);
    return {
      data: payload,
      table: {
        columns: ["id", "at", "media", "subject", "outcome", "gate", "quality", "score", "identity"],
        rows: payload.decisions.map((decision) => [
          decision.id,
          decision.at,
          decision.mediaType,
          decision.subjectName || decision.subjectId,
          decision.outcome,
          decision.gate ?? "",
          decision.quality?.label ?? "",
          decision.score,
          decision.release?.identity ?? "",
        ]),
      },
      quiet: payload.decisions.map((decision) => String(decision.id)),
    };
  },
};

export const decisionsShowCommand: CommandDefinition = {
  name: "decisions show",
  summary: "Show one decision's reasons, components and quality provenance.",
  mutates: false,
  endpoint: "GET /api/decisions/:id",
  args: [
    {
      name: "id",
      required: true,
      type: "number",
      positional: true,
      description: "decision id",
    },
  ],
  example: "freebootarr decisions show 42 --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    if (!/^\d+$/.test(id)) throw new UsageError("<id> must be a positive integer");
    const payload = await client.get<DecisionResponse>(
      `/api/decisions/${encodeURIComponent(id)}`,
    );
    return {
      data: payload,
      table: keyValues(decisionRows(payload.decision)),
      quiet: [String(payload.decision.id)],
    };
  },
};

export const decisionsRecordCommand: CommandDefinition = {
  name: "decisions record",
  summary: "Record a decision from a JSON file or stdin; release flags overlay the body.",
  mutates: true,
  endpoint: "POST /api/decisions",
  args: [
    {
      name: "--file",
      required: false,
      type: "string",
      description: "JSON decision object; omit or use - to read stdin",
    },
    ...RELEASE_ARGS,
  ],
  example:
    "freebootarr decisions record --file decision.json --indexer-id my-tracker --info-hash 0f1e… --size-bytes 734003200 --json",
  async run(context, args) {
    const body = withReleaseFlags(await readJsonInput(context, args), args);
    const payload = await context.client.request<DecisionResponse>("POST", "/api/decisions", {
      body,
    });
    return {
      data: payload,
      table: keyValues(decisionRows(payload.decision)),
      quiet: [String(payload.decision.id)],
    };
  },
};

function parseWeights(raw: string | undefined): Record<string, number> | undefined {
  if (raw === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch {
    throw new UsageError("--weights must be a JSON object");
  }
  if (!isRecord(value)) throw new UsageError("--weights must be a JSON object");
  return value as Record<string, number>;
}

export const decisionsEvaluateCommand: CommandDefinition = {
  name: "decisions evaluate",
  summary: "Rate and validate a candidate; --record writes the resulting decision.",
  mutates: true,
  endpoint: "POST /api/evaluate",
  args: [
    {
      name: "--media-type",
      required: true,
      type: "string",
      target: "mediaType",
      description: "music, movie or tv",
    },
    {
      name: "--file",
      required: false,
      type: "string",
      description: "JSON candidate; omit or use - to read stdin",
    },
    { name: "--record", required: false, type: "boolean", description: "write the decision row" },
    { name: "--subject-kind", required: false, type: "string", target: "subjectKind" },
    { name: "--subject-id", required: false, type: "string", target: "subjectId" },
    { name: "--subject-name", required: false, type: "string", target: "subjectName" },
    { name: "--action", required: false, type: "string" },
    { name: "--run", required: false, type: "string", target: "runId" },
    {
      name: "--weights",
      required: false,
      type: "string",
      description: "JSON object of component weights used when recording",
    },
  ],
  example:
    "freebootarr decisions evaluate --media-type tv --file candidate.json --record --subject-kind episode --subject-id show-1 --json",
  async run(context, args) {
    const candidate = await readJsonInput(context, args);
    const body: Record<string, unknown> = {
      mediaType: args.string("--media-type"),
      candidate,
    };

    if (args.boolean("--record")) {
      const subjectKind = args.string("--subject-kind");
      const subjectId = args.string("--subject-id");
      if (subjectKind === undefined || subjectId === undefined) {
        throw new UsageError("--record requires --subject-kind and --subject-id");
      }
      body.record = true;
      body.subjectKind = subjectKind;
      body.subjectId = subjectId;

      const subjectName = args.string("--subject-name");
      const action = args.string("--action");
      const runId = args.string("--run");
      const weights = parseWeights(args.string("--weights"));
      if (subjectName !== undefined) body.subjectName = subjectName;
      if (action !== undefined) body.action = action;
      if (runId !== undefined) body.runId = runId;
      if (weights !== undefined) body.weights = weights;
    }

    const payload = await context.client.request<EvaluationResponse>("POST", "/api/evaluate", {
      body,
    });

    const rows: (readonly [string, unknown])[] = [
      ["rating.raterId", payload.rating.raterId],
      ["rating.label", payload.rating.label],
      ["rating.rank", payload.rating.rank],
      ["validation.outcome", payload.validation.outcome],
      ["validation.gate", payload.validation.gate],
      ["validation.reasons", payload.validation.reasons.length],
    ];
    if (payload.decision !== undefined) {
      rows.push(["decision.id", payload.decision.id], ["decision.score", payload.decision.score]);
    }

    return {
      data: payload,
      table: keyValues(rows),
      quiet: payload.decision === undefined ? [] : [String(payload.decision.id)],
    };
  },
};
