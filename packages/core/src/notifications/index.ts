/**
 * Public surface of the notification dispatcher.
 *
 * `dispatch.ts` owns the cursor semantics, the envelope and the shared-client
 * sender; `defaults.ts` owns the process composition used by the
 * `notifications-poll` job. The server router imports from the package barrel
 * and never from this directory directly.
 */

export * from "./dispatch.js";
export * from "./defaults.js";
