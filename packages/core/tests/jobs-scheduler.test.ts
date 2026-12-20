/**
 * The scheduler under an injected clock and timer pair: no test sleeps and no
 * assertion depends on how fast the machine is.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  JobScheduler,
  nextDue,
  UnsupportedCronError,
  type SchedulerClearTimer,
  type SchedulerSetTimer,
} from "../src/jobs/scheduler.js";
import { INTERRUPTED_RUN_ERROR, JobRunStore } from "../src/jobs/store.js";
import type { JobDefinition, JobEvent } from "../src/jobs/types.js";

const T0 = Date.parse("2026-12-04T12:00:00Z");
const root = fs.mkdtempSync(path.join(process.cwd(), ".tmp-jobs-scheduler-"));

process.on("exit", () => {
  fs.rmSync(root, { recursive: true, force: true });
});

interface FakeTimer {
  readonly id: number;
  readonly callback: () => void;
  readonly dueAt: number;
}

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function harness(start = T0) {
  let now = start;
  let nextId = 1;
  const timers = new Map<number, FakeTimer>();

  const clock = (): number => now;
  const setTimer: SchedulerSetTimer = (callback, ms) => {
    const id = nextId;
    nextId += 1;
    timers.set(id, { id, callback, dueAt: now + ms });
    return id;
  };
  const clearTimer: SchedulerClearTimer = (handle) => {
    timers.delete(Number(handle));
  };

  /** Fires every timer that comes due inside the window, in due order. */
  const advance = async (ms: number): Promise<void> => {
    const target = now + ms;
    for (;;) {
      const due = [...timers.values()]
        .filter((timer) => timer.dueAt <= target)
        .sort((left, right) => left.dueAt - right.dueAt || left.id - right.id)[0];
      if (due === undefined) break;
      timers.delete(due.id);
      now = Math.max(now, due.dueAt);
      due.callback();
      await flush();
    }
    now = target;
  };

  return { clock, setTimer, clearTimer, advance, timers, now: () => now };
}

function storeFor(name: string): JobRunStore {
  return new JobRunStore({ file: path.join(root, `${name}.json`) });
}

function job(overrides: Partial<JobDefinition> & Pick<JobDefinition, "id" | "handler">): JobDefinition {
  return {
    label: overrides.id,
    description: `${overrides.id} test job`,
    // A cron job must not also carry the default interval.
    ...(overrides.cron === undefined ? { everyMs: 60_000 } : {}),
    ...overrides,
  };
}

function events(sink: JobEvent[]): (event: JobEvent) => void {
  return (event) => sink.push(event);
}

test("start runs runOnStart jobs immediately and schedules the rest", async () => {
  const timer = harness();
  const calls: string[] = [];
  const seen: JobEvent[] = [];
  const scheduler = new JobScheduler({
    jobs: [
      job({ id: "every", everyMs: 1_000, handler: () => { calls.push("every"); } }),
      job({ id: "startup", everyMs: 5_000, runOnStart: true, handler: () => { calls.push("startup"); } }),
    ],
    store: storeFor("startup"),
    ...timer,
    emit: events(seen),
  });

  await scheduler.start();

  assert.deepEqual(calls, ["startup"]);
  const infos = scheduler.list();
  assert.equal(infos.find((info) => info.id === "every")?.nextDue, new Date(T0 + 1_000).toISOString());
  assert.equal(infos.find((info) => info.id === "startup")?.nextDue, new Date(T0 + 5_000).toISOString());

  await timer.advance(1_000);
  assert.deepEqual(calls, ["startup", "every"]);
  assert.deepEqual(seen, [], "a successful attempt appends no job event");

  scheduler.stop();
});

test("a successful attempt still emits the handler's own domain events", async () => {
  const timer = harness();
  const seen: JobEvent[] = [];
  const scheduler = new JobScheduler({
    jobs: [job({
      id: "working",
      handler: (context) => {
        context.emit("wanted.added", { itemId: "wanted-1" });
      },
    })],
    store: storeFor("domain-event"),
    ...timer,
    emit: events(seen),
  });

  const run = await scheduler.runNow("working");
  assert.equal(run.status, "ok");
  assert.deepEqual(
    seen.map((event) => [event.type, event.jobId, event.runId, event.payload]),
    [["wanted.added", "working", run.id, { itemId: "wanted-1" }]],
  );
});

