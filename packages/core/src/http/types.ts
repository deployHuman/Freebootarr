/**
 * The transport error vocabulary and request/response shapes.
 *
 * One closed list of failure kinds exists so an adapter never sniffs response
 * text or status codes to decide what happened: 401 is `auth` everywhere, a
 * feed that is not a feed is `invalid-response` everywhere, and a refused
 * origin is `blocked-host` everywhere. Adapters translate this list into their
 * own vocabulary; they do not re-derive it.
 *
 * `status` survives even when the kind is generic. A caller that treats a 404
 * on a release link as "gone" needs the number, but "gone" is a fact about
 * releases, not about HTTP, so it is deliberately not a kind here.
 */

export const HTTP_ERROR_KINDS = [
  "unreachable",
  "rate-limited",
  "auth",
  "invalid-response",
  "unsupported",
  "too-large",
  "redirect-limited",
  "blocked-host",
] as const;
export type HttpErrorKind = (typeof HTTP_ERROR_KINDS)[number];

export interface HttpErrorOptions {
  cause?: unknown;
  status?: number | null;
  retryAfterMs?: number | null;
  mayHaveLanded?: boolean;
}

/**
 * A refusal or failure that already knows what it is.
 *
 * Messages never carry a query string: an indexer URL routinely holds an
 * apikey, and an error that reaches a log, a journal entry or a UI must not
 * put it there.
 */
export class HttpError extends Error {
  readonly kind: HttpErrorKind;
  readonly status: number | null;
  readonly retryAfterMs: number | null;
  /** True when the request was sent and may have changed state on the server. */
  readonly mayHaveLanded: boolean;

  constructor(kind: HttpErrorKind, message: string, options: HttpErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "HttpError";
    this.kind = kind;
    this.status = options.status ?? null;
    this.retryAfterMs = options.retryAfterMs ?? null;
    this.mayHaveLanded = options.mayHaveLanded ?? false;
  }

  static is(error: unknown): error is HttpError {
    return error instanceof HttpError;
  }
}

export interface HttpRequest {
  /** Absolute, or resolved against the client's `baseUrl`. */
  readonly url: string;
  readonly method?: "GET" | "POST" | "PUT" | "DELETE" | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly body?: string | Uint8Array | undefined;
  /** Hard cap on the response body; exceeding it is `too-large`, not a truncation. */
  readonly maxBytes?: number | undefined;
  /** Only an idempotent request is retried. Defaults to true for GET. */
  readonly retryable?: boolean | undefined;
  /**
   * The request changes server state; a timeout then sets `mayHaveLanded`.
   * Defaults to true for every method but GET.
   */
  readonly mutating?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
  /**
   * `"manual"` returns a 3xx as a response instead of following it.
   *
   * A login needs the hop's `set-cookie` and the caller decides what to re-send;
   * following it first would discard the header that carries the session.
   */
  readonly redirects?: "follow" | "manual" | undefined;
}

export interface HttpResponse {
  readonly status: number;
  readonly headers: Headers;
  readonly bytes: Uint8Array;
  text(): string;
  json(): unknown;
}
