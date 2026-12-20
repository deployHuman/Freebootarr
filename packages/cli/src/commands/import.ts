/**
 * Import: plan first, place only when asked.
 *
 * Both commands post the same body; the route decides. `import plan` targets
 * `POST /api/import/plan`, which cannot place anything, so it is read-only and
 * takes no `--dry-run`. `import apply` targets `POST /api/import` with
 * `apply: true`, and is the mutating command: `--dry-run` shows the request and
 * sends nothing, which also means no plan is fetched.
 *
 * The roots are optional flags: when the operator pins both in settings the
 * route uses those and refuses a body that names different ones, and when
 * neither is pinned the route requires the body to name both. Containment is
 * the engine's check against the roots it ended up with; the CLI resolves no
 * path and approves no target.
 *
 * `--target <file>=<library path>` is the naming policy as a flag, and the
 * engine still refuses anything that leaves the library root. A target for a
 * file that `--file` did not list is a usage error rather than a request the
 * server would silently ignore.
 *
 * `--client <provider id>` names the download client whose path namespace the
 * files were reported in. The server resolves them through that provider's
 * `pathMappings` before planning; without it the paths are the importer's own.
 *
 * An apply is a success only when every placed file has a library row. The
 * route answers 409 when it does not, which the shared error mapping already
 * turns into exit 1; `assertAppliedAndRecorded` exists so an older server that
 * still answers 200 with `library:unavailable` cannot be printed as success.
 * Nothing here deletes a file.
 */

import type { ArgSpec, CommandDefinition, ParsedArgs } from "../command.js";
import type {
  HeldReportResponse,
  HeldSweepResponse,
  ImportResultResponse,
} from "../api-types.js";
import { CliError, UsageError } from "../errors.js";

const PLAN_PATH = "/api/import/plan";
const APPLY_PATH = "/api/import";
const HELD_PATH = "/api/import/held";
const SWEEP_PATH = "/api/import/held/sweep";

/** The one argument the `.held` routes need: which library to look at. */
const HELD_ARGS: readonly ArgSpec[] = [
  {
    name: "--library-root",
    required: true,
    type: "string",
    description: "the library whose .held directory to inspect",
  },
];

const IMPORT_ARGS: readonly ArgSpec[] = [
  {
    name: "--file",
    required: true,
    type: "string",
    repeatable: true,
    description: "file name relative to the download root; repeat once per file",
  },
  {
    name: "--target",
    required: false,
    type: "string",
    repeatable: true,
    description: "<file>=<path under the library root>; repeat per file; defaults to the file's name",
  },
  {
    name: "--download-root",
    required: false,
    type: "string",
    target: "downloadRoot",
    description: "absolute download root; omit when the server has one configured",
  },
  {
    name: "--library-root",
    required: false,
    type: "string",
    target: "libraryRoot",
    description: "absolute library root; omit when the server has one configured",
  },
  {
    name: "--decision",
    required: false,
    type: "number",
    target: "decisionId",
    description: "id of the approved decision that authorises the placement, for the library row",
  },
  {
    name: "--client",
    required: false,
    type: "string",
    target: "clientId",
    description:
      "download-client provider id whose path namespace the files are reported in; its pathMappings are applied before planning",
  },
];

