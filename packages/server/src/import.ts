/**
 * Import routes: plan, then place.
 *
 * The engine (`packages/core/src/import/`) was complete and unreachable: these
 * two routes are the way in. `POST /api/import/plan` is the cautious caller's
 * route and can only plan. `POST /api/import` is the mutating one, and it still
 * plans unless the body says `apply: true` — a stray curl must not move a
 * library, so rule 4's dry-run default holds on both paths, not just the safe
 * one.
 *
 * Containment is the engine's, not this module's. The planner resolves every
 * source against the download root, every target against the library root,
 * follows links before deciding, and `place()` re-checks both against the roots
 * it carried in the plan. Nothing here resolves a target or approves a path:
 * the route parses a request, hands it over, and reports the plan's and the
 * placement's own words back.
 *
 * The commit point is the caller's. The engine places bytes and the shared
 * import service records them through the one recorder: an intent row before
 * any byte moves, the placement, the library rows under the decision the caller
 * named, and the commit. The route reports the row's state rather than inventing
 * one.
 *
 * An apply that placed bytes but has no library row is a failure, and it
 * answers 409. 409 is the honest code because the request conflicts with the
 * state of the world — the target now exists — and the engine would refuse a
 * retry as `target-exists`; a 200 would tell a script the import worked when
 * the evidence is missing (Sonarr/Sonarr#9385, #8900, #8647). An apply where
 * every file was refused is 409 too: nothing was applied, so "200 applied:
 * true" would be a lie in the other direction.
 *
 * A manual apply and the scheduled `import-poll` both go through
 * `runImport`/`recordImport`, so they write the same row with the same facts.
 * The only difference the schema carries is `source`: this route is "manual",
 * the poll is "grab" (Radarr/Radarr#11174, #6547; merged #11495).
 *
 * The plan → place → record sequence lives in `import-service.ts` because the
 * scheduled `import-poll` performs the same sequence; this module only parses
 * the request and shapes the answer, so the two callers cannot drift.
 *
 * The download and library roots have no configured home yet. A deployment may
 * supply them through `ImportDeps.roots`; until config owns them the request
 * names them, and every containment check is against the root the authenticated
 * caller named.
 *
 * `clientId` is the one body field that names a namespace rather than a file.
 * It is passed through untouched; `import-service.ts` reads that provider's
 * `pathMappings` and resolves each `sourcePath` before the planner or any byte
 * is involved. Without it, every path is taken to be the importer's own.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
  PersistError,
  appendEvent,
  effectiveSettings,
  getDecision,
  mediaEnabled,
  type ImportCandidate,
  type ImportPlan,
  type ImportRefusalReport,
  type ImportRequest,
  type LibraryRecordInput,
  type LibraryRecording,
  type PlaceOperations,
  type PlacementResult,
  IMPORT_REFUSED_EVENT,
  IMPORT_SOURCE,
} from "@freebootarr/core";
import {
  HttpError,
  isRecord,
  readJson,
  requireBulkSelection,
  requireMethod,
  send,
} from "./http.js";
import { ImportPlanChangedError, importLibraryRoot, importPlanToken, runImport, type ImportRunResult } from "./import-service.js";

const IMPORT_PATH = "/api/import";
const PLAN_PATH = "/api/import/plan";

/** The roots every placement is contained by, in the engine's own terms. */
export interface ImportRoots {
  readonly downloadRoot: string;
  readonly libraryRoot: string;
}

/**
 * The two engine switches that can put a source at risk. Read once from
 * effective settings by the entry point, or supplied by a test.
 */
export interface ImportOptions {
  readonly allowMove: boolean;
  readonly allowSymlinkSource: boolean;
}

export interface ImportDeps {
  /**
   * Configured roots. When present they are authoritative and a body that
   * names a different one is refused; while config has no path settings the
   * body supplies them instead.
   */
  readonly roots?: ImportRoots;
  readonly actor?: string;
  /** Effective settings; read per request from the store when absent. */
  readonly options?: ImportOptions;
  /** Absolute paths import must never write or replace. */
  readonly protectPaths?: readonly string[];
  /** Placement seam, so a test can pass a no-op logger or a forced fallback. */
  readonly place?: PlaceOperations;
  /** The library recorder; defaults to the one that writes the row. */
  readonly record?: (input: LibraryRecordInput) => readonly LibraryRecording[];
}

interface ParsedFiles {
  readonly files: readonly ImportCandidate[];
  /** Relative name → target; absent means "keep the name". */
  readonly targetPath: (relativeName: string) => string;
}

