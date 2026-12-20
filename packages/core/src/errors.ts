/**
 * The ways this codebase names an unknown failure.
 *
 * Five modules had grown their own copy of "format an error" and three had
 * their own "is this errno". The copies were not identical — one printed
 * `Name: message`, one printed the message, one printed `code: message` — so
 * the same refusal read differently depending on which layer produced it, and
 * a fix to one copy never reached the others.
 *
 * The home is here rather than in `import/` or `logs/` because the callers
 * span both: the log sinks need the richest form, the import guard needs the
 * bare message, and the errno readers need the code. A helper's home is decided
 * by its callers.
 *
 * Nothing here throws: each takes `unknown` and answers a string or a boolean,
 * because that is the only shape an error from an `await` actually has.
 */

/** The errno a call failed with, or null when it carried none. */
export function errnoOf(error: unknown): string | null {
  const code = (error as { readonly code?: unknown } | null | undefined)?.code;
  return typeof code === "string" ? code : null;
}

/** The message a person reads, without a class name in front of it. */
export function messageOf(error: unknown, fallback = "unknown error"): string {
  if (error instanceof Error) return error.message;
  try {
    return String(error);
  } catch {
    // A throwing toString() is not worth a second failure inside a log path.
    return fallback;
  }
}

/** The Error itself, or a safe Error carrying a printable message for a non-Error. */
export function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(messageOf(error));
}

/** The form a diagnostic line uses: `TypeError: x is not a function`. */
export function describeError(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return messageOf(error);
}

/**
 * Whether an errno means "there is nothing at this path".
 *
 * `ENOTDIR` counts: a target a file occupies where a directory would have to
 * be is a path with nothing at it, not a read failure.
 */
export function isMissing(error: unknown): boolean {
  const code = errnoOf(error);
  return code === "ENOENT" || code === "ENOTDIR";
}
