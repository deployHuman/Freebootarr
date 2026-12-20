/**
 * The setup wizard's network routes: the discoverable app catalogue, the
 * passive network suggestion and the consent-gated router check.
 *
 * A router module like `setup.ts`: `handleSetupNetworkRoutes` returns true when
 * it handled the request and false otherwise.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { networkInterfaces } from "node:os";
import {
  CONFIG,
  commonScanTargets,
  discoverableApps,
  discoveredScanTargets,
  isArrKind,
  listImplementations,
  listMediaServerImplementations,
  probeGateways,
  suggestedScanTarget,
  suggestScanTargets,
  type ScanTargetCandidate,
  type ScanTargetInput,
} from "@freebootarr/core";
import { HttpError, readJson, requireMethod, send } from "./http.js";
import type { SetupRouteDeps } from "./setup-route-deps.js";
import { ARR_IMPORT_PATH } from "./setup-import.js";

/**
 * The passive half of the network suggestion: what this request and process say.
 *
 * Gathered in one place because two routes read it now — the passive answer and
 * the router check, which falls back to it when nothing answered. A second copy
 * would let the two disagree about which signals they saw.
 */
function passiveScanInput(request: IncomingMessage): ScanTargetInput {
  const addresses: { address: string; internal: boolean }[] = [];
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      // `family` is a string on modern Node and a number on old ones; the address
      // shape is the same check and needs neither.
      if (entry.address.includes(":")) continue;
      addresses.push({ address: entry.address, internal: entry.internal });
    }
  }
  return {
    hostHeader: request.headers.host,
    peerAddress: request.socket.remoteAddress ?? undefined,
    interfaces: addresses,
  };
}

/**
 * The router check's request. Consent is a field, not a default, and the timeout
 * is clamped to the configured bound rather than trusted: a caller must not be
 * able to make ten connections hang for an hour.
 */
function gatewayDetectionRequestOf(body: unknown): { consent: boolean; timeoutMs?: number } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new HttpError(400, "body must be an object with consent");
  }
  const record = body as Record<string, unknown>;
  const min = CONFIG.discovery.timeoutMs.min ?? CONFIG.discovery.timeoutMs.default;
  const max = CONFIG.discovery.timeoutMs.max ?? CONFIG.discovery.timeoutMs.default;
  const timeoutMs =
    typeof record.timeoutMs === "number" && Number.isFinite(record.timeoutMs)
      ? Math.min(max, Math.max(min, record.timeoutMs))
      : undefined;
  return {
    consent: record.consent === true,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  };
}