function requireBody(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new HttpError(400, "the request body must be a JSON object");
  }
  return value;
}

function nonEmptyText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new HttpError(400, `${field} must be a non-empty string`);
  }
  // Not trimmed: a path may legitimately end in a space, and only the engine
  // decides what a path means.
  return value;
}

function absolutePath(value: unknown, field: string): string {
  const text = nonEmptyText(value, field);
  if (!path.isAbsolute(text)) {
    throw new HttpError(400, `${field} must be an absolute path`);
  }
  return text;
}

function nonNegativeInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new HttpError(400, `${field} must be a non-negative integer`);
  }
  return value;
}

/**
 * Configured roots beat the request. A body that restates the same value is
 * harmless; a different one is a caller who thinks it can choose, and that
 * misunderstanding is worth a 400 rather than a silent override.
 */
function rootsFor(deps: ImportDeps, body: Record<string, unknown>, decisionId: number | undefined): ImportRoots {
  const settings = effectiveSettings();
  const download = deps.roots?.downloadRoot ?? settings.import.download_root.trim();
  const shared = deps.roots?.libraryRoot ?? settings.import.library_root.trim();
  const library = (decisionId === undefined ? "" : importLibraryRoot(decisionId, settings)) || shared;
  if (download.length > 0 && body.downloadRoot !== undefined && body.downloadRoot !== download) {
    throw new HttpError(400, "downloadRoot is configured for this server; the request may not choose another");
  }
  // Existing clients may restate the shared fallback even when the approved
  // decision selects a per-media root. Neither form can override that root.
  if (library.length > 0 && body.libraryRoot !== undefined &&
    body.libraryRoot !== shared && body.libraryRoot !== library) {
    throw new HttpError(400, "libraryRoot is configured for this server; the request may not choose another");
  }
  return {
    downloadRoot: download || absolutePath(body.downloadRoot, "downloadRoot"),
    libraryRoot: library || absolutePath(body.libraryRoot, "libraryRoot"),
  };
}

/**
 * The planner resolves the name against the download root itself and refuses
 * anything that leaves it, so deriving `sourcePath` here only spares the caller
 * from repeating a path it already reported by name. It cannot widen a check
 * the engine repeats against the real root.
 *
 * Only the fields the engine reads are copied. A replacement is not a request
 * field: `files[].replaces` and the profile's `upgrade` are derived
 * server-side by `import-service.ts` from the stored decision, the library row
 * at the resolved target and `import.allow_upgrades`. A body that sends them
 * is ignored, not obeyed.
 */
function filesFor(body: Record<string, unknown>, downloadRoot: string): ParsedFiles {
  if (!Array.isArray(body.files) || body.files.length === 0) {
    throw new HttpError(400, "files must be a non-empty array");
  }
  // One request body is capped at 1 MiB, which at ~21 bytes per entry is tens
  // of thousands of entries — each becoming a full `PlanStep`. The bulk guard
  // runs after the plan exists, so it cannot bound the work that builds it.
  requireBulkSelection(body.files.length, "files");

  const seen = new Set<string>();
  const targets = new Map<string, string>();
  const files = body.files.map((entry, index): ImportCandidate => {
    if (!isRecord(entry)) throw new HttpError(400, `files[${index}] must be an object`);

    const relativeName = nonEmptyText(entry.relativeName, `files[${index}].relativeName`);
    // `targetPath` is a function of the name, so two entries with one name are
    // ambiguous before the engine sees them.
    if (seen.has(relativeName)) {
      throw new HttpError(
        400,
        `files[${index}].relativeName "${relativeName}" is listed more than once`,
      );
    }
    seen.add(relativeName);

    const sourcePath =
      entry.sourcePath === undefined
        ? path.resolve(downloadRoot, relativeName)
        : nonEmptyText(entry.sourcePath, `files[${index}].sourcePath`);
    const sizeBytes =
      entry.sizeBytes === undefined
        ? 0
        : nonNegativeInteger(entry.sizeBytes, `files[${index}].sizeBytes`);

    if (entry.target !== undefined) {
      targets.set(relativeName, nonEmptyText(entry.target, `files[${index}].target`));
    }

    return { sourcePath, relativeName, sizeBytes };
  });

  // Keeping the reported name is a placeholder for the naming policy that does
  // not exist yet; a caller that cares what the library calls the file sends
  // `target`.
  return { files, targetPath: (relativeName) => targets.get(relativeName) ?? relativeName };
}

