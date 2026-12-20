/**
 * The registry as one object the HTTP layer can hold.
 *
 * `app.ts` constructs one service per process and passes it to the provider
 * router; the router is written against a structural port so it never imports
 * the package barrel. The service is the smallest object that satisfies it:
 * every method is a store call or a connection test, with no policy of its own.
 *
 * `test` is the only method that may need the network, and it always resolves:
 * a missing id becomes a typed `not-found` instead of an exception, because a
 * script checking a fleet must be able to tell "gone" from "broken".
 */

import { testProviderConnection } from "./connection.js";
import { instantiateProvider, type InstantiateOptions } from "./instantiate.js";
import { listImplementations } from "./implementations.js";
import { ProviderStore, type ProviderStoreOptions } from "./store.js";
import {
  ProviderRegistryError,
  type ProviderFilter,
  type ProviderImplementation,
  type ProviderInput,
  type ProviderKind,
  type ProviderTestResult,
  type ProviderUpdateInput,
  type ProviderView,
  type ProviderWithSecrets,
} from "./types.js";
import { messageOf } from "../errors.js";

export interface ProviderServiceOptions extends ProviderStoreOptions {
  /** Transport injection for `test`; a server test passes a fake fetch. */
  readonly instantiate?: InstantiateOptions;
}

export class ProviderService {
  readonly store: ProviderStore;
  readonly #instantiate: InstantiateOptions;

  constructor(options: ProviderServiceOptions = {}) {
    this.store = new ProviderStore(options);
    this.#instantiate = options.instantiate ?? {};
  }

  list(filter: ProviderFilter = {}): ProviderView[] {
    return this.store.list(filter);
  }

  get(id: string): ProviderView | null {
    return this.store.get(id);
  }

  create(input: ProviderInput): ProviderView {
    return this.store.create(input);
  }

  update(id: string, input: ProviderUpdateInput): ProviderView {
    return this.store.update(id, input);
  }

  setEnabled(id: string, enabled: boolean): ProviderView {
    return this.store.setEnabled(id, enabled);
  }

  archive(id: string): ProviderView {
    return this.store.archive(id);
  }

  implementations(kind?: ProviderKind): readonly ProviderImplementation[] {
    return listImplementations(kind);
  }

  async test(id: string): Promise<ProviderTestResult> {
    let provider: ProviderWithSecrets | null;
    try {
      provider = this.store.withSecrets(id);
    } catch (error) {
      // Opening the secret is part of the test: a key that no longer matches
      // is an answer, not an exception escaping into the route's 500.
      return {
        ok: false,
        providerId: id,
        kind: this.store.get(id)?.kind ?? null,
        code:
          ProviderRegistryError.is(error) && error.code === "secret-unreadable"
            ? "secret-unreadable"
            : "internal",
        message: messageOf(error),
        retryAfterMs: null,
        elapsedMs: 0,
      };
    }

    if (provider === null) {
      return {
        ok: false,
        providerId: id,
        kind: null,
        code: "not-found",
        message: `provider ${id} does not exist`,
        retryAfterMs: null,
        elapsedMs: 0,
      };
    }
    return testProviderConnection(provider, this.#instantiate);
  }

  /** One row and the adapter it builds, for a caller that already checked it. */
  instantiate(id: string) {
    const provider = this.store.withSecrets(id);
    return provider === null ? null : instantiateProvider(provider, this.#instantiate);
  }
}
