/**
 * The one line a diagnostic path can still write when it is the thing that
 * failed.
 *
 * A sink cannot report its own failure through itself — the failed sink is the
 * destination — so every sink, and the logger that owns them, writes one
 * prefixed line to stderr instead. Four modules had pasted the same two
 * functions; they are here once so a fifth sink cannot paste a different one.
 *
 * The prefix is `[logs]` for all of them: stderr is shared with the migration
 * output and the shell that started the process, so a line has to say who is
 * speaking.
 */

/** Write one prefixed line to stderr; a failing stderr is not a second failure. */
export function report(message: string): void {
  try {
    process.stderr.write(`[logs] ${message}\n`);
  } catch {
    // stderr itself is gone; there is nothing safe left to write to.
  }
}

