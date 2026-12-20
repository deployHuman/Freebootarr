/**
 * The setup wizard's LAN scan route, including its NDJSON progress stream and
 * its opt-in device recording.
 *
 * A router module like `setup.ts`: `handleSetupScanRoutes` returns true when it
 * handled the request and false otherwise.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  CONFIG,
  PROBE_PORTS,
  runScan,
  scanHostsForTargets,
  storageInputOfCandidate,
  storageStore,
  type StorageCandidate,
} from "@freebootarr/core";
import {
  CACHE_CONTROL_NO_STORE,
  HttpError,
  NDJSON_CONTENT_TYPE,
  readJson,
  requireMethod,
  send,
} from "./http.js";
import { wantsNdjson, writeNdjsonLine } from "./ndjson.js";
import type { SetupRouteDeps } from "./setup-route-deps.js";
import type { StorageBackend } from "./storage.js";

/**
 * What a scan with `persist` recorded. `names` are the rows a caller can print,
 * and `refusals` says why a confirmed device did not become one: a store refusal
 * is that candidate's problem, never the scan's.
 */
export interface SetupScanRecorded {
  /** Rows the store accepted. */
  readonly saved: number;
  /** The stored name of each row, in the scan's order. */
  readonly names: readonly string[];
  /** The first few refusal messages, for a caller that has to explain a gap. */
  readonly refusals?: readonly string[];
}

/** One scan's recording pass, bounded: three refusals are an explanation, ten are noise. */
const MAX_RECORDED_REFUSALS = 3;

/**
 * Record the devices a scan confirmed.
 *
 * Only `confirmed` candidates are written: a `possible` is one signal, and a row
 * is an inventory fact rather than a decision, so a guess must not become one.
 * A refusal (an archived row, an invalid field) is counted and kept going — the
 * rest of the findings are still true, and the scan itself succeeded either way.
 */
function recordScanDevices(
  store: StorageBackend,
  candidates: readonly StorageCandidate[],
): SetupScanRecorded {
  const names: string[] = [];
  const refusals: string[] = [];
  for (const candidate of candidates) {
    if (candidate.confidence !== "confirmed") continue;
    try {
      const row = store.record(storageInputOfCandidate(candidate));
      names.push(row.name ?? row.host);
    } catch (error) {
      if (refusals.length < MAX_RECORDED_REFUSALS) {
        refusals.push(error instanceof Error ? error.message : String(error));
      }
    }
  }
  return { saved: names.length, names, ...(refusals.length === 0 ? {} : { refusals }) };
}

/** The scan request, with every field checked rather than trusted. */
function scanRequestOf(body: unknown): {
  consent: boolean;
  targets: readonly string[];
  timeoutMs?: number;
  backend?: "connect" | "naabu";
  scanType?: "connect" | "syn";
  thorough?: boolean;
  includeStorage?: boolean;
  persist?: boolean;
} {
  if (typeof body !== "object" || body === null) {
    throw new HttpError(400, "body must be an object with target and consent");
  }
  const record = body as Record<string, unknown>;
  const asked = Array.isArray(record.targets)
    ? record.targets
    : typeof record.target === "string"
      ? [record.target]
      : [];
  const targets: string[] = [];
  for (const entry of asked) {
    if (typeof entry !== "string" || entry.trim().length === 0) {
      throw new HttpError(400, "every target must be an address or a /24 prefix");
    }
    targets.push(entry.trim());
  }
  if (targets.length === 0) {
    throw new HttpError(400, "a scan needs a target address or a /24 prefix");
  }
  const timeoutMs =
    typeof record.timeoutMs === "number" && Number.isFinite(record.timeoutMs)
      ? record.timeoutMs
      : undefined;
  const backend =
    record.backend === undefined
      ? undefined
      : record.backend === "connect" || record.backend === "naabu"
        ? record.backend
        : null;
  if (backend === null) {
    throw new HttpError(400, 'backend must be "connect" or "naabu"');
  }
  const scanType =
    record.scanType === undefined
      ? undefined
      : record.scanType === "connect" || record.scanType === "syn"
        ? record.scanType
        : null;
  if (scanType === null) {
    throw new HttpError(400, 'scanType must be "connect" or "syn"');
  }
  const thorough = record.thorough;
  if (thorough !== undefined && typeof thorough !== "boolean") {
    throw new HttpError(400, "thorough must be a boolean");
  }
  const includeStorage = record.includeStorage;
  if (includeStorage !== undefined && typeof includeStorage !== "boolean") {
    throw new HttpError(400, "includeStorage must be a boolean");
  }
  const persist = record.persist;
  if (persist !== undefined && typeof persist !== "boolean") {
    throw new HttpError(400, "persist must be a boolean");
  }
  if (persist === true && includeStorage !== true) {
    // Recording without the pass has nothing to record; a silent no-op would
    // read as "the scan found nothing worth saving", which is a different fact.
    throw new HttpError(
      400,
      "persist needs includeStorage: only the storage pass names a device to record",
    );
  }
  return {
    consent: record.consent === true,
    targets,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(backend === undefined ? {} : { backend }),
    ...(scanType === undefined ? {} : { scanType }),
    ...(thorough === undefined ? {} : { thorough }),
    ...(includeStorage === undefined ? {} : { includeStorage }),
    ...(persist === undefined ? {} : { persist }),
  };
}

