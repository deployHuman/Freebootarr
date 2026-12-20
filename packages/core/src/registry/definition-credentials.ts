/**
 * The credentials a site definition can need, described once.
 *
 * Two screens ask for them — the generic "Stored site definition" form and the
 * one built for each shipped site — so the labels and the help live here rather
 * than being written twice and drifting. `required` is *not* here: whether a
 * document needs a credential is a fact about that document, and the helper
 * below derives it from what the document actually reads.
 */

import {
  DEFINITION_CREDENTIALS,
  type DefinitionCredential,
  type IndexerDefinition,
} from "../indexers/definition/types.js";
import type { ProviderSecretSpec } from "./types.js";

/** Kept as an alias for the registry form; the definition vocabulary is the home. */
export const DEFINITION_CREDENTIAL_ORDER = DEFINITION_CREDENTIALS;
export type DefinitionCredentialField = DefinitionCredential;

const CREDENTIAL_FIELDS: Readonly<
  Record<DefinitionCredentialField, { readonly label: string; readonly help: string }>
> = Object.freeze({
  username: {
    label: "Username",
    help: "The sign-in name the site's login form takes.",
  },
  password: {
    label: "Password",
    help: "The sign-in password. Stored encrypted and never returned.",
  },
  twoFactor: {
    label: "Alt 2FA token",
    help: "Only when 2FA is enabled on the account; leave it empty otherwise.",
  },
  apiKey: {
    label: "API key",
    help: "From the site's own account settings — the key its API accepts.",
  },
});

/** The four the generic form offers, all optional because the site is unknown. */
export function definitionCredentials(): readonly ProviderSecretSpec[] {
  return DEFINITION_CREDENTIAL_ORDER.map((field) => ({
    field,
    ...CREDENTIAL_FIELDS[field],
    required: false,
  }));
}

/**
 * The credentials one document reads, and only those.
 *
 * A login names its fields in `auth.fields`; the API key is the `{apiKey}` hole
 * in its path or a header. Anything else would be a form asking for a value the
 * interpreter never uses — and a permanently disabled Add button for it.
 * `twoFactor` is never required: a site with optional 2FA still accepts an empty
 * field, while a site that mandates it answers with its own failure page.
 */
export function definitionSecrets(definition: IndexerDefinition): readonly ProviderSecretSpec[] {
  const used = new Set<DefinitionCredentialField>();
  for (const credential of Object.values(definition.auth?.fields ?? {})) used.add(credential);
  const keyHole = "{apiKey}";
  if (
    definition.request.path.includes(keyHole) ||
    Object.values(definition.request.headers ?? {}).some((value) => value.includes(keyHole))
  ) {
    used.add("apiKey");
  }
  return DEFINITION_CREDENTIAL_ORDER.filter((field) => used.has(field)).map((field) => ({
    field,
    ...CREDENTIAL_FIELDS[field],
    required: field !== "twoFactor",
  }));
}
