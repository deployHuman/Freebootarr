/**
 * The job run history, stored as one JSON document beside the rest of the
 * state directory.
 *
 * A run is written twice: once when it starts (`running`, so a crash leaves
 * evidence of what was in flight) and once when it ends. Writes are a temporary
 * file plus a rename in the same directory, so a crash leaves either the old
 * document or the new one, never half of each.
 *
 * A run still `running` when the document is opened belongs to a process that
 * is gone. It is rewritten as `failed` with `INTERRUPTED_RUN_ERROR`, never
 * removed: the gap is part of the history, and a history that only records
 * successes cannot be tuned. The rewrite is idempotent, so a second boot finds
 * nothing left to close.
 *
 * The document also carries one schedule record per job: the next slot a
 * process planned and, once a handler is about to start, the claim on that
 * slot. The claim is written before the run row, so a crash between the two
 * leaves a claimed slot rather than a second attempt. The field is additive and
 * old documents load with no records, which is why the version did not move.
 *
 * A corrupt file refuses to start. Resetting it would turn "the history is
 * broken" into "nothing ever ran", which is exactly the wrong answer for the
 * page whose job is to show whether the scheduler works. The error names the
 * file and the reason; the caller decides whether to fix it.
 *
 * The history is capped, oldest first, because it is an operational record and
 * not the decision log. Decisions and events live in SQLite and are permanent;
 * this file is the last few hundred attempts. One process writes it — the same
 * rule as SQLite.
 */

import fs from "node:fs";
import path from "node:path";
import { stateDir } from "../db.js";
import { readJsonStoreFile } from "../fs/json-file.js";
import { isRecord } from "../json.js";
import {
  errorMessage,
  isJobRunStatus,
  type JobRun,
  type JobSummary,
} from "./types.js";
import { optionalText, requireText } from "../validators.js";

const FILE_VERSION = 1;

/** A run history is operational evidence, not a record; five hundred is plenty. */
export const DEFAULT_RUN_CAP = 500;

/** The named reason a run gets when the process that owned it disappeared. */
export const INTERRUPTED_RUN_ERROR =
  "interrupted: the process stopped before this run finished";

export class JobStoreError extends Error {
  readonly file: string;

  constructor(file: string, message: string) {
    super(`job run store ${file}: ${message}`);
    this.name = "JobStoreError";
    this.file = file;
  }

  static is(error: unknown): error is JobStoreError {
    return error instanceof JobStoreError;
  }
}

interface RunFile {
  version: number;
  runs: JobRun[];
  schedules: Record<string, JobDue>;
}

/**
 * What the store knows about one job's schedule: the slot it is waiting for
 * and, once a handler is about to start, the claim on that slot.
 */
export interface JobDue {
  /** The slot, in epoch milliseconds. */
  readonly dueAt: number;
  /** ISO 8601 of when the slot was claimed, or null while it is only planned. */
  readonly claimedAt: string | null;
  /** The run written for the claim; null while the slot is only planned. */
  readonly runId: string | null;
}

export interface JobRunStoreOptions {
  /** Defaults to `<stateDir>/jobs`. */
  readonly directory?: string;
  /** Defaults to `runs.json` inside the directory. */
  readonly file?: string;
  /** How many runs to keep; the oldest are pruned first. Defaults to 500. */
  readonly cap?: number;
  /**
   * The instant used to close interrupted runs on open. Defaults to
   * `Date.now`; the scheduler passes its own clock so a test's fake time is
   * the only time in play.
   */
  readonly clock?: () => number;
}

// Stored documents spell absence as `null`, so the refusal names both shapes.
function optionalDocumentText(value: unknown, field: string): string | null {
  return optionalText(value, field, `${field} must be a string or null`);
}

