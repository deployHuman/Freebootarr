/**
 * The encryption surface: what protects the stored credentials, and the three
 * operations an operator may need.
 *
 * The key itself is never returned, by any route, under any verb. A fingerprint
 * answers "is this the same key as my backup?" without being usable. Key export
 * is a host operation on the state directory, documented in
 * `docs/reference/encryption.md`, so no HTTP surface can hand it out.
 *
 * `GET` is cheap: counts come from the stored envelope shape plus the decrypt
 * failures recorded since start. `POST /verify` is the expensive pass, and it
 * is a POST because it decrypts everything and is deliberately explicit.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  inspectSecrets,
  listSecretTrouble,
  rotateSecrets,
  sealPendingSettings,
  secretSummary,
  defaultSecretStore,
} from "@freebootarr/core";
import { HttpError, dryRunOf, objectBody, readJson, requireMethod, send } from "./http.js";

export interface SecurityDeps {
  /** The cheap status. */
  summary?: () => unknown;
  /** The full decrypt pass. */
  inspect?: () => unknown;
  seal?: () => { sealed: string[] };
  rotate?: (options: { dryRun: boolean }) => unknown;
  adopt?: () => unknown;
  /** Whether a rotation is possible from inside the process. */
  rotationRefusal?: () => string | null;
}

export interface DefaultSecurityDepsOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
}

function rotationRefusal(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  const fromEnv = (env.FREEBOOTARR_PROVIDER_KEY ?? env.OVERTURE_PROVIDER_KEY ?? "").trim();
  return fromEnv.length === 0
    ? null
    : "the key is supplied by FREEBOOTARR_PROVIDER_KEY; rotate it where that secret is managed, or adopt it into a key file first";
}

const ROTATE_BODY_KEYS = new Set(["dryRun"]);

export function defaultSecurityDeps(options: DefaultSecurityDepsOptions = {}): SecurityDeps {
  const env = options.env ?? process.env;
  return {
    summary: () => {
      const summary = secretSummary();
      return {
        key: {
          source: summary.source,
          fingerprint: summary.fingerprint,
          keyFile: summary.keyFile,
          createdAt: summary.createdAt,
          archivedKeys: summary.archivedKeys,
          problem: summary.problem,
        },
        coverage: {
          sealed: summary.sealed,
          plaintext: summary.plaintext,
          unreadable: summary.unreadable,
          legacy: summary.legacy,
        },
        trouble: summary.trouble,
        rotation: rotationAnswer(env),
      };
    },
    inspect: () => {
      const report = inspectSecrets();
      return { ...report, rotation: rotationAnswer(env) };
    },
    seal: () => sealPendingSettings(),
    rotate: ({ dryRun }) => rotateSecrets({ dryRun }),
    adopt: () => defaultSecretStore().keyring.adopt(),
    rotationRefusal: () => rotationRefusal(env),
  };
}

function rotationAnswer(env: Readonly<Record<string, string | undefined>>): {
  allowed: boolean;
  reason: string | null;
} {
  const reason = rotationRefusal(env);
  return { allowed: reason === null, reason };
}

export async function handleSecurity(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  _method: string,
  deps: SecurityDeps = defaultSecurityDeps(),
): Promise<boolean> {
  if (!path.startsWith("/api/security/encryption")) return false;

  if (path === "/api/security/encryption") {
    if (!requireMethod(request, response, ["GET"])) return true;
    send(response, 200, deps.summary?.() ?? {});
    return true;
  }

  const action = path.slice("/api/security/encryption/".length);
  if (!requireMethod(request, response, ["POST"])) return true;

  switch (action) {
    case "verify":
      send(response, 200, deps.inspect?.() ?? {});
      return true;
    case "seal": {
      const result = deps.seal?.() ?? { sealed: [] };
      send(response, 200, result);
      return true;
    }
    case "rotate": {
      const refusal = deps.rotationRefusal?.() ?? null;
      if (refusal !== null) throw new HttpError(409, refusal);
      const dryRun = rotationDryRunOf(await readJson(request));
      try {
        send(response, 200, deps.rotate?.({ dryRun }) ?? {});
      } catch (error) {
        throw new HttpError(409, error instanceof Error ? error.message : String(error));
      }
      return true;
    }
    case "adopt": {
      // Adoption has nothing to do when no variable supplies the key.
      try {
        send(response, 200, deps.adopt?.() ?? {});
      } catch (error) {
        throw new HttpError(409, error instanceof Error ? error.message : String(error));
      }
      return true;
    }
    default:
      throw new HttpError(404, "not found");
  }
}

/** The body is one optional boolean; anything else is a caller error, not a rotation. */
function rotationDryRunOf(raw: unknown): boolean {
  if (raw === null || raw === undefined) return false;
  const body = objectBody(raw, "the body must be an object");
  for (const key of Object.keys(body)) {
    if (!ROTATE_BODY_KEYS.has(key)) throw new HttpError(400, `unknown field ${key}`);
  }
  return dryRunOf(body, { default: false });
}

/** What `/api/diagnostics` reports: no decryption, no value. */
export function describeSecrets(env: Readonly<Record<string, string | undefined>> = process.env): unknown {
  return defaultSecurityDeps({ env }).summary?.() ?? {};
}

export { listSecretTrouble };