function importBody(args: ParsedArgs, apply: boolean): Record<string, unknown> {
  // Config owns the roots when the operator pinned both; the request names them
  // only for a deployment that has not. Sending a different one is a 400 from
  // the route, which is the right answer to a caller choosing its own root.
  const downloadRoot = args.string("--download-root");
  const libraryRoot = args.string("--library-root");
  const files = args.strings("--file");
  if (files.length === 0) throw new UsageError("at least one --file is required");

  const targets = new Map<string, string>();
  for (const pair of args.strings("--target")) {
    // Split at the first `=` only: a path may legitimately contain one.
    const equals = pair.indexOf("=");
    if (equals <= 0 || equals === pair.length - 1) {
      throw new UsageError("--target expects <file>=<library path>");
    }
    const from = pair.slice(0, equals);
    if (targets.has(from)) {
      throw new UsageError(`--target for "${from}" is given more than once`);
    }
    targets.set(from, pair.slice(equals + 1));
  }

  const listed = new Set(files);
  for (const from of targets.keys()) {
    if (!listed.has(from)) {
      throw new UsageError(`--target "${from}" does not match any --file`);
    }
  }

  const decision = args.number("--decision");
  if (decision !== undefined && decision < 1) {
    throw new UsageError("--decision must be a positive integer");
  }
  const client = args.string("--client");
  const placeOnly = apply && args.boolean("--place-only");
  const planToken = apply ? args.string("--plan-token") : undefined;
  if (placeOnly && decision !== undefined) {
    throw new UsageError("--place-only cannot be combined with --decision");
  }

  return {
    ...(downloadRoot === undefined ? {} : { downloadRoot }),
    ...(libraryRoot === undefined ? {} : { libraryRoot }),
    files: files.map((relativeName) => ({
      relativeName,
      ...(targets.has(relativeName) ? { target: targets.get(relativeName) } : {}),
    })),
    ...(decision === undefined ? {} : { decisionId: decision }),
    ...(client === undefined ? {} : { clientId: client }),
    ...(apply ? { apply: true } : {}),
    ...(placeOnly ? { placeOnly: true } : {}),
    ...(planToken === undefined ? {} : { planToken }),
  };
}

/** Plan steps and refusals in one table; a refusal is an answer, not a failure. */
function planRows(payload: ImportResultResponse): (readonly unknown[])[] {
  const rows: (readonly unknown[])[] = payload.plan.steps.map((step) => [
    step.kind,
    step.from,
    step.to,
    step.because,
  ]);
  for (const refusal of payload.plan.refusals) {
    rows.push(["refused", refusal.path, "", `${refusal.code}: ${refusal.message}`]);
  }
  return rows;
}

function applyRows(payload: ImportResultResponse): (readonly unknown[])[] {
  const rows: (readonly unknown[])[] = payload.placed.map((placement) => [
    // "placed" and "was already there" are different answers; the route says
    // which, and a table that called both placed would hide a no-op re-import.
    placement.adopted === true ? "adopted" : "placed",
    "",
    placement.path,
    `${placement.how}, ${placement.bytes} bytes`,
  ]);
  for (const refusal of payload.refused) {
    rows.push(["refused", refusal.path, "", `${refusal.code}: ${refusal.message}`]);
  }
  const recorded =
    payload.recording.status === "recorded"
      ? (payload.recording.entries ?? []).map((entry) => String(entry.id)).join(", ")
      : (payload.recording.reason ?? "");
  rows.push([`library:${payload.recording.status}`, "", "", recorded]);
  if (payload.importId) {
    rows.push([`import:${payload.importState ?? "unknown"}`, "", "", payload.importId]);
  }
  return rows;
}

/**
 * A 2xx apply must never be printed as success when the evidence is missing.
 *
 * The server answers 409 for exactly this case, so this guard is the second
 * line: an older server, or a recorder that reports `recorded` while covering
 * fewer paths than it was handed, must still produce a non-zero exit. The
 * alternative is the failure Sonarr shipped — files moved, no library rows,
 * command reported successful (Sonarr/Sonarr#9385, #8900, #8647).
 */
function assertAppliedAndRecorded(payload: ImportResultResponse): void {
  if (!payload.applied || payload.dryRun) return;

  if (payload.placed.length === 0) {
    // An apply that placed nothing did not do what it was asked, whether the
    // plan refused every file or produced no committable step at all.
    const reasons = [...new Set(payload.refused.map((refusal) => refusal.code))].join(", ");
    throw new CliError(
      reasons.length === 0
        ? "nothing was placed: the plan produced no committable step"
        : `nothing was placed: ${reasons}`,
    );
  }

  if (payload.recording.status !== "recorded") {
    const why = payload.recording.reason === undefined ? "" : `: ${payload.recording.reason}`;
    throw new CliError(
      `the server placed ${payload.placed.length} file(s) but recorded no library row ` +
        `(library:${payload.recording.status}${why})`,
    );
  }

  const recorded = new Set((payload.recording.entries ?? []).map((entry) => entry.path));
  const missing = payload.placed.filter((placement) => !recorded.has(placement.path));
  if (missing.length > 0) {
    throw new CliError(
      `the server placed ${missing.length} file(s) with no library row: ` +
        missing.map((placement) => placement.path).join(", "),
    );
  }
}

