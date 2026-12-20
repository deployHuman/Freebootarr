import { num, textOf } from "./spec.js";

/**
 * The provider registry's secret storage.
 *
 * Both fields are structural: the settings store's group list is owned
 * elsewhere, so an operator-editable key would have to appear there first.
 * The environment override for the key is `FREEBOOTARR_PROVIDER_KEY`; the
 * file is the fallback for an install that has no secret store.
 */
export const registry = Object.freeze({
  secretKeyFile: textOf(
    null,
    "provider-secrets.key",
    "File under the state directory holding the 32-byte key that seals every stored credential. Created 0600 with a random value on the first sealed write when FREEBOOTARR_PROVIDER_KEY is unset; earlier keys are archived under keys/ during a rotation.",
  ),
  maxSecretLength: num(
    null,
    8_192,
    16,
    65_536,
    "Longest provider secret accepted; a passphrase or API key is not a file.",
  ),
});
