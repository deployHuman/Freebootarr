/**
 * The scheduler: who runs, when, and what the record says afterwards.
 *
 * Time is injected twice — a clock and a timer pair — so the tests never sleep
 * and never race a real interval. The scheduler owns when; a handler owns what;
 * the run store owns the durable history.
 *
 * The invariants, in order of how much damage breaking them does:
 *
 * 1. **One attempt per job at a time.** A slow run must not stack into two
 *    copies fighting over the same files. An attempt that arrives while the
 *    previous one is still running is recorded as `skipped`, not silently
 *    dropped: "the tick was lost" is a fact the UI has to show.
 * 2. **The next attempt is scheduled only after the previous one ends.** An
 *    interval is a gap between attempts, not a metronome that keeps ticking
 *    over a stalled job.
 * 3. **A timeout aborts and records.** The handler receives an `AbortSignal`;
 *    the caller gets a result at `timeoutMs`, but the scheduler does not run
 *    the job again until the handler actually settles.
 * 4. **A handler failure is a `failed` run, never a crashed scheduler.** The
 *    error message is stored and emitted; the next tick still happens.
 * 5. **A slot is claimed once, and a restart neither repeats nor forgets it.**
 *    Each due slot is written to the store, then claimed there before the
 *    handler runs. A slot the previous process claimed is spent; a slot it
 *    planned but never claimed is missed, and runs once on the next start.
 *
 * Successful attempts live in the run store only. The permanent event stream
 * receives `job.failed` for a throw or an interrupted run and `job.finished`
 * for a skipped or timed-out one, so a 30-second poll that finds nothing does
 * not grow the append-only events table forever. A handler that did work emits
 * its own domain events (`grab.sent`, `import.placed`, `wanted.added`, …).
 *
 * `runNow` deliberately bypasses the schedule: a manual run does not move the
 * next due time, or "run now" would quietly change the cadence.
 */

import { randomUUID } from "node:crypto";
import { appendEvent } from "../events/stream.js";
import { isoTime } from "../time.js";
import { loggerFor } from "../logs/root.js";
import type { Logger } from "../logs/logger.js";
import { nextDue } from "./cron.js";
import { INTERRUPTED_RUN_ERROR, type JobRunStore } from "./store.js";
import {
  JOB_FAILED_EVENT,
  JOB_FINISHED_EVENT,
  errorMessage,
  summaryOf,
  type JobConfiguration,
  type JobContext,
  type JobDefinition,
  type JobEvent,
  type JobEventSink,
  type JobInfo,
  type JobRun,
  type JobSchedule,
} from "./types.js";

export { nextDue, UnsupportedCronError } from "./cron.js";

const JOB_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export type SchedulerClock = () => number;
export type SchedulerSetTimer = (callback: () => void, ms: number) => unknown;
export type SchedulerClearTimer = (handle: unknown) => void;

export interface JobSchedulerOptions {
  readonly jobs: readonly JobDefinition[];
  readonly store: JobRunStore;
  readonly clock?: SchedulerClock;
  readonly setTimer?: SchedulerSetTimer;
  readonly clearTimer?: SchedulerClearTimer;
  /** Defaults to the shared event stream; tests inject a recorder. */
  readonly emit?: JobEventSink;
  readonly logger?: Logger;
  /** Applied to jobs that do not name their own `timeoutMs`; absent means no bound. */
  readonly defaultTimeoutMs?: number;
}

interface JobState {
  readonly definition: JobDefinition;
  schedule: JobSchedule;
  enabled: boolean;
  active: JobAttempt | null;
  timer: unknown;
  nextDueAt: number | null;
}

interface JobAttempt {
  /** Both the handler and its terminal run record have settled. */
  readonly settled: Promise<void>;
  /** This attempt owns the next tick after it or an overlapping tick used the slot. */
  reschedule: boolean;
}

type JobResult = Pick<JobRun, "status" | "error" | "summary">;

function requirePositiveInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new RangeError(`${field} must be a positive integer`);
  }
  return value;
}

