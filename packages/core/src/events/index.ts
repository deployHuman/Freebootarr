/**
 * Core event surface: persisted event vocabulary (`types.ts`), class/area
 * helpers (`classes.ts`), the append-only stream (`stream.ts`), its retention
 * and prune API (`cleanup.ts`) and the prune vocabulary leaf (`prune.ts`).
 *
 * The SQL storage layer stays in `packages/core/src/persist/events.ts`; the
 * dashboard mirrors `EVENT_TYPE` in `packages/ui/lib/events/constants.ts`.
 */

export * from "./types.js";
export * from "./classes.js";
export * from "./prune.js";
export * from "./stream.js";
export * from "./cleanup.js";
