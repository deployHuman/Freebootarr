import type { CommandDefinition } from "../../command.js";
import type { ApiClient } from "../../client.js";
import type {
  LibraryAdoptResponse,
  LibraryScanDetailResponse,
  OrganisePlanResponse,
  TagRepairResponse,
  UndoPlanResponse,
} from "../../api-types.js";
import { UsageError } from "../../errors.js";
import { SCANS_PATH } from "./scan.js";

const ADOPT_PATH = "/api/library/adopt";

export const libraryAdoptCommand: CommandDefinition = {
  name: "library adopt",
  summary:
    "Write library rows for chosen scan items. Never moves or rewrites a file; a dry run is the default and --apply is required to write.",
  mutates: true,
  endpoint: `POST ${ADOPT_PATH}`,
  args: [
    { name: "--scan", required: true, type: "string", description: "the scan run id" },
    {
      name: "--item",
      required: false,
      type: "number",
      repeatable: true,
      description: "a scan item id to adopt; repeat per file",
    },
    {
      name: "--all-confirmed",
      required: false,
      type: "boolean",
      description: "adopt every confirmed item in the scan that the filters allow",
    },
    {
      name: "--confidence",
      required: false,
      type: "string",
      description: "with --all-confirmed: confirmed, possible or unmatched (default confirmed)",
    },
    { name: "--apply", required: false, type: "boolean", description: "write the rows" },
    {
      name: "--dry-run",
      required: false,
      type: "boolean",
      description: "validate and print the plan; this is the default",
    },
  ],
  example: "freebootarr library adopt --scan <scanId> --all-confirmed --apply --json",
  async run({ client }, args) {
    const scanId = args.string("--scan");
    if (scanId === undefined) throw new UsageError("--scan is required");
    let items = args.strings("--item").map((value) => {
      const number = Number(value);
      if (!Number.isInteger(number) || number < 1) throw new UsageError("--item must be a scan item id");
      return number;
    });
    if (items.length === 0 && args.boolean("--all-confirmed")) {
      // The same paged read organise uses. This command had its own copy, which
      // asked for a hundred thousand in one request and silently received the
      // server's first page — so `--all-confirmed` adopted a thousand of them.
      items = await selectedScanItems(
        client,
        scanId,
        [],
        true,
        args.string("--confidence") ?? "confirmed",
      );
    }
    if (items.length === 0) {
      throw new UsageError("name --item at least once, or --all-confirmed");
    }
    const result = await client.request<LibraryAdoptResponse>("POST", ADOPT_PATH, {
      body: { scanId, items, dryRun: args.boolean("--apply") !== true },
    });
    return {
      data: result,
      text:
        `${result.dryRun ? "dry run: " : ""}` +
        `${result.counts.adopted} adopted, ${result.counts.wouldAdopt} would adopt, ` +
        `${result.counts.alreadyOwned} already owned, ${result.counts.refused} refused`,
      table: {
        columns: ["item", "path", "action", "subject", "code"],
        rows: result.items.map((item) => [
          item.itemId,
          item.path,
          item.action,
          item.proposed?.subjectName ?? item.entry?.subjectName ?? "",
          item.code ?? "",
        ]),
      },
      quiet: result.items
        .filter((item) => item.entry !== null)
        .map((item) => String(item.entry?.id)),
    };
  },
};

const ORGANISE_PATH = "/api/library/organise";

/**
 * Every item id one scan holds at a confidence — not the first page of them.
 *
 * The preview route clamps a page to the server's own maximum, so asking for
 * "all" in one request answers a thousand and says nothing about the rest. A
 * real collection is tens of thousands of files, and `--all-confirmed` that
 * silently takes a thousand of them is worse than one that refuses: the run
 * reports success and a thousand files move.
 *
 * The page size is read from each answer rather than assumed, so this cannot
 * drift from the cap the server applies. Progress is guaranteed — the offset
 * advances by at least one — so the loop needs no iteration bound.
 */
async function allScanItemIds(
  client: ApiClient,
  scanId: string,
  confidence: string | undefined,
): Promise<number[]> {
  const ids: number[] = [];
  let offset = 0;
  for (;;) {
    const detail = await client.get<LibraryScanDetailResponse>(
      `${SCANS_PATH}/${encodeURIComponent(scanId)}`,
      { confidence: confidence ?? "confirmed", offset },
    );
    for (const item of detail.items) ids.push(item.id);
    const { limit, returned } = detail.page;
    if (returned < limit || limit <= 0) return ids;
    offset += limit;
  }
}

/**
 * The item count one tag-repair request accepts.
 *
 * Mirrors the route's own bound (`import.bulkTargetLimit`, default 100). It is
 * repeated here because the CLI may not import core — the two are kept equal by
 * the wire contract test rather than by a shared constant, which is the price
 * of the layering rule.
 */
