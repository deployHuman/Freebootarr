/**
 * Command surface for the compat router.
 *
 * Moved out of `compat.ts` without changing a response: the accepted command
 * vocabulary, the per-name plan, the process-local log and the route handler
 * that validates a target and records the outcome.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  COMPAT_COMMANDS,
  compatCommandSpec,
  mediaEnabled,
  MOVIE_FEATURE_DOMAIN_ID,
  runDiscovery,
  selectCompatTitleById,
  toCommand,
  type CommandResource,
  type CompatCommandName,
  type CompatCommandStatus,
  type MediaType,
} from "@freebootarr/core";
import { COMPAT_ACTOR } from "./compat-identity.js";
import { HttpError, integerParam, objectBody, readJson, requireMethod, send } from "./http.js";
import type { LibraryDeps } from "./library.js";
import type { WantedDeps } from "./wanted.js";

/** How many accepted commands stay readable. */
const COMMAND_HISTORY = 100;

/**
 * Command names this router accepts beyond the core vocabulary.
 *
 * Seerr posts `RefreshMonitoredDownloads` before every queue read and
 * `MoviesSearch` when a movie request is approved. They are answered here for
 * the same reason core lists its four: an unknown name is a silent hang in a v3
 * client. `COMPAT_COMMANDS` in core should grow these two names and their specs
 * in the next core change; until then this list is the server's addition and
 * `commandPlan` maps them.
 */
export const COMPAT_SERVER_COMMANDS = ["RefreshMonitoredDownloads", "MoviesSearch"] as const;
export type CompatServerCommandName = (typeof COMPAT_SERVER_COMMANDS)[number];
/** Every name this router accepts. */
export type CompatV3CommandName = CompatCommandName | CompatServerCommandName;

const COMPAT_V3_COMMANDS: readonly CompatV3CommandName[] = [
  ...COMPAT_COMMANDS,
  ...COMPAT_SERVER_COMMANDS,
];

function isCompatV3CommandName(value: unknown): value is CompatV3CommandName {
  return typeof value === "string" && (COMPAT_V3_COMMANDS as readonly string[]).includes(value);
}

/** What a command run reports back; both fields are the resource's, not a log line. */
export interface CompatCommandOutcome {
  readonly status: CompatCommandStatus;
  readonly message: string | null;
}

export type CompatCommandRunner = (
  name: CompatV3CommandName,
  body: Readonly<Record<string, unknown>>,
) => Promise<CompatCommandOutcome>;

/** What a name reaches, independent of how the run is wired. */
export interface CompatCommandPlan {
  /**
   * `wanted` runs a discovery domain, `noop` is complete because the thing it
   * would refresh is read live, and `none` has no capability behind it and is
   * reported aborted.
   */
  readonly runs: "wanted" | "noop" | "none";
  readonly domainId: string | null;
  readonly note: string;
}

/**
 * The plan for one accepted name, in one place so the runner and the route
 * cannot disagree about what a name means.
 */
export function commandPlan(name: CompatV3CommandName): CompatCommandPlan {
  if (name === "RefreshMonitoredDownloads") {
    return {
      runs: "noop",
      domainId: null,
      note:
        "the queue is read live from the grab manager, so there is no cached " +
        "monitored-download list to refresh",
    };
  }
  if (name === "MoviesSearch") {
    return {
      runs: "wanted",
      domainId: MOVIE_FEATURE_DOMAIN_ID,
      note: "runs discovery for the movie domain; per-film scoping waits on a movie source",
    };
  }
  const spec = compatCommandSpec(name);
  return { runs: spec.runs, domainId: spec.domainId, note: spec.note };
}

/** A port, so the command list is inspectable in a test without a database. */
export interface CommandLog {
  /** Allocates the next id; the run is recorded under it whether or not it starts. */
  reserve(): number;
  put(record: CommandResource): void;
  get(id: number): CommandResource | null;
  list(): readonly CommandResource[];
}

/**
 * The process-local command list.
 *
 * Process-local on purpose: a command is terminal when `POST` answers, so the
 * only thing to look up later is what happened. Making it durable would promise
 * a job queue this process does not have.
 */
export class MemoryCommandLog implements CommandLog {
  private readonly records = new Map<number, CommandResource>();
  private lastId = 0;
  private readonly capacity: number;

