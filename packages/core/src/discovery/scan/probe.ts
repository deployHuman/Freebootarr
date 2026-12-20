/**
 * Probe orchestration: run one probe at one port over the host's transport
 * context, perform its single prefixed retry and return what it named.
 *
 * The transport itself lives in `transports.ts`; this module is the per-probe
 * policy between the catalogue's data and the host sweep.
 */

import type { ScanOperations } from "../transports.js";
import type { AppProbe, Evidence, ProbeObservation, ProbeRequest } from "../types.js";
import { addEvidence } from "./classify.js";

/**
 * Whether a request is worth repeating under the app's own name.
 *
 * A service behind a prefix (`/sabnzbd`, `/sonarr`) answers the root with a 404
 * or a redirect; anything else — a refusal, a 400, a body we could not read —
 * is not a suggestion that the app lives one directory down.
 */
function mayBePrefixed(probe: AppProbe, observation: ProbeObservation, path: string): boolean {
  if (probe.transport !== "http" || !observation.open) return false;
  if (path === `/${probe.id}` || path.startsWith(`/${probe.id}/`)) return false;
  const status = observation.status;
  return status === 404 || (status !== undefined && status >= 300 && status < 400);
}

/** What one port's probes found: the evidence they named, and the first answer. */
export interface PortOutcome {
  readonly evidence: readonly Evidence[];
  readonly answer: ProbeObservation | null;
}

/** The requests a probe makes, with the probe's own verb and body as defaults. */
function requestsOf(probe: AppProbe): ProbeRequest[] {
  return (probe.paths ?? [probe.path]).map((entry) =>
    typeof entry === "string"
      ? {
          path: entry,
          ...(probe.verb === undefined ? {} : { verb: probe.verb }),
          ...(probe.body === undefined ? {} : { body: probe.body }),
        }
      : entry,
  );
}

/** Everything a port's probes need from outside, resolved once per host. */
export interface ProbeContext {
  readonly scheme: string;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal | undefined;
  readonly http: NonNullable<ScanOperations["probeHttp"]>;
  readonly scgi: NonNullable<ScanOperations["probeScgi"]>;
}

/**
 * Run one probe at one port: its requests, the single prefixed retry, and the
 * evidence they named. The first answer is kept, so a port nothing identified
 * can still be reported as one unnamed answer.
 */
export async function probePort(
  host: string,
  port: number,
  probe: AppProbe,
  context: ProbeContext,
): Promise<PortOutcome> {
  let answer: ProbeObservation | null = null;

  const observe = async (request: ProbeRequest): Promise<ProbeObservation> => {
    context.signal?.throwIfAborted();
    return probe.transport === "scgi"
      ? context.scgi(host, port, request.path, context.timeoutMs, context.signal)
      : context.http(
          `${context.scheme}://${host}:${port}${request.path}`,
          context.timeoutMs,
          context.signal,
          {
            method: request.verb ?? "GET",
            ...(request.body === undefined ? {} : { body: request.body }),
          },
        );
  };

  const identify = (observation: ProbeObservation): Evidence | null => {
    // A redirect is a pointer, not a page. Its body is the redirect target
    // text, which reflects the path we asked for — a page that echoed
    // `/qbittorrent` would otherwise "name" qBittorrent. The status is still
    // useful: it is what sends the sweep to the prefixed retry below.
    if (isRedirect(observation)) return null;
    try {
      return probe.identify(observation);
    } catch {
      // A stranger's server may answer anything; a malformed body is "not this
      // app", never the end of a scan.
      return null;
    }
  };

  const send = async (
    request: ProbeRequest,
  ): Promise<{ observation: ProbeObservation; found: Evidence | null }> => {
    const observation = await observe(request);
    return { observation, found: identify(observation) };
  };

  const evidence: Evidence[] = [];
  for (const request of requestsOf(probe)) {
    const first = await send(request);
    if (first.observation.open && answer === null) answer = first.observation;
    if (first.found !== null) {
      addEvidence(evidence, first.found);
      continue;
    }
    // A service installed under its own name answers the root with a 404 or a
    // redirect: SABnzbd at `/sabnzbd`, Sonarr at `/sonarr`. One retry under
    // `/<id>` finds it — and only then, so a closed port and a router's 400 cost
    // nothing extra.
    if (!mayBePrefixed(probe, first.observation, request.path)) continue;
    const under = await send({ ...request, path: `/${probe.id}${request.path}` });
    if (under.observation.open && answer === null) answer = under.observation;
    if (under.found === null) continue;
    // The path we chose carries the app's own name, so a page that echoes the
    // URL would "name" every app in turn. Ask for a control path that carries
    // no app name; if the two answers differ only where their tokens appear,
    // this is a reflection and not the app.
    const control = await observe({ ...request, path: `/${ECHO_CONTROL}${request.path}` });
    if (isEcho(under.observation, control, probe.id, ECHO_CONTROL)) continue;
    addEvidence(evidence, {
      ...under.found,
      seen: `${under.found.seen} (under /${probe.id})`,
      basePath: `/${probe.id}`,
    });
  }
  return { evidence, answer };
}

/** A path segment that is not an app id, used to prove a prefixed hit is not an echo. */
const ECHO_CONTROL = "freebootarr-echo-probe";

function isRedirect(observation: ProbeObservation): boolean {
  const status = observation.status;
  return status !== undefined && status >= 300 && status < 400;
}

/** Whether two answers differ only where their own path token appears. */
function isEcho(
  probed: ProbeObservation,
  control: ProbeObservation,
  probeToken: string,
  controlToken: string,
): boolean {
  if (probed.status !== control.status) return false;
  const normalise = (value: string | undefined, token: string): string => {
    let out = (value ?? "").toLowerCase();
    for (const form of [token, encodeURIComponent(token)]) {
      out = out.split(form.toLowerCase()).join("<echo>");
    }
    return out;
  };
  return (
    normalise(probed.body, probeToken) === normalise(control.body, controlToken) &&
    normalise(probed.headers?.location, probeToken) ===
      normalise(control.headers?.location, controlToken)
  );
}
