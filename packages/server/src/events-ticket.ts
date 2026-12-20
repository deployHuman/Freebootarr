/**
 * `POST /api/events/ticket` and the redemption the event stream needs.
 *
 * ## The problem this exists for
 *
 * A browser `EventSource` cannot send an `Authorization` header. With
 * `auth.enabled` on, the guard in front of every `/api/` route refuses
 * `GET /api/events/stream`, and it is right to: the stream is the same record
 * the JSON feed serves. The way out is not to weaken the guard, and it is not
 * to put the token in the URL — a URL is kept in browser history, written to
 * proxy logs, copied into chat and captured in screenshots.
 *
 * So the dashboard — already authenticated by its header — mints a **ticket**:
 * an opaque random value with a lifetime measured in seconds, usable exactly
 * once, worth nothing anywhere else. The stream accepts a ticket *in place of*
 * a token for one connection. The ticket is deleted the moment it is presented,
 * so a URL that leaks afterwards has already spent its only use, and a ticket
 * grants one stream — not the API. It is not a token and cannot mint one.
 *
 * ## Why the store lives here and not in core
 *
 * A ticket is not a record. It grants one connection to one process's stream,
 * it is never audited, and it must die when the process does: a credential with
 * a 60-second life that survives a restart outlives the thing it was minted
 * for. Keeping it in memory also keeps it off the single SQLite writer — a
 * stream connect is not a write, and the deployment is one server process, so
 * the process is the honest scope. A table would need a migration, a pruner and
 * a write per stream connect to buy durability nobody wants.
 *
 * ## Bounded by expiry, not by a cap
 *
 * `mint` prunes everything past its deadline before it inserts, so the map holds
 * at most one TTL window of mints. That is bounded for the same reason the
 * endpoint is: minting needs a token, and a token holder can already ask the
 * server for much more expensive things. A hard cap would need a number with no
 * meaning and an eviction policy that can refuse a legitimate dashboard.
 *
 * ## What this module never does
 *
 * It never logs a ticket value. The value is not a token, but a log is a
 * permanently readable place and there is no diagnostic that needs it: the
 * refusal reason and the fact of a mint are enough. It never issues a ticket as
 * a side effect of reading, and it never puts one in a URL itself — the client
 * that asked for it does that, and only that client knows why.
 */

import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { loggerFor, type Logger } from "@freebootarr/core";
import type { AuthGuard } from "./auth.js";
import { EVENTS_STREAM_PATH } from "./events-stream.js";
import { requireMethod, send } from "./http.js";

/** 32 bytes of randomness, base64url encoded. Not a bearer token; see above. */
const TICKET_BYTES = 32;

export const EVENTS_TICKET_PATH = "/api/events/ticket";

export interface EventsTicketOptions {
  /**
   * How long a minted ticket stays redeemable. Required, with no default: the
   * number is an operational one and its home is `CONFIG.events`, passed in by
   * the composition like every other timing in this server.
   */
  readonly ttlMs: number;
  /** Millisecond clock; a test advances it instead of sleeping. */
  readonly clock?: () => number;
  readonly logger?: Logger;
}

/** The one answer `POST /api/events/ticket` returns. */
export interface IssuedTicket {
  /** The opaque value. It is returned once and never logged. */
  readonly ticket: string;
  /** ISO timestamp; the client uses it to know when to ask for another. */
  readonly expiresAt: string;
}

/** Why a presented ticket did not admit the request. */
export type TicketRefusal = "missing" | "unknown" | "expired";

export type TicketRedemption =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: TicketRefusal };

export interface EventsTicketStore {
  mint(): IssuedTicket;
  /** Spends the ticket: a success deletes it, and a second attempt is `unknown`. */
  redeem(presented: string | null): TicketRedemption;
  /** Live tickets; the test uses it to prove expiry actually removes one. */
  liveCount(): number;
}