  constructor(capacity: number = COMMAND_HISTORY) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new RangeError("capacity must be a positive integer");
    }
    this.capacity = capacity;
  }

  reserve(): number {
    this.lastId += 1;
    return this.lastId;
  }

  put(record: CommandResource): void {
    this.records.set(record.id, record);
    while (this.records.size > this.capacity) {
      const oldest = this.records.keys().next();
      if (oldest.done === true) return;
      this.records.delete(oldest.value);
    }
  }

  get(id: number): CommandResource | null {
    return this.records.get(id) ?? null;
  }

  /** Newest first, which is the order a v3 client renders. */
  list(): readonly CommandResource[] {
    return [...this.records.values()].sort((left, right) => right.id - left.id);
  }
}

/** The audit slice a command reads; `CompatAudit` in `compat.ts` satisfies it. */
export interface CompatCommandAudit {
  command(command: string, status: CompatCommandStatus, message: string | null): void;
  refusedCommand(command: unknown): void;
  refusedTarget(command: string, target: string): void;
}

/** The ports the command route reads; `CompatDeps` in `compat.ts` satisfies it. */
export interface CompatCommandDeps {
  readonly library: Pick<LibraryDeps, "get">;
  readonly commands: CommandLog;
  readonly run: CompatCommandRunner;
  readonly audit: CompatCommandAudit;
  readonly now: () => number;
}

/** The target a command named, for the run's message; validation happens at the route. */
function requestedTarget(
  name: CompatV3CommandName,
  body: Readonly<Record<string, unknown>>,
): string | null {
  if (name === "MissingEpisodeSearch" && typeof body.seriesId === "number") {
    return `seriesId ${body.seriesId}`;
  }
  if (name === "MoviesSearch" && Array.isArray(body.movieIds) && body.movieIds.length > 0) {
    return `movieIds ${body.movieIds.join(", ")}`;
  }
  return null;
}

export interface CompatCommandLookup {
  readonly movieSubjectId: (id: number) => string | null;
  readonly seriesKey: (id: number) => string | null;
}

export function commandSubjectFilter(
  name: CompatV3CommandName,
  body: Readonly<Record<string, unknown>>,
  lookup: CompatCommandLookup,
): { readonly subjectIds?: readonly string[]; readonly subjectPrefixes?: readonly string[] } {
  if (name === "MoviesSearch" && Array.isArray(body.movieIds) && body.movieIds.length > 0) {
    const subjectIds = body.movieIds
      .map((value) => (typeof value === "number" ? lookup.movieSubjectId(value) : null))
      .filter((value): value is string => value !== null);
    if (subjectIds.length > 0) return { subjectIds: [...new Set(subjectIds)] };
  }
  if (name === "MissingEpisodeSearch" && typeof body.seriesId === "number") {
    const key = lookup.seriesKey(body.seriesId);
    if (key !== null && key.length > 0) return { subjectPrefixes: [`${key}:`] };
  }
  return {};
}

/**
 * The default command runner: the two names that describe a wanted run become
 * one, and the two that describe a library scan report why they cannot.
 *
 * A command never returns `queued`: there is no job queue to move it later, and
 * a resource that says "queued" forever is indistinguishable from a stuck one.
 */
export function wantedRunner(wanted: WantedDeps, lookup: CompatCommandLookup): CompatCommandRunner {
  return async (name, body) => {
    const plan = commandPlan(name);
    if (plan.runs === "noop") {
      // Completed, not aborted: the queue the client wanted refreshed is read
      // live, so the client's goal is already true when this answers.
      return { status: "completed", message: `${name}: ${plan.note}` };
    }
    if (plan.runs !== "wanted" || plan.domainId === null) {
      return { status: "aborted", message: `${name}: ${plan.note}` };
    }
    const domain = wanted.registry.get(plan.domainId);
    if (domain !== undefined && !mediaEnabled(domain.mediaType)) {
      return {
        status: "aborted",
        message: `${name}: ${domain.mediaType} is disabled; enable media.${domain.mediaType}.enabled first`,
      };
    }
    const report = await runDiscovery(wanted.registry, plan.domainId, {
      promote: true,
      store: wanted.store,
      ...(wanted.policyFor === undefined ? {} : { policyFor: wanted.policyFor }),
      ...commandSubjectFilter(name, body, lookup),
      actor: COMPAT_ACTOR,
    });
    const summary =
      `${report.considered} considered, ${report.promoted} promoted, ` +
      `${report.rejected} rejected, ${report.belowFloor} below floor`;
    const target = requestedTarget(name, body);
    return {
      status: "completed",
      message: `${name}: ${report.note ?? summary}${target === null ? "" : ` (${target})`}`,
    };
  };
}