function scheduleOf(job: JobDefinition): JobSchedule {
  const hasInterval = job.everyMs !== undefined;
  const hasCron = job.cron !== undefined;
  if (hasInterval === hasCron) {
    throw new TypeError(`job ${job.id} must name exactly one of everyMs and cron`);
  }
  if (hasInterval) {
    return { kind: "interval", everyMs: requirePositiveInteger(job.everyMs, `job ${job.id} everyMs`), cron: null };
  }
  if (typeof job.cron !== "string" || job.cron.trim().length === 0) {
    throw new TypeError(`job ${job.id} cron must be a non-empty string`);
  }
  // Parse now so a bad expression fails at composition, not at 03:00.
  nextDue(job.cron, 0);
  return { kind: "cron", everyMs: null, cron: job.cron.trim() };
}

/** The default sink is the shared event stream, with the job as its subject. */
function eventStreamSink(event: JobEvent): void {
  appendEvent({
    type: event.type,
    actor: "core:jobs",
    at: event.at,
    subjectKind: "job",
    subjectId: event.jobId,
    runId: event.runId,
    payload: event.payload,
  });
}

export class JobScheduler {
  private readonly states: readonly JobState[];
  private readonly byId: ReadonlyMap<string, JobState>;
  private readonly store: JobRunStore;
  private readonly clock: SchedulerClock;
  private readonly setTimer: SchedulerSetTimer;
  private readonly clearTimer: SchedulerClearTimer;
  private readonly sink: JobEventSink;
  private readonly logger: Logger;
  private readonly defaultTimeoutMs: number | undefined;
  private started = false;
  private scheduleGeneration = 0;
  private shuttingDown = false;
  private reconciledAnnounced = false;
  private stoppedAtIso: string | null = null;

  constructor(options: JobSchedulerOptions) {
    const rawJobs: unknown = options.jobs;
    if (!Array.isArray(rawJobs)) throw new TypeError("jobs must be an array");
    const jobs = options.jobs;
    if (jobs.length === 0) throw new RangeError("a scheduler needs at least one job");
    this.store = options.store;
    this.clock = options.clock ?? Date.now;
    this.setTimer = options.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
    this.clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    this.sink = options.emit ?? eventStreamSink;
    this.logger = options.logger ?? loggerFor("jobs");
    this.defaultTimeoutMs =
      options.defaultTimeoutMs === undefined
        ? undefined
        : requirePositiveInteger(options.defaultTimeoutMs, "defaultTimeoutMs");

    const ids = new Set<string>();
    this.states = jobs.map((job) => {
      if (typeof job.id !== "string" || !JOB_ID_PATTERN.test(job.id)) {
        throw new TypeError(`job id must match ${JOB_ID_PATTERN} (got ${String(job.id)})`);
      }
      if (typeof job.label !== "string" || job.label.trim().length === 0) {
        throw new TypeError(`job ${job.id} label must be a non-empty string`);
      }
      if (typeof job.handler !== "function") {
        throw new TypeError(`job ${job.id} handler must be a function`);
      }
      if (job.timeoutMs !== undefined) {
        requirePositiveInteger(job.timeoutMs, `job ${job.id} timeoutMs`);
      }
      if (ids.has(job.id)) throw new TypeError(`job id ${job.id} appears twice`);
      ids.add(job.id);
      return {
        definition: job,
        schedule: scheduleOf(job),
        enabled: job.enabled !== false,
        active: null,
        timer: null,
        nextDueAt: null,
      };
    });
    this.byId = new Map(this.states.map((state) => [state.definition.id, state]));
  }

  isRunning(): boolean {
    return this.started;
  }

  /** When the scheduler last stopped in this process, or null while running. */
  stoppedAt(): string | null {
    return this.stoppedAtIso;
  }