export async function handleSetupNetworkRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  _method: string,
  deps: SetupRouteDeps,
): Promise<boolean> {
  if (path === "/api/setup/discoverable") {
    // The manual fallback used to keep its own list of apps, "mirroring the
    // catalogue". It had already drifted: it could not offer Sonarr, Radarr or
    // Lidarr, which the catalogue probes, and its `emby` entry was a second
    // spelling of an outcome the Jellyfin probe produces. The catalogue now
    // declares which identities a probe can name (`identifies`), so Emby is an
    // entry derived from that reply rather than a copy of it. This route is the
    // one home, so adding a probe or an adapter cannot leave the picker behind.
    //
    // `addable` is derived from what exists, never from what we can find: a
    // recognised app with no adapter is listed with `addable: false`, because
    // offering a form for it would be a button that cannot work.
    if (!requireMethod(request, response, ["GET"])) return true;
    const downloadClientIds = new Set(listImplementations("download-client").map((entry) => entry.id));
    const mediaServerIds = new Set<string>(
      listMediaServerImplementations()
        .filter((implementation) => implementation.available)
        .map((implementation) => implementation.id),
    );
    const apps = discoverableApps().map((app) => {
      if (app.kind === "download-client") {
        const addable = downloadClientIds.has(app.id);
        return { ...app, addable, addRoute: addable ? "/api/providers" : null };
      }
      if (app.kind === "media-server") {
        const addable = mediaServerIds.has(app.id);
        return { ...app, addable, addRoute: addable ? "/api/integrations" : null };
      }
      // A manager has no provider adapter, but the four *arr managers have an
      // import action. `addable` means "this row has a working action", and the
      // route names the one action it can take.
      const addable = isArrKind(app.id);
      return {
        ...app,
        addable,
        addRoute: addable ? ARR_IMPORT_PATH : null,
      };
    });
    send(response, 200, { apps });
    return true;
  }

  if (path === "/api/setup/network") {
    // The empty scan box was a knowledge test: "what is your subnet?" is not
    // something a person keeps in their head. Three sources know better, and the
    // answer says which one spoke — a pre-filled range nobody can account for is
    // worse than an empty one, because they will scan it believing it was checked.
    //
    // A read: it inspects this request and this process, and touches no network.
    if (!requireMethod(request, response, ["GET"])) return true;
    const asked = passiveScanInput(request);
    const suggested = suggestedScanTarget(asked);
    send(response, 200, {
      target: suggested?.target ?? null,
      source: suggested?.source ?? null,
      useful: suggested?.useful ?? false,
      detail: suggested?.detail ?? null,
      candidates: suggestScanTargets(asked),
      // The shortlist is data, not a probe: it is safe on this read route, and it
      // is what the form offers when no signal produced a useful range.
      commonTargets: commonScanTargets(),
    });
    return true;
  }

  if (path === "/api/setup/network/detect") {
    // The one active signal, and it is consent-gated like a scan: ten fixed
    // connections are still connections to someone else's devices. The address
    // list is the catalogue's, never the request's, so a caller cannot widen it.
    //
    // This is not a scan: nothing iterates a subnet, and every attempt is
    // reported back as `probed`. A container's egress reaches the LAN through
    // Docker's masquerade, so this is the signal that survives being deployed on
    // a Proxmox host or behind a published port.
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = await readJson(request);
    const asked = gatewayDetectionRequestOf(body);
    if (!asked.consent) {
      throw new HttpError(
        400,
        "checking your router needs explicit consent: send consent: true, because it " +
          "connects to the addresses home routers usually use",
      );
    }

    // The same cancellation rule as a sweep: nobody waiting, nobody probed.
    const controller = new AbortController();
    const onClose = (): void => {
      if (!response.writableEnded) controller.abort();
    };
    response.once("close", onClose);
    if (response.destroyed) {
      response.off("close", onClose);
      return true;
    }

    let report;
    try {
      report = await probeGateways({
        ...(asked.timeoutMs === undefined ? {} : { timeoutMs: asked.timeoutMs }),
        ...(deps.gatewayConnect === undefined ? {} : { connect: deps.gatewayConnect }),
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted) return true;
      throw error;
    } finally {
      response.off("close", onClose);
    }

    const gateway = report.answers[0] ?? null;
    // One click may scan several networks: where the request came from, and every
    // network whose router answered. The container's own network is excluded by
    // `useful`, and the count is capped by `discovery.max_targets`.
    const discovered = discoveredScanTargets(
      { ...passiveScanInput(request), gateways: report.answers },
      CONFIG.discovery.maxTargets.default,
    );
    const passive = suggestScanTargets(passiveScanInput(request));
    const candidates: ScanTargetCandidate[] = [];
    const seen = new Set<string>();
    for (const candidate of [...discovered, ...passive]) {
      if (seen.has(candidate.target)) continue;
      seen.add(candidate.target);
      candidates.push(candidate);
    }
    // The field is filled from the best evidence; the list is what one click will
    // actually scan. Falling back to the passive suggestion keeps the field filled
    // and the sentence honest about which signal spoke.
    const chosen = discovered[0] ?? passive.find((candidate) => candidate.useful) ?? passive[0] ?? null;
    const found = discovered.map((candidate) => candidate.target);
    const summary =
      discovered.length === 0
        ? gateway === null
          ? "No router answered at the usual addresses. Pick a common network or type yours."
          : `Found ${chosen?.target ?? "your network"} through your router at ${gateway.host}.`
        : found.length === 1
          ? `Found ${found[0] ?? "your network"}${gateway === null ? "" : ` through your router at ${gateway.host}`}.`
          : `Found ${found.length} networks (${found.join(", ")})${gateway === null ? "" : `; ${gateway.host} answered`}.`;

    send(response, 200, {
      probed: report.probed,
      answers: report.answers,
      gateway,
      target: chosen?.target ?? null,
      source: chosen?.source ?? null,
      useful: chosen?.useful ?? false,
      detail: chosen?.detail ?? null,
      targets: discovered.map((candidate) => ({
        target: candidate.target,
        source: candidate.source,
        detail: candidate.detail,
      })),
      summary,
      candidates,
      commonTargets: commonScanTargets(),
      durationMs: report.durationMs,
    });
    return true;
  }

  return false;
}