test("an attempt that arrives while the same job runs is recorded as skipped", async () => {
  const timer = harness();
  const seen: JobEvent[] = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const scheduler = new JobScheduler({
    jobs: [job({
      id: "slow",
      handler: async () => {
        await gate;
        return { finished: true };
      },
    })],
    store: storeFor("overlap"),
    ...timer,
    emit: events(seen),
  });

  const first = scheduler.runNow("slow");
  await flush();
  assert.equal(scheduler.list()[0]?.running, true);

  const skipped = await scheduler.runNow("slow");
  assert.equal(skipped.status, "skipped");
  assert.match(skipped.error ?? "", /still running/);
  assert.equal(skipped.durationMs, 0);

  release();
  const finished = await first;
  assert.equal(finished.status, "ok");
  assert.deepEqual(finished.summary, { finished: true });
  assert.equal(scheduler.list()[0]?.running, false);

  const skippedEvent = seen.find((event) => event.payload.status === "skipped");
  assert.equal(skippedEvent?.type, "job.finished");
  assert.deepEqual(seen.map((event) => event.type), ["job.finished"]);
});

test("a timeout aborts the signal and records timed-out without waiting for the handler", async () => {
  const timer = harness();
  let signal: AbortSignal | null = null;
  const scheduler = new JobScheduler({
    jobs: [job({
      id: "bounded",
      timeoutMs: 100,
      handler: (context) => {
        signal = context.signal;
        return new Promise<void>((resolve) => {
          context.signal.addEventListener("abort", () => resolve(), { once: true });
        });
      },
    })],
    store: storeFor("timeout"),
    ...timer,
  });

  const pending = scheduler.runNow("bounded");
  await flush();
  assert.equal((signal as AbortSignal | null)?.aborted, false);

  await timer.advance(100);
  const run = await pending;

  assert.equal(run.status, "timed-out");
  assert.equal(run.error, "no result within 100 ms");
  assert.equal((signal as AbortSignal | null)?.aborted, true);
});

test("a handler error is a failed run, not a broken scheduler", async () => {
  const timer = harness();
  const seen: JobEvent[] = [];
  let calls = 0;
  const scheduler = new JobScheduler({
    jobs: [job({
      id: "flaky",
      handler: () => {
        calls += 1;
        throw new Error("boom");
      },
    })],
    store: storeFor("failed"),
    ...timer,
    emit: events(seen),
  });

  const failed = await scheduler.runNow("flaky");
  assert.equal(failed.status, "failed");
  assert.equal(failed.error, "boom");

  const second = await scheduler.runNow("flaky");
  assert.equal(second.status, "failed");
  assert.equal(calls, 2);
  assert.deepEqual(seen.map((event) => event.type), ["job.failed", "job.failed"]);
});

test("runNow bypasses the schedule and leaves the pending tick where it was", async () => {
  const timer = harness();
  let calls = 0;
  const scheduler = new JobScheduler({
    jobs: [job({ id: "poll", everyMs: 60_000, handler: () => { calls += 1; } })],
    store: storeFor("runnow"),
    ...timer,
  });

  await scheduler.start();
  assert.equal(timer.timers.size, 1);

  const run = await scheduler.runNow("poll");
  assert.equal(run.status, "ok");
  assert.equal(calls, 1);
  assert.equal(timer.timers.size, 1, "the scheduled tick must survive a manual run");
  assert.equal(scheduler.list()[0]?.nextDue, new Date(T0 + 60_000).toISOString());

  await timer.advance(59_999);
  assert.equal(calls, 1);
  await timer.advance(1);
  assert.equal(calls, 2);

  scheduler.stop();
});