export function createEventsTicketStore(options: EventsTicketOptions): EventsTicketStore {
  const { ttlMs } = options;
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new RangeError("ttlMs must be a positive finite number");
  }
  const clock = options.clock ?? Date.now;
  const logger = options.logger ?? loggerFor("auth");
  const live = new Map<string, number>();

  const prune = (now: number): void => {
    for (const [value, expiresAt] of live) {
      if (expiresAt <= now) live.delete(value);
    }
  };

  return {
    mint() {
      const now = clock();
      prune(now);
      const value = randomBytes(TICKET_BYTES).toString("base64url");
      const expiresAt = now + ttlMs;
      live.set(value, expiresAt);
      // The count and the deadline, never the value.
      logger.debug("events stream ticket minted", { ttlMs, live: live.size });
      return { ticket: value, expiresAt: new Date(expiresAt).toISOString() };
    },

    redeem(presented) {
      if (presented === null || presented.length === 0) {
        return { ok: false, reason: "missing" };
      }
      const expiresAt = live.get(presented);
      if (expiresAt === undefined) {
        logger.warn("events stream ticket refused", { reason: "unknown" });
        return { ok: false, reason: "unknown" };
      }
      // Deleted before the expiry check, not after: a spent ticket must not be
      // revivable by a clock that happens to move backwards, and a second
      // attempt with the same string must never succeed.
      live.delete(presented);
      if (expiresAt <= clock()) {
        logger.warn("events stream ticket refused", { reason: "expired" });
        return { ok: false, reason: "expired" };
      }
      return { ok: true };
    },

    liveCount() {
      prune(clock());
      return live.size;
    },
  };
}

export interface EventsTicketDeps {
  readonly tickets: EventsTicketStore;
  /** The same guard the parent mounts; it owns credential extraction and 401/403. */
  readonly auth: AuthGuard;
}

/**
 * `POST /api/events/ticket`.
 *
 * The caller is authenticated with the header it already uses — the guard
 * checks it, nothing here parses credentials. Mount this router **before** the
 * blanket `/api/` guard, exactly like the token routes, because that guard
 * derives its scope from the method: a POST would be checked as `write`, and a
 * ticket buys one read-only stream, which is what `read` already covers. A
 * read-only token can poll `GET /api/events`; refusing it the live feed would
 * make this route reject an operator who is allowed to read the same rows.
 *
 * With `auth.enabled` off the guard admits every request and the route still
 * answers, so the no-auth path is unchanged: the dashboard mints a ticket it
 * does not strictly need, and the stream accepts it.
 */
export function handleEventsTicket(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  _method: string,
  deps: EventsTicketDeps,
): boolean {
  if (path !== EVENTS_TICKET_PATH) return false;
  if (!requireMethod(request, response, ["POST"])) return true;

  const outcome = deps.auth.require(request, url, "read");
  if (!outcome.ok) {
    deps.auth.deny(response, outcome);
    return true;
  }

  send(response, 201, deps.tickets.mint());
  return true;
}

/**
 * Whether the blanket guard may stand aside for this request.
 *
 * One rule, one place: only `GET` on the stream path, only while the guard is
 * enabled, and only with a ticket that is spent right here. Everything else
 * still needs a token — this returns `false` for every other path and method,
 * and with the guard off it returns `false` too, because the guard already
 * admits the request and a ticket should not be spent for nothing.
 *
 * The app calls this immediately before its guard:
 *
 * ```ts
 * if (path.startsWith("/api/") && !ticketAdmitsStream(eventsTickets, url, path, method, authEnabled())) {
 * ```
 */
export function ticketAdmitsStream(
  tickets: EventsTicketStore,
  url: URL,
  path: string,
  method: string,
  enabled: boolean,
): boolean {
  if (!enabled) return false;
  if (method !== "GET" || path !== EVENTS_STREAM_PATH) return false;
  return tickets.redeem(url.searchParams.get("ticket")).ok;
}
