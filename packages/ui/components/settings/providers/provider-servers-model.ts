import type { ScanCandidate } from "../../scan";
import type { IntegrationInstanceView, MusicBrainzTenant } from "../../../lib/types";

export interface IntegrationsPayload {
  instances: IntegrationInstanceView[];
  envFallback: boolean;
}

export interface MediaItem {
  id: string;
  name: string;
  type: string;
  productionYear?: number;
  path?: string;
  providerIds: Record<string, string>;
  dateCreated?: string;
}

export interface TestResult {
  ok: boolean;
  kind?: string;
  error?: { kind: string; message: string; retryAfterMs?: number };
}

export interface SearchPayload {
  items: MediaItem[];
}

export interface FormState {
  id: string;
  kind: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  playlistUserId: string;
}

export const EMPTY_FORM: FormState = {
  id: "",
  kind: "",
  name: "",
  baseUrl: "",
  apiKey: "",
  playlistUserId: "",
};

export const CLIENTS_HREF = "/settings?scope=shared&category=downloads&tab=clients";

/**
 * The report in one sentence, said where the connection lives.
 *
 * MusicBrainz limits per source address, so a server behind the same house IP
 * shares our allowance. This is advice about a cause, not a gate: `unknown` is
 * said as "could not tell", never as "fine".
 */
export function tenantSentence(tenant: MusicBrainzTenant): string {
  if (tenant.verdict === "does-not-use") return "This server does not query MusicBrainz.";
  if (tenant.verdict === "unknown") {
    return `Could not tell whether this server queries MusicBrainz: ${
      tenant.reason ?? "it gave no answer"
    }.`;
  }
  const where = [
    tenant.plugins.length > 0 ? `plugin ${tenant.plugins.join(", ")}` : null,
    tenant.libraries.length > 0 ? `library ${tenant.libraries.join(", ")}` : null,
  ]
    .filter((value): value is string => value !== null)
    .join("; ");
  const what = where === ""
    ? "This server also queries MusicBrainz."
    : `This server also queries MusicBrainz (${where}).`;
  return `${what} Both of you share the 1 request/second limit for your address, so lookups here can be slower — turning its MusicBrainz provider off is the fix.`;
}

/** The origin a scan finding's host, port and optional path prefix compose. */
export function scanBaseUrl(candidate: ScanCandidate): string {
  return `http://${candidate.host}:${candidate.port}${candidate.basePath ?? ""}`;
}