test("a scheduled tick skipped during a manual run leaves the next tick attached", async () => {
  const timer = harness();
  const store = storeFor("manual-overlap");
  let calls = 0;
  let release = (): void => undefined;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const scheduler = new JobScheduler({
    jobs: [job({
      id: "poll",
      everyMs: 1_000,
      handler: () => {
        calls += 1;
        return calls === 1 ? pending : undefined;
      },
    })],
    store,
    ...timer,
    emit: () => undefined,
  });

  await scheduler.start();
  await timer.advance(400);
  const manual = scheduler.runNow("poll");
  await timer.advance(600);
  const skipped = store.last("poll");
  assert.equal(skipped?.status, "skipped");
  assert.equal(store.dueOf("poll")?.runId, skipped?.id, "the overlap consumed the due slot");
  assert.equal(calls, 1);
  assert.equal(timer.timers.size, 0, "there is no second handler while the manual one runs");

  await timer.advance(300);
  release();
  assert.equal((await manual).status, "ok");
  assert.equal(scheduler.list()[0]?.nextDue, new Date(T0 + 2_300).toISOString());
  await timer.advance(1_000);
  assert.equal(calls, 2, "the next scheduled tick was not lost");
  scheduler.stop();
});

test("a timed-out scheduled run still owns its slot until its handler actually settles", async () => {
  const timer = harness();
  const store = storeFor("timeout-overlap");
  const seen: JobEvent[] = [];
  let calls = 0;
  let finish = (): void => undefined;
  const pending = new Promise<void>((resolve) => { finish = resolve; });
  const scheduler = new JobScheduler({
    jobs: [job({
      id: "poll",
      everyMs: 1_000,
      handler: async () => {
        calls += 1;
        if (calls !== 1) return;
        // This handler deliberately ignores the abort signal.
        await pending;
        throw new Error("late failure");
      },
    })],
    defaultTimeoutMs: 100,
    store,
    ...timer,
    emit: events(seen),
  });

  await scheduler.start();
  await timer.advance(1_100);
  const timedOut = store.last("poll");
  assert.equal(timedOut?.status, "timed-out");
  assert.equal(scheduler.list()[0]?.running, true);
  assert.equal((await scheduler.runNow("poll")).status, "skipped");

  await timer.advance(3_000);
  assert.equal(calls, 1, "neither timer nor manual request started more work");
  finish();
  await flush();
  assert.equal(scheduler.list()[0]?.running, false);
  assert.deepEqual(
    seen.filter((event) => event.runId === timedOut?.id).map((event) => event.type),
    ["job.finished"],
    "a late rejection did not replace the recorded timeout",
  );

  await timer.advance(1_000);
  assert.equal(calls, 2);
  assert.equal(store.last("poll")?.status, "ok");
  scheduler.stop();
});

test("stop clears every timer and prevents further attempts", async () => {
  const timer = harness();
  let calls = 0;
  const scheduler = new JobScheduler({
    jobs: [job({ id: "poll", everyMs: 1_000, handler: () => { calls += 1; } })],
    store: storeFor("stop"),
    ...timer,
  });

  await scheduler.start();
  assert.equal(scheduler.isRunning(), true);
  assert.equal(timer.timers.size, 1);

  scheduler.stop();
  assert.equal(scheduler.isRunning(), false);
  assert.equal(timer.timers.size, 0);
  assert.equal(scheduler.list()[0]?.nextDue, null);

  await timer.advance(10_000);
  assert.equal(calls, 0);

  await scheduler.start();
  assert.equal(scheduler.isRunning(), true);
  scheduler.stop();
});

test("stop during a startup run leaves an overdue slot for the next start", async () => {
  const timer = harness();
  const store = storeFor("stop-during-start");
  store.planDue("overdue", T0 - 1);
  let release = (): void => undefined;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  let caughtUp = 0;
  const scheduler = new JobScheduler({
    jobs: [
      job({ id: "startup", runOnStart: true, handler: () => pending }),
      job({ id: "overdue", handler: () => { caughtUp += 1; } }),
    ],
    store,
    ...timer,
    emit: () => undefined,
  });

  const starting = scheduler.start();
  scheduler.stop();
  release();
  await starting;
  assert.equal(caughtUp, 0);
  assert.equal(timer.timers.size, 0);
  assert.equal(store.dueOf("overdue")?.claimedAt, null);

  await scheduler.start();
  assert.equal(caughtUp, 1);
  scheduler.stop();
});