  /**
   * Apply the effective per-job configuration without rebuilding a handler.
   *
   * The handler is the expensive, stateful half: `download-poll` keeps a grab
   * manager between ticks. Replacing definitions here would reset that memory
   * every time an unrelated settings row was saved, so this only changes the
   * timer state and the persisted due slot.
   *
   * A job that is currently running is allowed to finish. If it was enabled
   * when it started, `reschedule` makes it arm the next slot after it settles
   * with whatever cadence is in force then.
   */
  configure(updates: readonly JobConfiguration[]): void {
    if (this.shuttingDown) throw new Error("the job scheduler is shutting down");
    for (const update of updates) {
      const state = this.byId.get(update.id);
      if (state === undefined) throw new RangeError(`job ${update.id} is not registered`);
      const everyMs =
        update.everyMs === undefined
          ? undefined
          : requirePositiveInteger(update.everyMs, `job ${update.id} everyMs`);
      if (everyMs !== undefined && state.schedule.kind !== "interval") {
        throw new TypeError(`job ${update.id} is cron-scheduled; it has no editable interval`);
      }
      const enabledChanged = state.enabled !== update.enabled;
      const scheduleChanged =
        everyMs !== undefined && state.schedule.kind === "interval" && state.schedule.everyMs !== everyMs;
      if (!enabledChanged && !scheduleChanged) continue;

      if (scheduleChanged && state.schedule.kind === "interval") {
        state.schedule = { kind: "interval", everyMs, cron: null };
      }
      state.enabled = update.enabled;

      if (!state.enabled) {
        if (state.timer !== null) {
          this.clearTimer(state.timer);
          state.timer = null;
        }
        state.nextDueAt = null;
        if (state.active !== null) state.active.reschedule = false;
        this.store.clearDue(state.definition.id);
        continue;
      }

      if (!this.started) {
        // Nothing is armed while the scheduler is stopped. Clearing the slot
        // keeps a cadence change from firing at the old time on the next start.
        this.store.clearDue(state.definition.id);
        continue;
      }

      if (state.active !== null) {
        // The next slot belongs after this attempt, not beside it.
        if (state.timer !== null) {
          this.clearTimer(state.timer);
          state.timer = null;
        }
        state.nextDueAt = null;
        state.active.reschedule = true;
        this.store.clearDue(state.definition.id);
      } else {
        this.schedule(state);
      }
    }
  }

  /**
   * Start the schedule. `runOnStart` jobs run first and are awaited, so a test
   * that awaits `start()` has already seen them; every job's first timed
   * attempt is scheduled after that.
   *
   * A stored slot from a previous process is honoured: a future slot is armed
   * where it stands, a claimed past slot is spent and the schedule moves on,
   * and a planned-but-never-claimed past slot runs once now.
   */
  async start(): Promise<void> {
    if (this.started || this.shuttingDown) return;
    this.started = true;
    this.stoppedAtIso = null;
    const generation = ++this.scheduleGeneration;
    this.announceInterrupted();

    const immediate = this.states.filter((state) => state.definition.runOnStart === true);
    await Promise.all(immediate.map((state) => this.execute(state, false)));
    if (!this.started || generation !== this.scheduleGeneration) return;

    const now = this.clock();
    const overdue: { state: JobState; dueAt: number }[] = [];
    for (const state of this.states) {
      if (!state.enabled) {
        // A disabled job keeps its history but owns no future slot; drop any
        // slot a previous process planned before the switch was turned off.
        this.store.clearDue(state.definition.id);
        continue;
      }
      if (state.definition.runOnStart === true) {
        this.scheduleSafely(state);
        continue;
      }
      const due = this.store.dueOf(state.definition.id);
      if (due === null || due.claimedAt !== null) {
        // A claimed slot is spent even if its run was interrupted; repeating it
        // would be the duplicate the claim exists to prevent.
        this.scheduleSafely(state);
      } else if (due.dueAt > now) {
        this.arm(state, due.dueAt);
      } else {
        overdue.push({ state, dueAt: due.dueAt });
      }
    }

    await Promise.all(overdue.map(({ state, dueAt }) => this.execute(state, true, dueAt)));
  }

  /** Turn runs a dead process left behind into one visible `job.failed` each. */
  private announceInterrupted(): void {
    if (this.reconciledAnnounced) return;
    this.reconciledAnnounced = true;
    const reconciled = this.store.reconciledOnOpen;
    if (reconciled.length === 0) return;
    this.logger.warn("a previous process left job runs unfinished; they are recorded as interrupted", {
      count: reconciled.length,
    });
    for (const run of reconciled) {
      this.emit({
        type: JOB_FAILED_EVENT,
        jobId: run.jobId,
        runId: run.id,
        at: run.finishedAt ?? isoTime(this.clock()),
        payload: { status: "failed", reason: INTERRUPTED_RUN_ERROR, interrupted: true },
      });
    }
  }

