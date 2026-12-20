/**
 * Stored credentials and the declared headers that carry them.
 *
 * A definition names the hole (`{apiKey}`) and the login field; the values come
 * from the provider row and never from the document.
 */

import { IndexerError } from "../../types.js";
import type { DefinitionCredential, IndexerDefinition } from "../types.js";

export type DefinitionCredentials = Readonly<Partial<Record<DefinitionCredential, string>>>;

/**
 * The stored credential a login field asks for, or a refusal naming it.
 *
 * `twoFactor` is the one that may be absent: a site with 2FA optional expects
 * its field with an empty value, and sends that itself. A site that requires it
 * answers with its failure page, which is the honest outcome rather than a
 * refusal invented here.
 */
export function credentialFor(
  credentials: DefinitionCredentials,
  name: DefinitionCredential,
  owner: string,
): string {
  const value = credentials[name];
  if (name === "twoFactor") return value ?? "";
  if (name === "apiKey") {
    if (value === undefined || value.trim().length === 0) {
      throw new IndexerError("auth", `${owner} needs an API key to search, and none is stored`);
    }
    return value.trim();
  }
  if (value === undefined || value.trim().length === 0) {
    throw new IndexerError("auth", `${owner} needs a ${name} to log in, and none is stored`);
  }
  return value;
}

/**
 * The definition's headers, with `{apiKey}` filled from the stored secret.
 *
 * UNIT3D-style APIs authenticate with `Authorization: Bearer <key>`, not a
 * query parameter. The document stays secret-free: it names the hole, and the
 * value never appears in the file, the listing or a search report. A key with a
 * newline is refused rather than allowed to become a second header.
 */
export function declaredHeaders(
  definition: IndexerDefinition,
  owner: string,
  credentials: DefinitionCredentials,
): Record<string, string> {
  const declared = definition.request.headers ?? {};
  const filled: Record<string, string> = {};
  for (const [name, value] of Object.entries(declared)) {
    if (!value.includes("{apiKey}")) {
      filled[name] = value;
      continue;
    }
    const key = credentialFor(credentials, "apiKey", owner);
    if (/[\r\n]/.test(key)) {
      throw new IndexerError("auth", `${owner}: the stored apiKey contains a line break`);
    }
    filled[name] = value.replaceAll("{apiKey}", key);
  }
  return filled;
}
