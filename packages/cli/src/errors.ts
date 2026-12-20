/**
 * Error classes that map 1:1 onto the CLI's exit codes.
 *
 * Keeping the mapping here, rather than in each command, is what stops a
 * command from deciding that a failed request was "probably fine".
 */

/** The caller passed something the CLI cannot accept. Exit 2. */
export class UsageError extends Error {
  readonly status = 2;

  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

/** The API answered with a non-2xx response. Exit 1. */
export class ApiError extends Error {
  readonly status: number;
  /**
   * The server's `error.details`, when it sent one.
   *
   * A refusal is a list of `{field, code, message}` — the definition validator
   * returns 22 possible codes — and a CLI that printed only the envelope's
   * summary would tell an operator "refused" and nothing about which field. The
   * field is optional because most routes send no details at all.
   */
  readonly details: unknown;

  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
  }
}

/** No HTTP response at all: refused connection, DNS failure or timeout. Exit 3. */
export class UnreachableError extends Error {
  readonly status = 0;

  constructor(message: string) {
    super(message);
    this.name = "UnreachableError";
  }
}

/** A local failure the caller can act on, with no HTTP status of its own. Exit 1. */
export class CliError extends Error {
  readonly status: number;

  constructor(message: string, status = 0) {
    super(message);
    this.name = "CliError";
    this.status = status;
  }
}

/**
 * Format any thrown value as a message without ever throwing itself. The UI has
 * the same boundary helper (`errorText` in `packages/ui/lib/api.ts`); the CLI
 * cannot import core or UI, so it keeps its own mirror.
 */
export function messageOf(error: unknown, fallback = "unknown error"): string {
  if (error instanceof Error) return error.message;
  try {
    return String(error);
  } catch {
    return fallback;
  }
}
