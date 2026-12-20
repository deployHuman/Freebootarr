/**
 * One composition of the import sequence: intent → plan → place → record → commit.
 *
 * The HTTP route and the scheduled `import-poll` both perform the same steps,
 * and the recording rules are the part that must not drift. So both call
 * `runImport` and neither writes an import row itself: `recordImport` in the
 * core store is the one recording path, and it carries the same facts —
 * plan, placements, decision link, source, timestamps — for a manual request
 * and for a polled grab.
 *
 * `planImport` runs once in both modes: a dry run and an apply see the same
 * steps for the same filesystem state, and a dry run writes nothing at all.
 * Only an apply records an intent, places, records the library rows and
 * commits — and only an apply can fail. A failure is returned, never hidden in
 * a JSON field: the route reports it as a non-2xx, because "the command
 * succeeded and the file was not recorded" is the bug this module exists to
 * stop repeating (Sonarr/Sonarr#9385, #8900, #8647).
 *
 * Two request-wide facts are added here, before the planner sees anything,
 * because both come from the stored decision and the provider registry rather
 * than from the request body:
 *
 * - **The subject the decision approved**, as `ImportSubjectExpectation`, so
 *   the planner can refuse a file that is a different release. It is built for
 *   a single-file subject only — a movie, or a movie-shaped TV decision. An
 *   album's name is not a track's name, so a music decision never produces
 *   one: comparing the two would refuse every real album.
 * - **The client's path namespace**, through the provider's `pathMappings`,
 *   so a container that cannot see the client's path still reads the right
 *   file. A candidate that cannot be mapped becomes a refusal here and never
 *   reaches the planner; with no `clientId` the request is untouched.
 */

export { importLibraryRoot, subjectExpectationOf, withUpgradeIntent } from "./import-service/subject.js";
export type { UpgradeIntentOptions } from "./import-service/subject.js";
export type { ImportRunInput } from "./import-service/planning.js";
export { runImport } from "./import-service/run.js";
export { ImportPlanChangedError, importPlanToken } from "./import-service/result.js";
export type {
  ImportRecordingStatus,
  ImportRecordingView,
  ImportRunResult,
} from "./import-service/result.js";