export function releaseSearch(url: URL): { mediaType: MediaType; id: number } {
  const seriesId = integerParam(url, "seriesId");
  const movieId = integerParam(url, "movieId");
  if ((seriesId === undefined) === (movieId === undefined)) {
    throw new HttpError(400, "exactly one of seriesId or movieId is required");
  }
  const id = seriesId ?? movieId;
  if (id === undefined || id < 1) {
    throw new HttpError(400, "seriesId and movieId must be positive integers");
  }
  return seriesId === undefined ? { mediaType: "movie", id } : { mediaType: "tv", id };
}

/**
 * One named target, validated against the library.
 *
 * A client posts an id it read from this surface; an id we cannot resolve is a
 * 400 naming the field, because a command that is accepted and targets nothing
 * is indistinguishable from one that ran.
 */
export function commandTarget(
  command: string,
  field: string,
  raw: unknown,
  deps: CompatCommandDeps,
  mediaType: MediaType,
): number {
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 1) {
    deps.audit.refusedTarget(command, `${field} ${String(raw).slice(0, 40)}`);
    throw new HttpError(400, `${field} must be a positive integer`);
  }
  const entry = deps.library.get(raw);
  const entryMatches = entry !== null && entry.mediaType === mediaType;
  const compatTitle = entryMatches ? null : selectCompatTitleById(raw);
  const compatMatches =
    compatTitle !== null &&
    compatTitle.mediaType === (mediaType === "tv" ? "tv" : "movie");
  if (!entryMatches && !compatMatches) {
    deps.audit.refusedTarget(command, `${field} ${raw}`);
    throw new HttpError(400, `no ${mediaType === "tv" ? "series" : "movie"} with id ${raw}`);
  }
  return raw;
}

export function validateCommandTargets(
  name: CompatV3CommandName,
  body: Readonly<Record<string, unknown>>,
  deps: CompatCommandDeps,
): void {
  if (name === "MissingEpisodeSearch" && body.seriesId !== undefined) {
    commandTarget(name, "seriesId", body.seriesId, deps, "tv");
  }
  if (name === "MoviesSearch" && body.movieIds !== undefined) {
    if (!Array.isArray(body.movieIds)) {
      deps.audit.refusedTarget(name, "movieIds not an array");
      throw new HttpError(400, "movieIds must be an array of positive integers");
    }
    for (const raw of body.movieIds) {
      commandTarget(name, "movieIds", raw, deps, "movie");
    }
  }
}

export async function handleCommand(
  request: IncomingMessage,
  response: ServerResponse,
  method: string,
  deps: CompatCommandDeps,
): Promise<void> {
  if (method === "GET") {
    send(response, 200, deps.commands.list());
    return;
  }
  if (!requireMethod(request, response, ["POST"])) return;

  const body = objectBody(await readJson(request));
  const name = body.name;
  if (!isCompatV3CommandName(name)) {
    deps.audit.refusedCommand(name);
    throw new HttpError(
      400,
      `unknown command; this build accepts ${COMPAT_V3_COMMANDS.join(", ")}`,
    );
  }

  validateCommandTargets(name, body, deps);
  const plan = commandPlan(name);
  const id = deps.commands.reserve();
  const startedMs = deps.now();
  const queuedAt = new Date(startedMs).toISOString();

  let outcome: CompatCommandOutcome;
  try {
    outcome = await deps.run(name, body);
  } catch (error) {
    outcome = {
      status: "failed",
      message: error instanceof Error ? error.message : String(error),
    };
  }
  const endedAt = new Date(deps.now()).toISOString();

  const resource = toCommand({
    id,
    name,
    body: { ...body, name },
    status: outcome.status,
    message: outcome.message ?? plan.note,
    exception: outcome.status === "failed" ? outcome.message : null,
    trigger: "manual",
    clientUserAgent: request.headers["user-agent"] ?? null,
    queuedAt,
    startedAt: queuedAt,
    endedAt,
  });
  deps.commands.put(resource);
  deps.audit.command(name, resource.status, resource.message);

  // 201 even when the run failed: the command was accepted, and the failure is
  // a fact about the run that the resource carries. A 5xx would make a client
  // retry a command whose outcome it can already read.
  send(response, 201, resource);
}