const TAG_REPAIR_BATCH = 100;

/** One answer from several: the counts add, the item rows concatenate. */
function mergeTagRepair(pieces: readonly TagRepairResponse[]): TagRepairResponse {
  const first = pieces[0];
  if (first === undefined) throw new UsageError("no tag repair was requested");
  const counts = { planned: 0, written: 0, skipped: 0, refused: 0, failed: 0 };
  const items: TagRepairResponse["items"] = [];
  for (const piece of pieces) {
    counts.planned += piece.counts.planned;
    counts.written += piece.counts.written;
    counts.skipped += piece.counts.skipped;
    counts.refused += piece.counts.refused;
    counts.failed += piece.counts.failed;
    items.push(...piece.items);
  }
  return { ...first, items, counts };
}

/**
 * Ids cut into requests the server will accept.
 *
 * Two independent limits make one large body wrong: a preview page is clamped
 * to the server's own maximum, and the item list reaches SQLite as one bound
 * parameter per id — past roughly thirty thousand, the statement itself is
 * refused. Both are properties of the server, not of a scan, so the CLI submits
 * what the server will take and merges the answers.
 *
 * The size is the server's own bulk bound, read from `commands --json`'s
 * neighbours rather than guessed: `import.bulkTargetLimit` is the number the
 * tag-repair route refuses above, so a chunk at that size is accepted by every
 * route that takes a list.
 */
async function inBatches<T>(
  items: readonly number[],
  size: number,
  work: (batch: readonly number[]) => Promise<T>,
): Promise<T[]> {
  const width = Math.max(1, Math.floor(size));
  const out: T[] = [];
  for (let offset = 0; offset < items.length; offset += width) {
    out.push(await work(items.slice(offset, offset + width)));
  }
  return out;
}

async function selectedScanItems(
  client: ApiClient,
  scanId: string,
  explicit: readonly number[],
  allConfirmed: boolean,
  confidence: string | undefined,
): Promise<number[]> {
  if (explicit.length > 0) return [...explicit];
  if (!allConfirmed) return [];
  return allScanItemIds(client, scanId, confidence);
}

export const libraryOrganiseCommand: CommandDefinition = {
  name: "library organise",
  summary:
    "Move confirmed scan items into the naming template. A seen plan and an explicit --apply are required; a conflicting target is held, never overwritten.",
  mutates: true,
  endpoint: `POST ${ORGANISE_PATH}`,
  args: [
    { name: "--scan", required: true, type: "string", description: "the scan run id" },
    {
      name: "--item",
      required: false,
      type: "number",
      repeatable: true,
      description: "a scan item id to organise; repeat per file",
    },
    {
      name: "--all-confirmed",
      required: false,
      type: "boolean",
      description: "organise every confirmed item in the scan",
    },
    {
      name: "--template",
      required: false,
      type: "string",
      description: "override the configured template for this run only",
    },
    {
      name: "--allow-bulk",
      required: false,
      type: "boolean",
      description: "the explicit yes for a plan over the bulk bounds",
    },
    { name: "--apply", required: false, type: "boolean", description: "execute the plan" },
    { name: "--dry-run", required: false, type: "boolean", description: "preview only; the default" },
  ],
  example: "freebootarr library organise --scan <scanId> --all-confirmed --json",
  async run({ client }, args) {
    const scanId = args.string("--scan");
    if (scanId === undefined) throw new UsageError("--scan is required");
    const explicit = args.strings("--item").map((value) => {
      const number = Number(value);
      if (!Number.isInteger(number) || number < 1) throw new UsageError("--item must be a scan item id");
      return number;
    });
    const items = await selectedScanItems(
      client,
      scanId,
      explicit,
      args.boolean("--all-confirmed"),
      "confirmed",
    );
    if (items.length === 0) {
      throw new UsageError("name --item at least once, or --all-confirmed");
    }
    const plan = await client.request<OrganisePlanResponse>("POST", ORGANISE_PATH, {
      body: {
        scanId,
        items,
        dryRun: args.boolean("--apply") !== true,
        ...(args.boolean("--allow-bulk") ? { allowBulk: true } : {}),
        ...(args.string("--template") === undefined ? {} : { template: args.string("--template") }),
      },
    });
    return {
      data: plan,
      text:
        `${plan.dryRun ? "dry run: " : "applied: "}` +
        `${plan.counts.moves} moves, ${plan.counts.holds} holds, ` +
        `${plan.counts.skipped} skipped, ${plan.counts.refused} refused` +
        (plan.runId === null ? "" : `; undo with: library undo --run ${plan.runId}`),
      table: {
        columns: ["item", "from", "to", "outcome", "reason"],
        rows: plan.steps.map((step) => [step.itemId, step.from, step.to, step.outcome, step.reason]),
      },
      quiet: plan.runId === null ? plan.steps.map((step) => String(step.itemId)) : [plan.runId],
    };
  },
};