test("a cron job is scheduled at the next matching minute and reschedules after it runs", async () => {
  const timer = harness();
  let calls = 0;
  const scheduler = new JobScheduler({
    jobs: [job({ id: "cron", cron: "*/5 * * * *", handler: () => { calls += 1; } })],
    store: storeFor("cron"),
    ...timer,
  });

  await scheduler.start();
  assert.equal(scheduler.list()[0]?.nextDue, "2026-12-04T12:05:00.000Z");

  await timer.advance(5 * 60_000);
  assert.equal(calls, 1);
  assert.equal(scheduler.list()[0]?.nextDue, "2026-12-04T12:10:00.000Z");

  scheduler.stop();
});

test("nextDue covers the four supported forms and is strictly after the given instant", () => {
  const at = (iso: string): number => Date.parse(iso);
  const due = (expression: string, from: string): string => new Date(nextDue(expression, at(from))).toISOString();

  assert.equal(due("*/5 * * * *", "2026-12-04T12:02:00Z"), "2026-12-04T12:05:00.000Z");
  assert.equal(due("*/5 * * * *", "2026-12-04T12:05:00Z"), "2026-12-04T12:10:00.000Z");
  assert.equal(due("0 3 * * *", "2026-12-04T12:00:00Z"), "2026-12-05T03:00:00.000Z");
  assert.equal(due("0 3 * * *", "2026-12-04T02:59:30Z"), "2026-12-04T03:00:00.000Z");
  assert.equal(due("15,45 * * * *", "2026-12-04T12:20:00Z"), "2026-12-04T12:45:00.000Z");
  assert.equal(due("15,45 * * * *", "2026-12-04T12:45:00Z"), "2026-12-04T13:15:00.000Z");
  assert.equal(due("0 0 29 2 *", "2026-03-01T00:00:00Z"), "2028-02-29T00:00:00.000Z");
  assert.equal(due("0 0 * * 1", "2026-12-04T12:00:00Z"), "2026-12-07T00:00:00.000Z");
});

test("an unsupported or unsatisfiable expression is refused with a typed error", () => {
  const refused = [
    "60 * * * *",
    "* 24 * * *",
    "*/0 * * * *",
    "*/60 * * * *",
    "1-5 * * * *",
    "0 3 * *",
    "0 0 31 2 *",
    "",
  ];

  for (const expression of refused) {
    assert.throws(
      () => nextDue(expression, T0),
      (error: unknown) => UnsupportedCronError.is(error),
      `${JSON.stringify(expression)} should be refused`,
    );
  }

  const timer = harness();
  assert.throws(
    () => new JobScheduler({
      jobs: [job({ id: "bad", cron: "0 3 * *", handler: () => undefined })],
      store: storeFor("badcron"),
      ...timer,
    }),
    (error: unknown) => UnsupportedCronError.is(error),
  );
});

test("the scheduler refuses a duplicate id and a job with two schedules", () => {
  const timer = harness();
  const handler = (): void => undefined;

  assert.throws(
    () => new JobScheduler({
      jobs: [
        job({ id: "twice", handler }),
        job({ id: "twice", handler }),
      ],
      store: storeFor("duplicate"),
      ...timer,
    }),
    /appears twice/,
  );

  assert.throws(
    () => new JobScheduler({
      jobs: [job({ id: "both", everyMs: 1_000, cron: "0 3 * * *", handler })],
      store: storeFor("both"),
      ...timer,
    }),
    /exactly one of everyMs and cron/,
  );
});

test("an unknown job is refused, not invented", async () => {
  const timer = harness();
  const scheduler = new JobScheduler({
    jobs: [job({ id: "known", handler: () => undefined })],
    store: storeFor("unknown"),
    ...timer,
  });

  await assert.rejects(() => scheduler.runNow("missing"), RangeError);
});

interface StoredDocument {
  readonly runs: { readonly id: string; readonly status: string }[];
  readonly schedules: Record<string, { readonly claimedAt: string | null; readonly runId: string | null }>;
}

