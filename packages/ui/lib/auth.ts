/**
 * The dashboard's API token, and the one storage key that holds it.
 *
 * ## sessionStorage, not localStorage
 *
 * `localStorage` survives the browser closing and is shared by every tab and
 * every script on the origin, so a bearer token there is one XSS, one shared
 * laptop or one forgotten tab away from a stranger holding the API. It can
 * also mint more tokens. `sessionStorage` dies with the tab and is not shared,
 * so the credential cannot outlive the session that entered it. The cost is
 * re-pasting once per tab, which is the right price for something that can
 * escalate. Do not "improve" this to `localStorage` for convenience.
 *
 * It is still readable by any script on this origin. The token is never
 * logged: only transport and explicit recovery from a failed bootstrap
 * storage write need to read it. When storage is unavailable, the current
 * page can keep the token in memory instead of pretending it was saved.
 *
 * ## Why the notifications live here
 *
 * `api.ts` is the module that learns a token was refused, and `AuthGate` is the
 * component that must ask for one. Neither may import the other: the gate would
 * drag the API surface into a static render, and `api.ts` has no business
 * knowing that a component exists. The module that owns the key owns the two
 * facts that go with it — the token changed, and the server refused it — so
 * both sides subscribe here instead of growing a second channel.
 */

const TOKEN_KEY = "freebootarr.apiToken";

type Listener = () => void;

export type TokenPersistence = "none" | "tab" | "memory";

interface TokenSession {
  readonly token: string | null;
  readonly persistence: TokenPersistence;
}

const tokenListeners = new Set<Listener>();
const unauthorizedListeners = new Set<Listener>();
let current: TokenSession | null = null;
let generation = 0;

/**
 * The static export is rendered in Node, where `sessionStorage` does not
 * exist, and a browser can have storage disabled by policy. Both are "there is
 * no place to keep a token", never an exception from a getter.
 */
function storage(): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function notify(listeners: Set<Listener>): void {
  // Copied first so a listener that unsubscribes mid-notify cannot skip the
  // next one, and isolated so a broken subscriber cannot fail the caller.
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // A listener's failure is not the token's.
    }
  }
}

function storedToken(): string | null {
  let value: string | null;
  try {
    value = storage()?.getItem(TOKEN_KEY) ?? null;
  } catch {
    return null;
  }
  return value === null || value.trim().length === 0 ? null : value;
}

/** The current tab credential; a cleared or replaced token never falls back to a stale value. */
export function getToken(): string | null {
  return current === null ? storedToken() : current.token;
}

export function tokenPersistence(): TokenPersistence {
  return current?.persistence ?? (storedToken() === null ? "none" : "tab");
}

/** Identity of the credential on an individual request; never the credential itself. */
export function tokenGeneration(): number {
  return generation;
}

function updateSession(token: string | null, persistence: TokenPersistence): TokenPersistence {
  current = { token, persistence };
  generation += 1;
  notify(tokenListeners);
  return persistence;
}

/** Use this token in the current tab; report whether it will survive a reload. */
export function setToken(token: string): TokenPersistence {
  const trimmed = token.trim();
  if (trimmed.length === 0) {
    clearToken();
    return "none";
  }
  try {
    const target = storage();
    if (target !== null) {
      target.setItem(TOKEN_KEY, trimmed);
      return updateSession(trimmed, "tab");
    }
  } catch {
    // The credential remains available in this page, not in persistent storage.
  }
  return updateSession(trimmed, "memory");
}

/** Forget this page's token; false means a saved tab credential could not be cleared. */
export function clearToken(): boolean {
  const target = storage();
  let removed = false;
  try {
    if (target !== null) {
      target.removeItem(TOKEN_KEY);
      removed = true;
    }
  } catch {
    // Do not reuse a refused persistent credential for the rest of this page.
  }
  updateSession(null, "none");
  return removed;
}

/** Fires after `setToken` and `clearToken`. Returns the unsubscribe. */
export function onTokenChange(listener: Listener): () => void {
  tokenListeners.add(listener);
  return () => {
    tokenListeners.delete(listener);
  };
}

/** Fires when the server answered 401. Returns the unsubscribe. */
export function onUnauthorized(listener: Listener): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

/**
 * Called by `api.ts` for a 401 and by nothing else. The token is left in place
 * on purpose: a typo and an expired token look identical to the server, and a
 * store that clears itself turns "paste it again" into "paste a fresh one".
 */
export function reportUnauthorized(requestGeneration: number): void {
  if (requestGeneration === generation) notify(unauthorizedListeners);
}