function decisionIdOf(body: Record<string, unknown>): number | undefined {
  const value = body.decisionId;
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new HttpError(400, "decisionId must be a positive integer");
  }
  return value;
}

/**
 * The download client whose path namespace the files were reported in.
 *
 * Optional: without it the paths are the importer's own, which is the single
 * host case. With it the import service resolves each source through the
 * provider's `pathMappings` before the planner sees the file.
 */
function clientIdOf(body: Record<string, unknown>): string | undefined {
  const value = body.clientId;
  if (value === undefined) return undefined;
  return nonEmptyText(value, "clientId");
}

/**
 * The operator's switch gates the capability; the request only selects it for
 * one import. A move is never on unless both say so, so no request can take a
 * source by surprise and a fresh install cannot delete anything.
 */
function importOptions(deps: ImportDeps): ImportOptions {
  if (deps.options !== undefined) return deps.options;
  const settings = effectiveSettings();
  return {
    allowMove: settings.import.allow_move,
    allowSymlinkSource: settings.import.allow_symlink_source,
  };
}

function refusalView(refusal: ImportRefusalReport): Record<string, unknown> {
  return { path: refusal.path, code: refusal.code, message: refusal.message };
}

function placementView(placement: PlacementResult): Record<string, unknown> {
  return {
    path: placement.path,
    how: placement.how,
    bytes: placement.bytes,
    // "placed" and "was already there" are different answers. Reporting both as
    // placed is how a re-import looks like it did work it did not do.
    adopted: placement.adopted === true,
  };
}

/**
 * Counts by the mechanism the plan chose, so a caller can answer "how much of
 * this would be linked, copied or moved" without reading every step. `hold`
 * and `finalize` are the upgrade pair: a replacement stages the new copy
 * before moving the existing copy aside, and reporting neither would make an
 * upgrade look like a plain placement.
 */
function planView(plan: ImportPlan): Record<string, unknown> {
  const summary = {
    link: 0,
    copy: 0,
    move: 0,
    sidecar: 0,
    hold: 0,
    finalize: 0,
  };
  for (const step of plan.steps) {
    switch (step.kind) {
      case "link":
      case "copy":
      case "move":
      case "sidecar":
      case "hold":
      case "finalize":
        summary[step.kind] += 1;
        break;
      default:
        // `validate` and `refuse` are instructions, not placements.
        break;
    }
  }
  return {
    steps: plan.steps.map((step) => ({
      kind: step.kind,
      from: step.from,
      to: step.to,
      because: step.because,
    })),
    refusals: plan.refusals.map(refusalView),
    roots: plan.roots,
    summary,
  };
}