test("a scheduled attempt claims its slot before the handler runs", async () => {
  const file = path.join(root, "claim-before-handler.json");
  const timer = harness();
  const captured: StoredDocument[] = [];
  const scheduler = new JobScheduler({
    jobs: [job({
      id: "claim",
      everyMs: 1_000,
      handler: () => {
        captured.push(JSON.parse(fs.readFileSync(file, "utf8")) as StoredDocument);
      },
    })],
    store: new JobRunStore({ file }),
    ...timer,
    emit: events([]),
  });

  await scheduler.start();
  await timer.advance(1_000);

  const document = captured[0];
  assert.ok(document !== undefined, "the handler must have run once");
  const claim = document.schedules.claim;
  assert.ok(claim !== undefined, "the slot must be recorded");
  assert.equal(typeof claim.claimedAt, "string", "the claim precedes the handler");
  assert.equal(typeof claim.runId, "string");
  assert.equal(document.runs[0]?.status, "running", "the handler sees its own running row");
  scheduler.stop();
});

test("a restart does not repeat a claimed slot and runs the next one once", async () => {
  const file = path.join(root, "restart.json");
  const firstTimer = harness(T0);
  const firstStore = new JobRunStore({ file, clock: () => firstTimer.now() });
  const hang = new Promise<void>(() => undefined);
  let firstCalls = 0;
  const first = new JobScheduler({
    jobs: [job({
      id: "restart",
      everyMs: 60_000,
      handler: async () => {
        firstCalls += 1;
        await hang;
      },
    })],
    store: firstStore,
    ...firstTimer,
    emit: events([]),
  });

  await first.start();
  await firstTimer.advance(60_000);
  assert.equal(firstCalls, 1);
  const interrupted = firstStore.last("restart");
  assert.equal(interrupted?.status, "running");
  const claim = firstStore.dueOf("restart");
  assert.equal(claim?.dueAt, T0 + 60_000);
  assert.notEqual(claim?.claimedAt, null);

  // Dropped without stop(): the running row and its claim are exactly what a
  // process that died mid-run leaves behind.
  const secondTimer = harness(firstTimer.now());
  const secondStore = new JobRunStore({ file, clock: () => secondTimer.now() });
  assert.equal(secondStore.reconciledOnOpen.length, 1);
  const seen: JobEvent[] = [];
  let secondCalls = 0;
  const second = new JobScheduler({
    jobs: [job({
      id: "restart",
      everyMs: 60_000,
      handler: () => {
        secondCalls += 1;
        return { restarted: true };
      },
    })],
    store: secondStore,
    ...secondTimer,
    emit: events(seen),
  });

  await second.start();
  assert.equal(secondCalls, 0, "the claimed slot must not run twice");
  assert.equal(second.list()[0]?.nextDue, new Date(T0 + 120_000).toISOString());
  assert.equal(
    seen.some((event) => event.type === "job.failed" && event.runId === interrupted?.id),
    true,
    "the interruption is emitted, not only stored",
  );

  await secondTimer.advance(60_000);
  assert.equal(secondCalls, 1, "exactly one run on the next tick");
  const history = secondStore.list({ jobId: "restart" });
  assert.equal(history.length, 2);
  assert.equal(history[0]?.status, "ok");
  assert.equal(history[1]?.status, "failed");
  assert.equal(history[1]?.error, INTERRUPTED_RUN_ERROR);
  second.stop();
});

test("a slot planned but never claimed runs once on the next start", async () => {
  const file = path.join(root, "overdue.json");
  const store = new JobRunStore({ file, clock: () => T0 });
  store.planDue("late", T0);

  const timer = harness(T0 + 5_000);
  let calls = 0;
  const scheduler = new JobScheduler({
    jobs: [job({ id: "late", everyMs: 60_000, handler: () => { calls += 1; } })],
    store,
    ...timer,
    emit: events([]),
  });

  await scheduler.start();
  assert.equal(calls, 1, "one catch-up run, not zero and not two");
  assert.equal(scheduler.list()[0]?.nextDue, new Date(T0 + 65_000).toISOString());
  scheduler.stop();
});