const COLUMNS = ["kind", "from", "to", "detail"] as const;

export const importPlanCommand: CommandDefinition = {
  name: "import plan",
  summary: "Plan an import without placing anything; prints every step and refusal.",
  mutates: false,
  endpoint: `POST ${PLAN_PATH}`,
  args: IMPORT_ARGS,
  example:
    "freebootarr import plan --file Show.S01E01.mkv --download-root /downloads --library-root /library",
  async run({ client }, args) {
    const payload = await client.request<ImportResultResponse>("POST", PLAN_PATH, {
      body: importBody(args, false),
    });
    return {
      data: payload,
      table: { columns: COLUMNS, rows: planRows(payload) },
      quiet: payload.plan.steps.map((step) => step.to),
    };
  },
};

export const importApplyCommand: CommandDefinition = {
  name: "import apply",
  summary:
    "Place the planned files and record the library rows; --dry-run prints the request and places nothing.",
  mutates: true,
  endpoint: `POST ${APPLY_PATH}`,
  args: [
    ...IMPORT_ARGS,
    { name: "--place-only", required: false, type: "boolean", description: "place without writing library rows" },
    { name: "--plan-token", required: false, type: "string", description: "require this reviewed import plan" },
  ],
  example:
    "freebootarr import apply --file Show.S01E01.mkv --download-root /downloads --library-root /library --decision 42",
  async run({ client }, args) {
    const payload = await client.request<ImportResultResponse>("POST", APPLY_PATH, {
      body: importBody(args, true),
    });
    assertAppliedAndRecorded(payload);
    return {
      data: payload,
      table: { columns: COLUMNS, rows: applyRows(payload) },
      // What `--quiet` prints: the paths that are now in the library.
      quiet: payload.placed.map((placement) => placement.path),
    };
  },
};

/**
 * What a replacement left behind.
 *
 * A hold is the copy an upgrade displaced into `<libraryRoot>/.held/`. Until
 * these two commands existed, the only thing that pruned them was the import
 * poll job, so an operator could not see what was held or ask what a sweep would
 * remove. Both commands report the engine's own classification — `only-copy` is
 * never pruned, `0` days disables the sweep — and neither re-decides it.
 */
export const importHeldCommand: CommandDefinition = {
  name: "import held",
  summary: "List the copies a replacement moved into .held, with the retention it is kept under.",
  mutates: false,
  endpoint: `GET ${HELD_PATH}`,
  args: HELD_ARGS,
  example: "freebootarr import held --library-root /library --json",
  async run({ client }, args) {
    const libraryRoot = args.string("--library-root");
    const payload = await client.request<HeldReportResponse>("GET", HELD_PATH, {
      query: { libraryRoot },
    });
    return {
      data: payload,
      table: {
        columns: ["path", "bytes", "held since"],
        rows: payload.holds.map((hold) => [
          hold.path,
          String(hold.sizeBytes),
          new Date(hold.mtimeMs).toISOString(),
        ]),
      },
      quiet: payload.holds.map((hold) => hold.path),
    };
  },
};

export const importSweepCommand: CommandDefinition = {
  name: "import sweep",
  summary:
    "Prune holds past the retention window whose library file still exists; --dry-run prints the request and removes nothing.",
  mutates: true,
  endpoint: `POST ${SWEEP_PATH}`,
  args: HELD_ARGS,
  example: "freebootarr import sweep --library-root /library --json",
  async run({ client }, args) {
    const libraryRoot = args.string("--library-root");
    const payload = await client.request<HeldSweepResponse>("POST", SWEEP_PATH, {
      body: { libraryRoot, apply: true },
    });
    return {
      data: payload,
      table: {
        columns: ["outcome", "path", "reason"],
        rows: [
          ...payload.removed.map((entry) => ["removed", entry.path, entry.reason]),
          ...payload.kept.map((entry) => ["kept", entry.path, entry.reason]),
          ...payload.refused.map((entry) => ["refused", entry.path, entry.detail ?? entry.reason]),
        ],
      },
      // What `--quiet` prints: the holds that are now gone.
      quiet: payload.removed.map((entry) => entry.path),
    };
  },
};