  /** Stop future attempts. An attempt already running is allowed to finish. */
  stop(): void {
    if (this.started) this.stoppedAtIso = isoTime(this.clock());
    this.started = false;
    for (const state of this.states) {
      if (state.active !== null) state.active.reschedule = false;
      if (state.timer !== null) {
        this.clearTimer(state.timer);
        state.timer = null;
      }
      state.nextDueAt = null;
    }
  }

  /** Close admission permanently and wait for actual work, not just the timeout result. */
  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    this.stop();
    await Promise.all(
      this.states.flatMap((state) => (state.active === null ? [] : [state.active.settled])),
    );
  }

  /**
   * Run one job outside its schedule. Resolves with the run that was written,
   * including a `skipped` run when the job is already in flight.
   */
  async runNow(jobId: string): Promise<JobRun> {
    if (this.shuttingDown) throw new Error("the job scheduler is shutting down");
    const state = this.byId.get(jobId);
    if (state === undefined) throw new RangeError(`job ${jobId} is not registered`);
    return this.execute(state, false);
  }

  list(): JobInfo[] {
    return this.states.map((state) => ({
      id: state.definition.id,
      label: state.definition.label,
      description: state.definition.description,
      schedule: state.schedule,
      enabled: state.enabled,
      settings: state.definition.settings ?? null,
      timeoutMs: state.definition.timeoutMs ?? this.defaultTimeoutMs ?? null,
      nextDue: state.nextDueAt === null ? null : isoTime(state.nextDueAt),
      running: state.active !== null,
      lastRun: this.store.last(state.definition.id),
    }));
  }

  private emit(event: JobEvent): void {
    try {
      this.sink(event);
    } catch (error) {
      // The run store already holds the evidence; an audit sink failure must
      // not turn a successful job into a failed one, but it must be visible.
      this.logger.warn("a job event could not be recorded", {
        type: event.type,
        jobId: event.jobId,
        runId: event.runId,
        reason: errorMessage(error),
      });
    }
  }

  private scheduleSafely(state: JobState): void {
    try {
      this.schedule(state);
    } catch (error) {
      // A store failure at boot must be visible, not an unhandled rejection in
      // a caller that did not await `start()`.
      this.logger.error("a job could not be scheduled after start", {
        jobId: state.definition.id,
        reason: errorMessage(error),
      });
    }
  }

  private schedule(state: JobState): void {
    if (!this.started || !state.enabled) return;
    const now = this.clock();
    const dueAt =
      state.schedule.kind === "interval"
        ? now + (state.schedule.everyMs as number)
        : nextDue(state.schedule.cron as string, now);
    this.store.planDue(state.definition.id, dueAt);
    this.arm(state, dueAt);
  }

  private arm(state: JobState, dueAt: number): void {
    if (state.timer !== null) this.clearTimer(state.timer);
    state.nextDueAt = dueAt;
    state.timer = this.setTimer(() => {
      state.timer = null;
      state.nextDueAt = null;
      void this.execute(state, true, dueAt).catch((error: unknown) => {
        this.logger.error("a scheduled job could not be recorded", {
          jobId: state.definition.id,
          reason: errorMessage(error),
        });
      });
    }, Math.max(0, dueAt - this.clock()));
  }

  private async execute(state: JobState, reschedule: boolean, dueAt?: number): Promise<JobRun> {
    const startedMs = this.clock();
    const startedAt = isoTime(startedMs);
    const job = state.definition;

    // The overlap check and the assignment below are one synchronous section:
    // no timer or HTTP request can interleave between them.
    if (state.active !== null) {
      const skipped: JobRun = {
        id: randomUUID(),
        jobId: job.id,
        startedAt,
        finishedAt: startedAt,
        status: "skipped",
        durationMs: 0,
        error: "the previous attempt is still running",
        summary: null,
      };
      // The slot arrived and was answered with a recorded skip; it must not be
      // caught up as "never claimed" by the next start.
      if (dueAt !== undefined) {
        this.store.claimDue(job.id, dueAt, skipped.id, startedAt);
        // A manual run normally leaves the timer alone. Once that timer has
        // fired, the in-flight run must arm the next slot when it settles.
        state.active.reschedule = true;
      }
      this.store.save(skipped);
      this.emit({
        type: JOB_FINISHED_EVENT,
        jobId: job.id,
        runId: skipped.id,
        at: startedAt,
        payload: { status: "skipped", reason: skipped.error },
      });
      return skipped;
    }

    const runId = randomUUID();
    const running: JobRun = {
      id: runId,
      jobId: job.id,
      startedAt,
      finishedAt: null,
      status: "running",
      durationMs: 0,
      error: null,
      summary: null,
    };
    // The claim precedes both the run row and the handler: a crash after this
    // line leaves a slot the next process must not fire a second time.
    if (dueAt !== undefined) this.store.claimDue(job.id, dueAt, runId, startedAt);
    this.store.save(running);

    const controller = new AbortController();
    const work = Promise.resolve()
      .then(() => job.handler({
        now: startedMs,
        signal: controller.signal,
        log: this.logger.child(`jobs.${job.id}`, { jobId: job.id, runId }),
        emit: (type, payload = {}) =>
          this.emit({ type, jobId: job.id, runId, at: isoTime(this.clock()), payload }),
      } satisfies JobContext))
      .then<JobResult, JobResult>(
        (value) => ({ status: "ok", error: null, summary: summaryOf(value) }),
        (error: unknown) => ({ status: "failed", error: errorMessage(error), summary: null }),
      );
    const reported = this.withTimeout(job, controller, work)
      .catch((error: unknown): JobResult => ({
        status: "failed",
        error: errorMessage(error),
        summary: null,
      }))
      .then((result): JobRun => {
        const finishedMs = this.clock();
        const finished = {
          ...running,
          ...result,
          finishedAt: isoTime(finishedMs),
          durationMs: Math.max(0, finishedMs - startedMs),
        };
        this.recordFinished(finished);
        return finished;
      });

    const active: JobAttempt = {
      reschedule,
      settled: Promise.allSettled([work, reported]).then(() => {
        state.active = null;
        if (active.reschedule) this.scheduleSafely(state);
      }),
    };
    state.active = active;

    const finished = await reported;
    if (finished.status !== "timed-out") await active.settled;
    return finished;
  }

  private recordFinished(finished: JobRun): void {
    try {
      this.store.save(finished);
    } catch (error) {
      this.logger.error("a job run could not be recorded", {
        jobId: finished.jobId,
        runId: finished.id,
        reason: errorMessage(error),
      });
    }
    // A successful poll is ordinary: its run row is the operational history,
    // and the event stream keeps only the attempts that need attention.
    if (finished.status === "ok") return;
    this.emit({
      type: finished.status === "failed" ? JOB_FAILED_EVENT : JOB_FINISHED_EVENT,
      jobId: finished.jobId,
      runId: finished.id,
      at: finished.finishedAt ?? isoTime(this.clock()),
      payload: {
        status: finished.status,
        durationMs: finished.durationMs,
        ...(finished.error === null ? {} : { error: finished.error }),
        ...(finished.summary === null ? {} : { summary: finished.summary }),
      },
    });
  }

  private async withTimeout(
    job: JobDefinition,
    controller: AbortController,
    work: Promise<JobResult>,
  ): Promise<JobResult> {
    const timeoutMs = job.timeoutMs ?? this.defaultTimeoutMs;
    if (timeoutMs === undefined) return work;

    let timer: unknown;
    const expired = new Promise<JobResult>((resolve) => {
      timer = this.setTimer(() => {
        resolve({ status: "timed-out", error: `no result within ${timeoutMs} ms`, summary: null });
        controller.abort(new Error(`job ${job.id} exceeded ${timeoutMs} ms`));
      }, timeoutMs);
    });
    try {
      return await Promise.race([work, expired]);
    } finally {
      if (timer !== undefined) this.clearTimer(timer);
    }
  }
}