export async function handleSetupScanRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  _method: string,
  deps: SetupRouteDeps,
): Promise<boolean> {
  if (path !== "/api/setup/scan") return false;

  // **Consent first.** Scanning somebody's network is the one action in this
  // product that touches devices we were not told about, so the body must carry
  // an explicit `consent: true` naming the target. A missing consent is a 400,
  // not a default.
  if (!requireMethod(request, response, ["POST"])) return true;
  const body = await readJson(request);
  const asked = scanRequestOf(body);

  if (!asked.consent) {
    throw new HttpError(
      400,
      "a scan needs explicit consent: send consent: true and a private target, " +
        "because it probes every host in the range",
    );
  }

  // Consent is not a licence to probe somebody else's network — that half is
  // still a 400, because it is a refusal rather than a cancellation.
  //
  // The target is expanded before anything streams. A public address, a range
  // wider than the cap or a malformed prefix is then a normal 400 body, not an
  // error line after a 200 the caller has already begun to read.
  let hosts: readonly string[];
  try {
    hosts = scanHostsForTargets(asked.targets);
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : String(error));
  }

  // A sweep can take minutes on a /24. If the browser stops waiting, the
  // sweep must stop too: `close` fires when the response the client is
  // reading goes away, and the `writableEnded` guard keeps a normal reply
  // from aborting a scan that already finished. A cancellation is not a
  // refusal — it is the absence of anyone to answer.
  const controller = new AbortController();
  const onClose = (): void => {
    if (!response.writableEnded) controller.abort();
  };
  response.once("close", onClose);
  // A client that left while the body was being read fired `close` before the
  // listener above existed; starting the sweep for it would probe a network
  // nobody is waiting for.
  if (response.destroyed) {
    response.off("close", onClose);
    return true;
  }

  // A dashboard that wants to show the sweep as it runs asks for NDJSON. The
  // plain JSON body is unchanged for the CLI and for any caller that does not
  // opt in.
  const streaming = wantsNdjson(request);
  const timeoutMs = asked.timeoutMs ?? CONFIG.discovery.timeoutMs.default;
  if (streaming) {
    response.writeHead(200, {
      "content-type": NDJSON_CONTENT_TYPE,
      "cache-control": CACHE_CONTROL_NO_STORE,
      "x-accel-buffering": "no",
    });
    writeNdjsonLine(response, {
      type: "started",
      target: asked.targets[0] ?? "",
      targets: asked.targets,
      hosts: hosts.length,
      ports: PROBE_PORTS.length,
      concurrency: CONFIG.discovery.concurrency.default,
      backend: asked.backend ?? CONFIG.discovery.backend.default,
      scanType: asked.scanType ?? CONFIG.discovery.scanType.default,
      thorough: asked.thorough === true,
      portMs: CONFIG.discovery.portMs.default,
      probes: CONFIG.discovery.probes.default,
      perHost: CONFIG.discovery.perHost.default,
      timeoutMs,
    });
  }

  // A device is recorded the moment the sweep names it, not at the end. The
  // Folders step is a different screen: a person who walks there while the
  // rest of the /24 is still being probed must see what has already been
  // found, and a device that is only written after the report leaves that
  // screen empty for a minute. The report's `recorded` is the sum of these
  // writes; the non-streaming body records once, from the report.
  const store = asked.persist === true ? (deps.storageStore ?? storageStore()) : null;
  const recordedNames: string[] = [];
  const recordedRefusals: string[] = [];
  const recordStreamed = (devices: readonly StorageCandidate[]): void => {
    if (store === null || devices.length === 0) return;
    const outcome = recordScanDevices(store, devices);
    for (const name of outcome.names) {
      if (!recordedNames.includes(name)) recordedNames.push(name);
    }
    for (const refusal of outcome.refusals ?? []) {
      if (recordedRefusals.length < MAX_RECORDED_REFUSALS) recordedRefusals.push(refusal);
    }
  };

  let report;
  let found = 0;
  let lastProgress = 0;
  let lastProbe = 0;
  try {
    const run = deps.scan ?? runScan;
    report = await run(asked.targets.length === 1 ? (asked.targets[0] ?? "") : asked.targets, {
      hosts,
      ...(asked.timeoutMs === undefined ? {} : { timeoutMs: asked.timeoutMs }),
      ...(asked.backend === undefined ? {} : { backendId: asked.backend }),
      ...(asked.scanType === undefined ? {} : { scanType: asked.scanType }),
      ...(asked.thorough === undefined ? {} : { thorough: asked.thorough }),
      includeStorage: asked.includeStorage === true,
      ...(deps.storageOperations === undefined
        ? {}
        : { storageOperations: deps.storageOperations }),
      signal: controller.signal,
      ...(streaming
        ? {
            onProbe: (probe) => {
              const now = Date.now();
              // Naming every port would be thousands of lines; a target that
              // is at most one throttle window stale still answers "what is it
              // doing now?".
              if (now - lastProbe < CONFIG.discovery.progressMs.default) return;
              lastProbe = now;
              writeNdjsonLine(response, {
                type: "probing",
                phase: probe.phase ?? "ports",
                host: probe.host,
                port: probe.port,
                done: probe.probesDone ?? probe.hostsDone ?? 0,
                total: probe.probesTotal ?? probe.hostsTotal ?? 0,
              });
            },
            onProgress: (progress) => {
              found += progress.found.length;
              const now = Date.now();
              const last = progress.hostsDone === progress.hostsTotal;
              const names = (progress.storage?.length ?? 0) > 0;
              // An empty tick is coalesced; a finding is worth a line of its
              // own, and the final host always lands so the bar reaches 100%.
              // A named device is a finding too, and a throttled one would be
              // dropped here and never seen until the report.
              if (
                !last &&
                !names &&
                progress.found.length === 0 &&
                now - lastProgress < CONFIG.discovery.progressMs.default
              ) {
                return;
              }
              lastProgress = now;
              writeNdjsonLine(response, {
                type: "progress",
                phase: progress.phase ?? "identify",
                done: progress.hostsDone,
                total: progress.hostsTotal,
                host: progress.host,
                found,
                candidates: progress.found,
                answers: progress.answers,
                ...(progress.storage === undefined ? {} : { storage: progress.storage }),
              });
              recordStreamed(progress.storage ?? []);
            },
          }
        : {}),
    });
  } catch (error) {
    // Nobody is left to read a 400 for a scan they cancelled.
    if (controller.signal.aborted) return true;
    if (streaming) {
      // The headers are already out, so the only honest report is an error line
      // in the same stream.
      writeNdjsonLine(response, {
        type: "error",
        message: error instanceof Error ? error.message : String(error),
      });
      if (!response.writableEnded && !response.destroyed) response.end();
      return true;
    }
    // A public target or an over-wide range is a caller mistake, and the message
    // from the guard already says which.
    throw new HttpError(400, error instanceof Error ? error.message : String(error));
  } finally {
    response.off("close", onClose);
  }

  // The advice half: a scan of a live network that finds nothing is a *result*,
  // and the reason matters. A refused connection means the host is up and the
  // port is closed; a timeout means something dropped the packet, which is what a
  // firewall looks like. That distinction is the difference between "not
  // installed" and "installed and unreachable", and a person can only fix the
  // second.
  // A device the storage pass named is an answer, even when no app was
  // identified: "nothing answered" beside a file server is a contradiction a
  // person reads as a broken scan.
  const hint =
    report.candidates.length > 0 || (report.storage?.length ?? 0) > 0
      ? null
      : report.answers.length > 0
        ? "something answered, but no probe could name it. A router, a printer or a " +
          "device's admin page does not identify as one of these apps; open the address " +
          "in a browser, or add the service where you know what it is."
        : report.silentHosts.length > 0
          ? `${report.silentHosts.length} hosts did not answer on any of the ` +
            `${report.ports.length} ports the sweep checks. Run a thorough scan to ask them ` +
            "again with the longer window, or publish the service on the host or move this " +
            "container to the host's network."
          : report.notReported > 0
            ? `${report.notReported} of the requested host/port checks were not reported ` +
              "by the port backend. They are unknown, not closed; run a thorough scan if " +
              "the service should be there."
            : report.unknownPorts > 0
              ? `${report.unknownPorts} ports did not accept a connection within the fast ` +
                "window and were not identified. A refused port is not running the service; " +
                "a silent one is usually firewalled" +
                (report.thorough
                  ? " — and this sweep already retried them with the long window."
                  : " — run a thorough scan to retry it.")
              : "nothing answered. A host that refuses immediately is not running the service; " +
                "a host that times out is usually firewalled from this container — publish the " +
                "service on the host or move this container to the host's network.";

  // A row is an inventory fact, so the scan itself records what it confirmed
  // when the caller asks. `persist` omitted keeps the read-only scan the
  // default: nothing is written and the report says nothing about writing.
  const recorded =
    store === null
      ? undefined
      : streaming
        ? {
            saved: recordedNames.length,
            names: recordedNames,
            ...(recordedRefusals.length === 0 ? {} : { refusals: recordedRefusals }),
          }
        : recordScanDevices(store, report.storage ?? []);

  if (streaming) {
    writeNdjsonLine(response, {
      type: "report",
      report: { ...report, hint, ...(recorded === undefined ? {} : { recorded }) },
    });
    if (!response.writableEnded && !response.destroyed) response.end();
    return true;
  }
  send(response, 200, { ...report, hint, ...(recorded === undefined ? {} : { recorded }) });
  return true;
}