export async function handleImport(
  request: IncomingMessage,
  response: ServerResponse,
  _url: URL,
  path: string,
  _method: string,
  deps: ImportDeps = {},
): Promise<boolean> {
  const planOnly = path === PLAN_PATH;
  if (!planOnly && path !== IMPORT_PATH) return false;
  if (!requireMethod(request, response, ["POST"])) return true;

  const body = requireBody(await readJson(request));
  const decisionId = decisionIdOf(body);
  if (decisionId !== undefined) {
    const decision = getDecision(decisionId);
    if (decision !== null && !mediaEnabled(decision.mediaType)) {
      throw new HttpError(
        403,
        `${decision.mediaType} is disabled; enable media.${decision.mediaType}.enabled before importing`,
        { code: "media-disabled", mediaType: decision.mediaType },
      );
    }
  }
  const roots = rootsFor(deps, body, decisionId);
  const options = importOptions(deps);
  const parsed = filesFor(body, roots.downloadRoot);
  const clientId = clientIdOf(body);
  if (body.placeOnly !== undefined && typeof body.placeOnly !== "boolean") {
    throw new HttpError(400, "placeOnly must be a boolean");
  }
  const placeOnly = body.placeOnly === true;
  if (placeOnly && decisionId !== undefined) {
    throw new HttpError(400, "placeOnly cannot be combined with a decision id");
  }

  // The plan route is dry-run by construction: an `apply: true` in its body has
  // nowhere to go. On the mutating route only the boolean true executes; a
  // missing, string or false `apply` returns the plan with `applied: false`.
  const apply = !planOnly && body.apply === true;
  const planToken = body.planToken;
  if (planToken !== undefined && (typeof planToken !== "string" || !/^[a-f0-9]{64}$/.test(planToken))) {
    throw new HttpError(400, "planToken must be a token returned by the import preview");
  }

  const importRequest: ImportRequest = {
    downloadRoot: roots.downloadRoot,
    libraryRoot: roots.libraryRoot,
    files: parsed.files,
    targetPath: parsed.targetPath,
    mode: apply ? "apply" : "dry-run",
    allowMove: options.allowMove && body.allowMove === true,
    allowSymlinkSource: options.allowSymlinkSource && body.allowSymlinkSource === true,
    // The bulk override is the caller's own assertion about this run, not an
    // engine switch: it says "I know how many files this is", so it is read from
    // the body and never defaulted from a setting.
    allowBulk: body.allowBulk === true,
    ...(deps.protectPaths === undefined ? {} : { protectPaths: deps.protectPaths }),
    ...(clientId === undefined ? {} : { clientId }),
  };

  let outcome: ImportRunResult;
  try {
    outcome = await runImport({
      request: importRequest,
      ...(decisionId === undefined ? {} : { decisionId }),
      ...(planToken === undefined ? {} : { planToken }),
      placeOnly,
      // No grab: this request is the authority for the placement, and the row
      // says so. The poll records its own rows as `source: "grab"`.
      grabId: null,
      source: IMPORT_SOURCE.manual,
      ...(deps.place === undefined ? {} : { place: deps.place }),
      ...(deps.record === undefined ? {} : { record: deps.record }),
    });
  } catch (error) {
    // A decision that does not exist, or is not approved, is refused before
    // the intent row and therefore before any byte moves; the request named
    // something the server cannot accept. Everything else is a server error.
    if (error instanceof PersistError) throw new HttpError(400, error.message);
    if (error instanceof ImportPlanChangedError) {
      appendEvent({
        type: IMPORT_REFUSED_EVENT,
        actor: deps.actor ?? "ui:local",
        payload: { code: "plan-changed", message: error.message },
      });
      send(response, 409, { error: { code: "plan-changed", message: error.message } });
      return true;
    }
    throw error;
  }

  const payload = {
    // Whether the apply path ran, not whether bytes landed: `placed` and
    // `refused` are the per-file answer, and a partial result is normal.
    applied: !outcome.dryRun,
    dryRun: outcome.dryRun,
    importId: outcome.importId,
    importState: outcome.importState,
    plan: planView(outcome.planned),
    ...(outcome.dryRun ? { planToken: importPlanToken(outcome.planned, decisionId) } : {}),
    placed: outcome.placed.map(placementView),
    refused: outcome.refused.map(refusalView),
    recording: outcome.recording,
  };

  if (!outcome.dryRun && outcome.failure !== null) {
    // The row and the message both say why. A script reads the stable `code`;
    // a person reads the sentence. Neither can be mistaken for success.
    send(response, 409, {
      error: {
        message: outcome.importId === null
          ? failureMessage(outcome)
          : `${failureMessage(outcome)} (import ${outcome.importId})`,
        code: outcome.failure.code,
      },
      ...payload,
    });
    return true;
  }

  send(response, 200, payload);
  return true;
}

/**
 * The failure sentence, in the caller's terms.
 *
 * A refusal names every code the plan produced, because "refused" alone does
 * not tell an operator whether the file was missing, already there, or not
 * committable. The cap keeps a pathological season pack from writing a log
 * line nobody will read; the JSON body still carries every entry.
 */
const REFUSAL_LIMIT = 10;

function refusalSentence(refused: readonly ImportRefusalReport[]): string {
  if (refused.length === 0) return "the plan had nothing to place";
  const shown = refused.slice(0, REFUSAL_LIMIT).map(
    (refusal) => `${refusal.code} (${refusal.path})`,
  );
  const rest = refused.length - shown.length;
  return shown.join("; ") + (rest > 0 ? `; and ${rest} more` : "");
}

function failureMessage(outcome: ImportRunResult): string {
  const failure = outcome.failure;
  if (failure === null) return "the import did not complete";
  if (failure.code === "not-recorded" && outcome.placed.length === 0) {
    return `nothing was placed: ${failure.reason}. Supply decisionId or explicitly request placeOnly.`;
  }
  // Nothing placed is a refusal, and the code is the first refusal's. The
  // sentence lists every reason, because "refused" alone does not say whether
  // the file was missing, already there, or not committable.
  if (outcome.placed.length === 0) {
    return `nothing was placed (${failure.code}): ${refusalSentence(outcome.refused)}`;
  }
  switch (failure.code) {
    case "not-recorded":
    case "recording-failed":
    case "library-row-missing":
      return `the files were placed but not recorded (${failure.code}): ${failure.reason}`;
    default:
      return `the import failed (${failure.code}): ${failure.reason}`;
  }
}