function parseSummary(value: unknown, field: string): JobSummary | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${field} must be an object or null`);
  }
  return value as JobSummary;
}

function parseRun(value: unknown, index: number): JobRun {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`runs[${index}] must be an object`);
  }
  const raw = value as Record<string, unknown>;
  if (!isJobRunStatus(raw.status)) {
    throw new TypeError(`runs[${index}].status is not a job run status`);
  }
  if (typeof raw.durationMs !== "number" || !Number.isFinite(raw.durationMs) || raw.durationMs < 0) {
    throw new TypeError(`runs[${index}].durationMs must be a non-negative number`);
  }
  return {
    id: requireText(raw.id, `runs[${index}].id`),
    jobId: requireText(raw.jobId, `runs[${index}].jobId`),
    startedAt: requireText(raw.startedAt, `runs[${index}].startedAt`),
    finishedAt: optionalDocumentText(raw.finishedAt, `runs[${index}].finishedAt`),
    status: raw.status,
    durationMs: raw.durationMs,
    error: optionalDocumentText(raw.error, `runs[${index}].error`),
    summary: parseSummary(raw.summary, `runs[${index}].summary`),
  };
}

function isMissingFile(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

function requireDueAt(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new RangeError("dueAt must be a non-negative epoch-millisecond number");
  }
  return value;
}

function parseDue(value: unknown, field: string): JobDue {
  if (!isRecord(value)) throw new TypeError(`${field} must be an object`);
  const claimedAt = optionalDocumentText(value.claimedAt, `${field}.claimedAt`);
  const runId = optionalDocumentText(value.runId, `${field}.runId`);
  if ((claimedAt === null) !== (runId === null)) {
    throw new TypeError(`${field} must carry both claimedAt and runId, or neither`);
  }
  return { dueAt: requireDueAt(value.dueAt), claimedAt, runId };
}

function parseSchedules(value: unknown): Record<string, JobDue> {
  if (value === undefined || value === null) return {};
  if (!isRecord(value)) throw new TypeError("schedules must be an object");
  const schedules: Record<string, JobDue> = {};
  for (const [jobId, entry] of Object.entries(value)) {
    if (jobId.trim().length === 0) throw new TypeError("a schedule key must be a non-empty job id");
    schedules[jobId] = parseDue(entry, `schedules[${JSON.stringify(jobId)}]`);
  }
  return schedules;
}

interface LoadedRuns {
  readonly runs: JobRun[];
  readonly schedules: Record<string, JobDue>;
}

export class JobRunStore {
  readonly file: string;
  readonly cap: number;
  /**
   * Runs this open closed because their owning process disappeared, newest
   * first like the history. Empty on a clean open and on every open after the
   * first.
   */
  readonly reconciledOnOpen: readonly JobRun[];
  private readonly now: () => number;
  /** Newest first, which is the order the list route and the page want. */
  private runs: JobRun[];
  private schedules: Record<string, JobDue>;

  constructor(options: JobRunStoreOptions = {}) {
    const directory = options.directory ?? path.join(stateDir(), "jobs");
    this.file = options.file ?? path.join(directory, "runs.json");
    const cap = options.cap ?? DEFAULT_RUN_CAP;
    if (!Number.isInteger(cap) || cap < 1) {
      throw new RangeError("cap must be a positive integer");
    }
    this.cap = cap;
    this.now = options.clock ?? Date.now;
    const loaded = this.load();
    this.runs = loaded.runs;
    this.schedules = loaded.schedules;
    this.reconciledOnOpen = this.closeInterrupted();
  }

  private load(): LoadedRuns {
    let text: string;
    try {
      text = readJsonStoreFile(this.file);
    } catch (error) {
      if (isMissingFile(error)) return { runs: [], schedules: {} };
      throw new JobStoreError(this.file, errorMessage(error));
    }

    let document: unknown;
    try {
      document = JSON.parse(text) as unknown;
    } catch (error) {
      throw new JobStoreError(this.file, `not valid JSON: ${errorMessage(error)}`);
    }

    if (typeof document !== "object" || document === null || Array.isArray(document)) {
      throw new JobStoreError(this.file, "the document is not an object");
    }
    const raw = document as Record<string, unknown>;
    if (raw.version !== FILE_VERSION) {
      throw new JobStoreError(this.file, `unsupported version ${String(raw.version)}`);
    }
    if (!Array.isArray(raw.runs)) {
      throw new JobStoreError(this.file, "runs is not an array");
    }

    try {
      return {
        runs: raw.runs.map((run, index) => parseRun(run, index)),
        schedules: parseSchedules(raw.schedules),
      };
    } catch (error) {
      throw new JobStoreError(this.file, errorMessage(error));
    }
  }

  private persist(): void {
    const payload: RunFile = { version: FILE_VERSION, runs: this.runs, schedules: this.schedules };
    const directory = path.dirname(this.file);
    fs.mkdirSync(directory, { recursive: true });
    const temporary = `${this.file}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temporary, this.file);
  }

  /**
   * Rewrite every `running` row as a failed, interrupted run. Called once from
   * the constructor and safe to call again: with no `running` row there is
   * nothing to write and nothing to report.
   */
  private closeInterrupted(): JobRun[] {
    const at = this.now();
    if (!Number.isFinite(at)) throw new RangeError("the store clock must return a finite instant");
    const closed: JobRun[] = [];
    const next = this.runs.map((run) => {
      if (run.status !== "running") return run;
      const started = Date.parse(run.startedAt);
      const closedRun: JobRun = {
        id: run.id,
        jobId: run.jobId,
        startedAt: run.startedAt,
        finishedAt: new Date(at).toISOString(),
        status: "failed",
        durationMs: Number.isFinite(started) ? Math.max(0, at - started) : 0,
        error: INTERRUPTED_RUN_ERROR,
        summary: run.summary,
      };
      closed.push(closedRun);
      return closedRun;
    });
    if (closed.length > 0) {
      this.runs = next;
      this.persist();
    }
    return closed;
  }

  /** The planned or claimed slot for a job, or null before it was scheduled. */
  dueOf(jobId: string): JobDue | null {
    return this.schedules[jobId] ?? null;
  }

  /**
   * Forget a job's planned or claimed slot.
   *
   * A disabled job, or one whose cadence changed, must not fire the slot that
   * was planned under the old schedule after the next restart. The run history
   * is untouched: the slot is time's state, not an attempt.
   */
  clearDue(jobId: string): void {
    requireText(jobId, "jobId");
    if (!Object.hasOwn(this.schedules, jobId)) return;
    const next = { ...this.schedules };
    delete next[jobId];
    this.schedules = next;
    this.persist();
  }

  /** Record the next slot before the scheduler starts waiting for it. */
  planDue(jobId: string, dueAt: number): JobDue {
    requireText(jobId, "jobId");
    return this.writeDue(jobId, { dueAt: requireDueAt(dueAt), claimedAt: null, runId: null });
  }

  /**
   * Claim a slot for a run before the handler starts. A crash after this write
   * and before the run row leaves a claimed slot, which the next process must
   * not fire again.
   */
  claimDue(jobId: string, dueAt: number, runId: string, at: string): JobDue {
    requireText(jobId, "jobId");
    requireText(runId, "runId");
    requireText(at, "at");
    return this.writeDue(jobId, { dueAt: requireDueAt(dueAt), claimedAt: at, runId });
  }

  private writeDue(jobId: string, due: JobDue): JobDue {
    this.schedules = { ...this.schedules, [jobId]: due };
    this.persist();
    return due;
  }

  /** Insert or replace one run by id, then prune past the cap. */
  save(run: JobRun): JobRun {
    const parsed = parseRun(run, 0);
    // Insertion order is run order. Sorting by `startedAt` would reorder two
    // runs that started in the same millisecond and make `last()` a coin toss.
    const next = [parsed, ...this.runs.filter((entry) => entry.id !== parsed.id)];
    this.runs = next.slice(0, this.cap);
    this.persist();
    return parsed;
  }

  /** Newest first. `limit` bounds the answer, never the document. */
  list(filter: { jobId?: string; limit?: number } = {}): JobRun[] {
    let runs = this.runs;
    if (filter.jobId !== undefined) {
      runs = runs.filter((run) => run.jobId === filter.jobId);
    }
    const limit = filter.limit === undefined ? runs.length : Math.trunc(filter.limit);
    return runs.slice(0, Math.max(0, limit));
  }

  /** The most recent run for a job, or null before its first attempt. */
  last(jobId: string): JobRun | null {
    return this.runs.find((run) => run.jobId === jobId) ?? null;
  }
}