export const libraryUndoCommand: CommandDefinition = {
  name: "library undo",
  summary:
    "Reverse an organise run from its journal. Dry run by default; --apply restores the paths (and any held conflict).",
  mutates: true,
  endpoint: "POST /api/library/organise/:runId/undo",
  args: [
    { name: "--run", required: true, type: "string", description: "the organise run id" },
    { name: "--apply", required: false, type: "boolean", description: "perform the undo" },
    { name: "--dry-run", required: false, type: "boolean", description: "preview only; the default" },
  ],
  example: "freebootarr library undo --run <runId> --apply --json",
  async run({ client }, args) {
    const runId = args.string("--run");
    if (runId === undefined) throw new UsageError("--run is required");
    const plan = await client.request<UndoPlanResponse>(
      "POST",
      `${ORGANISE_PATH}/${encodeURIComponent(runId)}/undo`,
      { body: { dryRun: args.boolean("--apply") !== true } },
    );
    const planned = plan.steps.filter((step) => step.outcome === "planned").length;
    return {
      data: plan,
      text:
        `${plan.dryRun ? `dry run: ${planned} planned, ` : `undone: ${plan.counts.undone} moves, `}` +
        `${plan.counts.refused} refused`,
      table: {
        columns: ["move", "from", "to", "outcome"],
        rows: plan.steps.map((step) => [step.moveId, step.from, step.to, step.outcome]),
      },
      quiet: [plan.runId],
    };
  },
};


const TAG_REPAIR_PATH = "/api/library/tag-repair";

export const libraryTagRepairCommand: CommandDefinition = {
  name: "library tag-repair",
  summary:
    "Preview or rewrite the tags a confirmed music item's scan template disagrees with. Off unless music.write_tags is on; --apply needs the switch and a backup is taken first.",
  mutates: true,
  endpoint: `POST ${TAG_REPAIR_PATH}`,
  args: [
    { name: "--scan", required: true, type: "string", description: "the scan run id" },
    {
      name: "--item",
      required: false,
      type: "number",
      repeatable: true,
      description: "a scan item id to repair; repeat per file",
    },
    {
      name: "--all-confirmed",
      required: false,
      type: "boolean",
      description: "preview or repair every confirmed item in the scan",
    },
    { name: "--apply", required: false, type: "boolean", description: "write the fields (needs music.write_tags)" },
    { name: "--dry-run", required: false, type: "boolean", description: "preview only; the default" },
  ],
  example: "freebootarr library tag-repair --scan <scanId> --all-confirmed --json",
  async run({ client }, args) {
    const scanId = args.string("--scan");
    if (scanId === undefined) throw new UsageError("--scan is required");
    const explicit = args.strings("--item").map((value) => {
      const number = Number(value);
      if (!Number.isInteger(number) || number < 1) throw new UsageError("--item must be a scan item id");
      return number;
    });
    const items = await selectedScanItems(
      client,
      scanId,
      explicit,
      args.boolean("--all-confirmed"),
      "confirmed",
    );
    if (items.length === 0) {
      throw new UsageError("name --item at least once, or --all-confirmed");
    }
    const apply = args.boolean("--apply") === true;
    // The route refuses more than `import.bulk_target_limit` items in one call,
    // and refuses it before the dry-run branch — so asking for "every confirmed
    // item" of a real scan used to fail with nothing done. One request per
    // batch, merged below, is what the route actually accepts.
    const pieces = await inBatches(items, TAG_REPAIR_BATCH, (batch) =>
      client.request<TagRepairResponse>("POST", TAG_REPAIR_PATH, {
        body: { scanId, items: batch, dryRun: !apply, ...(apply ? { confirm: true } : {}) },
      }),
    );
    const result = pieces.length === 1 ? (pieces[0] as TagRepairResponse) : mergeTagRepair(pieces);
    return {
      data: result,
      text:
        `${result.dryRun ? "dry run: " : "applied: "}` +
        `${result.counts.planned} planned, ${result.counts.written} written, ` +
        `${result.counts.skipped} skipped, ${result.counts.refused} refused, ` +
        `${result.counts.failed} failed` +
        (result.dryRun ? "" : `; backups under .held/tag-repair`),
      table: {
        columns: ["item", "path", "action", "outcome", "changes", "backup"],
        rows: result.items.map((item) => [
          item.itemId,
          item.path,
          item.action,
          item.outcome,
          item.changes.map((change) => `${change.field}: ${change.before ?? "(absent)"} -> ${change.after}`).join("; "),
          item.backupPath ?? "",
        ]),
      },
      quiet: result.items.filter((item) => item.outcome === "written").map((item) => String(item.itemId)),
    };
  },
};
