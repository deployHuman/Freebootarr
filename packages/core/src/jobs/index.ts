/**
 * Public surface of the job runner.
 *
 * The scheduler owns time, the store owns history and the planned slots, the
 * registry owns the manifest and generated settings keys for every shipped job,
 * and `defaults` applies handlers and runtime values. Nothing here reads
 * settings or opens a database directly except the default event sink, which is
 * the shared stream.
 */

export * from "./types.js";
// `cron.ts` surfaces through the scheduler's re-export, so `nextDue` is not
// exported twice under one barrel.
export * from "./scheduler.js";
export * from "./store.js";
export * from "./registry.js";
export * from "./defaults.js";
