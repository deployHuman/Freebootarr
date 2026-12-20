/**
 * Provider-wide pacing: one queue per *host*, not per client.
 *
 * Three modules in this app talk to MusicBrainz and each was correct on its own:
 * the metadata provider owns a `SerialThrottle`, the new-release source paces its
 * pages, and the artist-genre sweep has its own pace and breaker. The sum of three
 * polite clients is one impolite address, which is what MusicBrainz measures:
 * *"MusicBrainz measures the request rate for the whole source address and sheds
 * load with 503s when it is exceeded"* (`wanted/sources/releases.ts`, and the
 * same fact is why the provider exists at all rather than a proxy).
 *
 * The rule that follows is the project's one-home rule applied to a queue: a
 * provider is a **host**, and every caller that reaches it shares one pace. This
 * module is that home, and `processThrottle` already exists to hold it — so a
 * second consumer gets the same object rather than a second queue.
 *
 * It also carries the persisted block: before a caller is admitted, the store is
 * asked whether the provider is still paused. That check is why a crash loop
 * cannot make a rate limit worse, and it is one read, not a timer.
 */

import { CONFIG } from "./config/index.js";
import {
  processThrottle,
  resetProcessThrottles,
  SerialThrottle,
  type SerialThrottleOptions,
} from "./http/throttle.js";
import {
  blockReasonFor,
  defaultBlockMs,
  readProviderBlock,
  recordProviderBlock,
  type ProviderBlock,
  type ProviderBlockReason,
} from "./persist/provider-blocks.js";
import type { ProviderErrorKind } from "./metadata/types.js";

/**
 * The key a provider's queue is filed under.
 *
 * A provider id, not a host: one provider row is one configured endpoint, and a
 * host may serve several independent ones. The shared case is the default id —
 * four callers of MusicBrainz all ask for `provider:musicbrainz`.
 */
export function providerPacer(
  providerId: string,
  options: SerialThrottleOptions = {},
): SerialThrottle {
  return processThrottle(`provider:${providerId}`, options);
}

/**
 * The one queue for a **host**, which is what a rate limit is measured against.
 *
 * `providerPacer` keys on a provider id, which is right for a registry row: one
 * row is one configured endpoint. This app has a different case — three modules
 * reach `musicbrainz.org` with three different ids, or none — and MusicBrainz
 * measures the request rate for the whole *source address*. So the shared key
 * for a metadata host is its hostname.
 *
 * That is the whole fix for "we are the only client on this IP, so why are we
 * rate-limited": every caller that reaches the same host now joins the same
 * queue, because the queue is what the provider measures.
 */
export function providerQueueFor(baseUrl: string, options: SerialThrottleOptions = {}): SerialThrottle {
  let host = baseUrl;
  try {
    host = new URL(baseUrl).host.toLowerCase();
  } catch {
    // An unparseable base URL is not a pacing question; the request will fail
    // with a better message than this function could give.
  }
  // A caller that supplies **its own clock** gets its own queue. A shared
  // singleton cannot honour an injected clock: the first caller to touch a host
  // would freeze its clock into the queue for the rest of the process, which is
  // how a test ends up asserting about a real timer it never created. In
  // production nothing injects a clock, so every caller shares — which is the
  // whole point of keying by host.
  if (options.clock !== undefined) return new SerialThrottle(options);
  return processThrottle(`host:${host}`, options);
}

export interface ProviderRefusalInput {
  readonly kind: ProviderErrorKind;
  readonly status: number | null;
  readonly retryAfterMs: number | null;
}

/**
 * Record what a refusal was, and return what a caller should tell a person.
 *
 * This is the attribution the tree was missing: three refusals that look alike
 * over the wire now land in three different words, and the words travel with the
 * provider error so a decision, a log line and a CLI listing can all say whether
 * the install was too fast, the service was unwell, or the address was refused.
 */
export function attributeRefusal(
  providerId: string,
  input: ProviderRefusalInput,
  now: number = Date.now(),
): ProviderBlock | null {
  const reason = blockReasonFor(input);
  if (reason === null) return null;

  const waitMs =
    input.retryAfterMs !== null && input.retryAfterMs > 0
      ? input.retryAfterMs
      : defaultBlockMs(reason);

  return recordProviderBlock({
    providerId,
    until: now + waitMs,
    reason,
    status: input.status,
    retryAfterMs: input.retryAfterMs,
    now,
  });
}

/**
 * The pause still in force, if any — the cheap check a caller makes first.
 *
 * Returned rather than thrown so a caller can decide what a paused provider means
 * for its own work: a discovery run skips the source and keeps the run, while a
 * single lookup refuses. The decision belongs to the caller; the fact belongs
 * here.
 */
export function providerPause(providerId: string, now: number = Date.now()): ProviderBlock | null {
  return readProviderBlock(providerId, now);
}

/**
 * Wait out a persisted pause before a paced call starts.
 *
 * Capped by the same ceiling the transport uses, so a stored instant from a
 * clock that jumped cannot park a queue for ever. The in-memory throttle owns the
 * spacing; this owns the ban.
 */
export async function waitOutPause(
  providerId: string,
  options: {
    readonly now?: () => number;
    readonly sleep?: (ms: number) => Promise<void>;
    readonly ceilingMs?: number;
  } = {},
): Promise<ProviderBlock | null> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref()));
  const pause = readProviderBlock(providerId, now());
  if (pause === null) return null;

  const wait = pause.until - now();
  const ceiling = options.ceilingMs ?? CONFIG.http.timeoutMs.default * 4;
  await sleep(Math.min(Math.max(wait, 0), ceiling));
  return pause;
}

/**
 * Test isolation, in the same shape `resetIndexerPacers` uses: a real process
 * never clears a live queue, and a test that injects its own clock must not
 * inherit the interval another test happened to create first.
 */
export function resetProviderQueues(): void {
  resetProcessThrottles("host:");
}

/** The reason vocabulary, re-exported so a caller never spells one by hand. */
export type { ProviderBlock, ProviderBlockReason };
