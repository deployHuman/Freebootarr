/**
 * Test-connection: prove an endpoint answers, and say what it said.
 *
 * The contract is "never throws". A caller is a technician pressing a button
 * or a script checking health; both need a typed answer, and neither can act on
 * an exception that carries an upstream body. Failures therefore come back as
 * `{ ok: false, code, message }`, with the message scrubbed of every stored
 * secret and every URL query string before it leaves this module.
 *
 * An indexer is asked for its capabilities: that is the shared HTTP client's
 * path, it proves authentication and reachability, and the caps document is
 * exactly what a caller wants to see ("it declares tv and movie, max 100").
 * A freshly built adapter has no caps cache, so the answer is from the wire.
 *
 * A download client is asked to test itself, then for a hash it cannot hold.
 * `test()` proves the address and the credential; the port promises `null` for
 * "absent", so the second answer proves the listing endpoint works and that
 * absence is still a value rather than an invented state. Nothing is added: a
 * connection test must not leave a torrent behind.
 */

import { ClientError } from "../clients/types.js";
import { HttpError } from "../http/types.js";
import { IndexerError } from "../indexers/types.js";
import { instantiateProvider, type InstantiateOptions } from "./instantiate.js";
import {
  CANONICAL_CLIENT_STATES,
  CONNECTION_PROBE_HASH,
  ProviderRegistryError,
  ProviderUnavailableError,
  redactProviderError,
  type ProviderKind,
  type ProviderTestCode,
  type ProviderTestFailure,
  type ProviderTestResult,
  type ProviderWithSecrets,
} from "./types.js";
import { messageOf } from "../errors.js";

function clientCode(error: ClientError): ProviderTestCode {
  switch (error.kind) {
    case "auth":
      return "auth";
    case "unavailable":
      return "unreachable";
    case "rate-limited":
      return "rate-limited";
    case "unsupported":
      return "unsupported";
    case "rejected":
    case "no-category":
      return "rejected";
  }
}

function indexerCode(error: IndexerError): ProviderTestCode {
  switch (error.kind) {
    case "auth":
      return "auth";
    case "unavailable":
      return "unreachable";
    case "rate-limited":
      return "rate-limited";
    case "unsupported":
      return "unsupported";
    case "invalid-response":
    case "gone":
      return "invalid-response";
  }
}

function httpCode(error: HttpError): ProviderTestCode {
  switch (error.kind) {
    case "auth":
      return "auth";
    case "unreachable":
    case "blocked-host":
      return "unreachable";
    case "rate-limited":
      return "rate-limited";
    case "unsupported":
      return "unsupported";
    case "invalid-response":
    case "too-large":
    case "redirect-limited":
      return "invalid-response";
  }
}

interface Classified {
  code: ProviderTestCode;
  message: string;
  retryAfterMs: number | null;
}

function classify(error: unknown): Classified {
  if (error instanceof ProviderUnavailableError) {
    return { code: "unavailable-implementation", message: error.message, retryAfterMs: null };
  }
  if (ProviderRegistryError.is(error)) {
    const code: ProviderTestCode =
      error.code === "secret-unreadable"
        ? "secret-unreadable"
        : error.code === "invalid-config"
          ? "invalid-config"
          : "internal";
    return { code, message: error.message, retryAfterMs: null };
  }
  if (ClientError.is(error)) {
    return { code: clientCode(error), message: error.message, retryAfterMs: error.retryAfterMs };
  }
  if (IndexerError.is(error)) {
    return { code: indexerCode(error), message: error.message, retryAfterMs: error.retryAfterMs };
  }
  if (HttpError.is(error)) {
    return { code: httpCode(error), message: error.message, retryAfterMs: error.retryAfterMs };
  }
  if (error instanceof TypeError || error instanceof RangeError) {
    // Constructors refuse bad options with a TypeError; that is a configuration
    // answer, not a server fault.
    return { code: "invalid-config", message: error.message, retryAfterMs: null };
  }
  return {
    code: "internal",
    message: messageOf(error),
    retryAfterMs: null,
  };
}

export async function testProviderConnection(
  provider: ProviderWithSecrets,
  options: InstantiateOptions = {},
): Promise<ProviderTestResult> {
  const record = provider.record;
  const clock = options.now ?? (() => Date.now());
  const startedAt = clock();
  const secrets = Object.values(provider.secrets);

  const failure = (
    kind: ProviderKind,
    code: ProviderTestCode,
    message: string,
    retryAfterMs: number | null = null,
  ): ProviderTestFailure => ({
    ok: false,
    providerId: record.id,
    kind,
    code,
    message: redactProviderError(message, secrets),
    retryAfterMs,
    elapsedMs: Math.max(0, clock() - startedAt),
  });

  try {
    const built = instantiateProvider(provider, options);

    if (built.kind === "indexer") {
      // A connection test must ask the endpoint, never a cache: `capabilities()`
      // honours the TTL (and can serve a snapshot from a previous process), so a
      // "test" answered from either would prove nothing
      // about the tracker today. `test()` refreshes, then the read is the
      // document that refresh just stored.
      await built.indexer.test();
      const capabilities = await built.indexer.capabilities();
      return {
        ok: true,
        providerId: record.id,
        kind: "indexer",
        protocol: built.indexer.protocol,
        privacy: built.indexer.privacy,
        capabilities: {
          modes: { ...capabilities.modes },
          parameters: [...capabilities.parameters],
          limits: { ...capabilities.limits },
          categories: [...capabilities.categories],
        },
        elapsedMs: Math.max(0, clock() - startedAt),
      };
    }

    await built.client.test();
    const missing = await built.client.get(CONNECTION_PROBE_HASH);
    if (missing !== null) {
      return failure(
        "download-client",
        "invalid-response",
        `${record.name} returned an item for a hash it cannot hold; absence must be null`,
      );
    }

    return {
      ok: true,
      providerId: record.id,
      kind: "download-client",
      protocol: built.client.protocol,
      probe: { hash: CONNECTION_PROBE_HASH, lookup: "absent" },
      states: [...CANONICAL_CLIENT_STATES],
      elapsedMs: Math.max(0, clock() - startedAt),
    };
  } catch (error) {
    const classified = classify(error);
    return failure(
      record.kind,
      classified.code,
      classified.message,
      classified.retryAfterMs,
    );
  }
}