test("a disabled job owns no slot and never ticks", async () => {
  const timer = harness();
  let calls = 0;
  const scheduler = new JobScheduler({
    jobs: [job({
      id: "off",
      everyMs: 1_000,
      enabled: false,
      handler: () => { calls += 1; },
    })],
    store: storeFor("disabled"),
    ...timer,
    emit: events([]),
  });

  await scheduler.start();
  const info = scheduler.list()[0];
  assert.equal(info?.enabled, false);
  assert.equal(info?.nextDue, null);
  assert.equal(timer.timers.size, 0, "a disabled job arms no timer");

  await timer.advance(5_000);
  assert.equal(calls, 0);
  scheduler.stop();
});

test("configure disables a job and re-enables it on the next interval, not immediately", async () => {
  const timer = harness();
  let calls = 0;
  const scheduler = new JobScheduler({
    jobs: [job({ id: "poll", everyMs: 60_000, handler: () => { calls += 1; } })],
    store: storeFor("configure"),
    ...timer,
    emit: events([]),
  });

  await scheduler.start();
  assert.equal(scheduler.list()[0]?.nextDue, new Date(T0 + 60_000).toISOString());

  // The same values are a no-op: a save of an unrelated setting must not move
  // the next due time.
  scheduler.configure([{ id: "poll", enabled: true, everyMs: 60_000 }]);
  assert.equal(scheduler.list()[0]?.nextDue, new Date(T0 + 60_000).toISOString());

  scheduler.configure([{ id: "poll", enabled: false }]);
  assert.equal(scheduler.list()[0]?.enabled, false);
  assert.equal(scheduler.list()[0]?.nextDue, null);
  assert.equal(timer.timers.size, 0);
  assert.equal(scheduler.list()[0]?.lastRun, null);

  await timer.advance(120_000);
  assert.equal(calls, 0);

  scheduler.configure([{ id: "poll", enabled: true, everyMs: 30_000 }]);
  assert.equal(scheduler.list()[0]?.enabled, true);
  assert.equal(scheduler.list()[0]?.nextDue, new Date(T0 + 150_000).toISOString());

  await timer.advance(30_000);
  assert.equal(calls, 1);
  scheduler.stop();
});

test("a cadence change while a run is in flight arms the new interval after it settles", async () => {
  const timer = harness();
  let calls = 0;
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const scheduler = new JobScheduler({
    jobs: [job({
      id: "slow",
      everyMs: 1_000,
      handler: async () => {
        calls += 1;
        await gate;
      },
    })],
    store: storeFor("cadence-in-flight"),
    ...timer,
    emit: events([]),
  });

  await scheduler.start();
  await timer.advance(1_000);
  assert.equal(calls, 1);

  scheduler.configure([{ id: "slow", enabled: true, everyMs: 5_000 }]);
  release();
  await flush();
  await flush();

  assert.equal(scheduler.list()[0]?.nextDue, new Date(T0 + 6_000).toISOString());
  await timer.advance(5_000);
  assert.equal(calls, 2);
  release();
  scheduler.stop();
});

test("runNow still runs a disabled job", async () => {
  const timer = harness();
  const scheduler = new JobScheduler({
    jobs: [job({
      id: "off",
      everyMs: 1_000,
      enabled: false,
      handler: () => ({ ran: true }),
    })],
    store: storeFor("run-now-disabled"),
    ...timer,
    emit: events([]),
  });

  const run = await scheduler.runNow("off");
  assert.equal(run.status, "ok");
  assert.deepEqual(run.summary, { ran: true });
  assert.equal(scheduler.list()[0]?.nextDue, null);
  scheduler.stop();
});

test("stoppedAt records the stop and start clears it", async () => {
  const timer = harness();
  const scheduler = new JobScheduler({
    jobs: [job({ id: "clock", everyMs: 60_000, handler: () => undefined })],
    store: storeFor("stopped-at"),
    ...timer,
    emit: events([]),
  });

  assert.equal(scheduler.stoppedAt(), null);
  await scheduler.start();
  assert.equal(scheduler.stoppedAt(), null);
  scheduler.stop();
  assert.equal(scheduler.stoppedAt(), new Date(T0).toISOString());
  await scheduler.start();
  assert.equal(scheduler.stoppedAt(), null);
  scheduler.stop();
});
