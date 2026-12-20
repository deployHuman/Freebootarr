"use client";

import { useEffect, useRef, useState } from "react";
import { api, apiNdjson, errorText } from "../../lib/api";
import type { StorageCandidate } from "../../lib/types";
import type {
  SetupGatewayDetectResponse,
  SetupNetworkResponse,
  SetupTargetChoice,
} from "../../lib/types";
import { Ipv4ValueKind, ipv4ValueOf, ipv4Wire, type Ipv4Value } from "../../lib/ipv4";
import { asNumberOr } from "../../lib/values";
import {
  asScanLine,
  mergeAnswers,
  mergeCandidates,
  mergeStorage,
  type ScanAnswer,
  type ScanCandidate,
  type ScanPlan,
  type ScanProgress,
  type ScanProbe,
  type ScanReport,
  type ScanStage,
} from "./types";

function stageOf(value: unknown): ScanStage | undefined {
  return value === "ports" || value === "identify" ? value : undefined;
}

/** Everything a scan view needs: the state it renders and the two actions it offers. */
export interface NetworkScan {
  /** The range the field holds, typed or suggested. */
  readonly target: Ipv4Value;
  readonly targetText: string;
  /** Why the field cannot be scanned yet, or null when it can. */
  readonly invalid: string | null;

  setTarget(next: Ipv4Value): void;
  /** Picking a common range counts as an edit, so advice never replaces it. */
  chooseCommon(target: string): void;
  readonly commonTargets: readonly SetupTargetChoice[];
  /** The page's own range advice, and the router's answer once it was asked. */
  readonly detected: SetupGatewayDetectResponse | null;
  /** True when the suggested range is only this server's container network. */
  readonly containerWarning: boolean;

  readonly busy: boolean;
  readonly phase: "router" | "scan" | null;
  /** The sweep's own stage: port states or identification. */
  readonly stage: ScanStage | null;
  readonly stopped: boolean;
  readonly report: ScanReport | null;
  readonly plan: ScanPlan | null;
  readonly progress: ScanProgress | null;
  readonly findings: readonly ScanCandidate[];
  /** Devices the storage pass has named so far, live and in the report. */
  readonly storage: readonly StorageCandidate[];
  /** Ports that answered and named nothing, live and in the report. */
  readonly answers: readonly ScanAnswer[];
  readonly elapsedMs: number;
  /** The range the running sweep reads, so the clock has a subject. */
  readonly scanning: string | null;
  readonly probe: ScanProbe | null;
  readonly error: string | null;

  /** One click, both checks: the router first when no range was chosen. */
  start(options?: { readonly thorough?: boolean }): Promise<void>;
  /** Abort the request; the findings already made are kept. */
  stop(): void;
}

export interface NetworkScanOptions {
  /**
   * `record` asks for the storage pass and saves confirmed file servers, so the
   * wizard and Storage page can offer them. `none` sends neither field and the
   * sweep touches only service ports.
   */
  readonly storage: "record" | "none";
}

/**
 * The scan as a state machine, so a second screen can run the same sweep without
 * a copy of this logic.
 *
 * A sweep can wait minutes on a silent host, so the clock and the per-host
 * progress are part of the state rather than something a caller adds. Leaving the
 * page aborts the request: nobody is left to read it.
 */
export function useNetworkScan({ storage: storageMode }: NetworkScanOptions): NetworkScan {
  const [target, setTargetState] = useState<Ipv4Value>({ kind: Ipv4ValueKind.Empty });
  const [advice, setAdvice] = useState<SetupNetworkResponse | null>(null);
  // Set the moment a person edits the field, so an answer that lands afterwards
  // never replaces what they typed.
  const typedTarget = useRef(false);
  const [busy, setBusy] = useState(false);
  const [detected, setDetected] = useState<SetupGatewayDetectResponse | null>(null);
  const [stopped, setStopped] = useState(false);
  const [report, setReport] = useState<ScanReport | null>(null);
  const [phase, setPhase] = useState<"router" | "scan" | null>(null);
  const [stage, setStage] = useState<ScanStage | null>(null);
  const [plan, setPlan] = useState<ScanPlan | null>(null);
  const [progress, setProgress] = useState<ScanProgress | null>(null);
  const [findings, setFindings] = useState<readonly ScanCandidate[]>([]);
  const [storage, setStorage] = useState<readonly StorageCandidate[]>([]);
  const [answers, setAnswers] = useState<readonly ScanAnswer[]>([]);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [scanning, setScanning] = useState<string | null>(null);
  const [probe, setProbe] = useState<ScanProbe | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The controller for the one scan that may still be running. Clearing it
  // before aborting is what keeps an old request's rejection and `finally`
  // from writing over a newer scan's state.
  const controllerRef = useRef<AbortController | null>(null);

  const targetText = ipv4Wire(target);

  // The range to offer comes from the server once, before anyone has typed: it
  // reads the address this page was opened on, so the field can open with an
  // answer rather than a knowledge test. A failed read leaves the form exactly as
  // it was, and an answer that lands after typing never replaces the edit.
  useEffect(() => {
    let live = true;
    void api<SetupNetworkResponse>("/api/setup/network")
      .then((answer) => {
        if (!live) return;
        setAdvice(answer);
        const suggested = answer.target;
        if (suggested === null || typedTarget.current) return;
        const value = ipv4ValueOf(suggested);
        setTargetState((current) => (current.kind === Ipv4ValueKind.Empty ? value : current));
      })
      .catch(() => {
        // Advice is a convenience; an empty field and its placeholder still work.
      });
    return () => {
      live = false;
    };
  }, []);

  // Leaving the page stops the sweep too: a request nobody can read must not
  // keep probing the network.
  useEffect(() => {
    return () => {
      controllerRef.current?.abort();
      controllerRef.current = null;
    };
  }, []);

  // A scan can wait a long time on its first tick. The elapsed clock proves the
  // request is alive even before the first host finishes.
  useEffect(() => {
    if (!busy) return;
    const started = Date.now();
    setElapsedMs(0);
    const timer = setInterval(() => setElapsedMs(Date.now() - started), 1_000);
    return () => clearInterval(timer);
  }, [busy]);

  function setTarget(next: Ipv4Value): void {
    typedTarget.current = true;
    setTargetState(next);
  }

  function chooseCommon(chosen: string): void {
    if (chosen.length === 0) return;
    typedTarget.current = true;
    setTargetState(ipv4ValueOf(chosen));
  }

  async function start(options: { readonly thorough?: boolean } = {}): Promise<void> {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;

    setBusy(true);
    setStopped(false);
    setError(null);
    setReport(null);
    setDetected(null);
    setPlan(null);
    setProgress(null);
    setFindings([]);
    setAnswers([]);
    setStorage([]);
    setPhase(null);
    setStage(null);
    setScanning(null);
    setProbe(null);
    try {
      // A range someone chose or the page proved is scanned as it stands.
      // Otherwise the router is asked first: it is the one address that knows the
      // LAN when this server sits behind Docker or a hypervisor, and sweeping the
      // container's own /24 would only find us.
      if (target.kind === Ipv4ValueKind.Invalid) {
        setError(target.detail);
        return;
      }
      const typed = targetText;
      const asksRouter =
        typed.length === 0 ||
        (advice !== null &&
          advice.target !== null &&
          !advice.useful &&
          !typedTarget.current &&
          typed === advice.target.trim());
      setPhase(asksRouter ? "router" : "scan");

      let chosen = typed;
      let targets: string[] = typed.length === 0 ? [] : [typed];
      if (asksRouter) {
        // The click is the consent for both requests: the sentence above the
        // button says what is touched, and each route still requires the flag.
        const detection = await api<SetupGatewayDetectResponse>("/api/setup/network/detect", {
          method: "POST",
          body: JSON.stringify({ consent: true }),
          signal: controller.signal,
        });
        if (controllerRef.current !== controller) return;
        setDetected(detection);
        // The discovered list is what one click scans: where the request came
        // from plus every network whose router answered. A server that predates
        // it still answers with one `target`.
        const found = (detection.targets ?? [])
          .map((entry) => entry.target)
          .filter((entry) => entry.length > 0);
        if (found.length > 0) targets = found;
        else if (detection.target !== null) targets = [detection.target];
        chosen = targets[0] ?? "";
        if (chosen.length > 0) {
          const next = ipv4ValueOf(chosen);
          if (next.kind !== Ipv4ValueKind.Invalid) setTargetState(next);
        }
        // Nothing answered and this process only knows its own container
        // network: a sweep there finds the server itself. Leave the range and
        // the common picker on screen rather than spending minutes on it.
        if (detection.gateway === null && !detection.useful) return;
      }

      if (targets.length === 0) return;
      setScanning(targets.length > 1 ? targets.join(", ") : chosen);
      setPhase("scan");

      let sawReport = false;
      let streamError: string | null = null;
      await apiNdjson(
        "/api/setup/scan",
        {
          method: "POST",
          body: JSON.stringify({
            ...(targets.length > 1 ? { targets } : { target: chosen }),
            consent: true,
            // The one click is the consent for both sweeps: the app probes and
            // the storage pass that names a NAS by its certificate, its API or
            // its anonymous share list. A confirmed file server becomes a
            // device row because the Folders step's Network storage tab and the
            // Storage page are where it is mounted; `persist` is the route's
            // opt-in, so only the screens that can show the device ask for it.
            ...(storageMode === "record" ? { includeStorage: true, persist: true } : {}),
            ...(options.thorough === true ? { thorough: true } : {}),
          }),
          signal: controller.signal,
        },
        (line) => {
          if (controllerRef.current !== controller) return;
          const event = asScanLine(line);
          if (event === null) return;
          switch (event.type) {
            case "started": {
              setPlan({
                hosts: asNumberOr(event.hosts, 0),
                ports: asNumberOr(event.ports, 0),
                concurrency: asNumberOr(event.concurrency, 1),
                timeoutMs: asNumberOr(event.timeoutMs, 0),
                ...(Array.isArray(event.targets)
                  ? { targets: event.targets.filter((entry): entry is string => typeof entry === "string") }
                  : {}),
                ...(typeof event.backend === "string" ? { backend: event.backend } : {}),
                ...(typeof event.scanType === "string" ? { scanType: event.scanType } : {}),
                thorough: event.thorough === true,
                ...(typeof event.portMs === "number" ? { portMs: event.portMs } : {}),
                ...(typeof event.probes === "number" ? { probes: event.probes } : {}),
                ...(typeof event.perHost === "number" ? { perHost: event.perHost } : {}),
              });
              setStage("ports");
              setProgress({
                done: 0,
                total: asNumberOr(event.hosts, 0),
                host: "",
                found: 0,
                phase: "ports",
              });
              break;
            }
            case "probing": {
              if (typeof event.host === "string" && typeof event.port === "number") {
                setProbe({
                  host: event.host,
                  port: event.port,
                  phase: stageOf(event.phase) ?? "ports",
                });
              }
              break;
            }
            case "progress": {
              const candidates = Array.isArray(event.candidates)
                ? (event.candidates as ScanCandidate[])
                : [];
              const nextStage = stageOf(event.phase) ?? "identify";
              setStage(nextStage);
              setProgress({
                done: asNumberOr(event.done, 0),
                total: asNumberOr(event.total, 0),
                host: typeof event.host === "string" ? event.host : "",
                found: asNumberOr(event.found, 0),
                phase: nextStage,
                ...(typeof event.live === "number" ? { live: event.live } : {}),
                ...(typeof event.silent === "number" ? { silent: event.silent } : {}),
              });
              if (candidates.length > 0) {
                setFindings((current) => mergeCandidates(current, candidates));
              }
              if (Array.isArray(event.answers)) {
                setAnswers((current) => mergeAnswers(current, event.answers as ScanAnswer[]));
              }
              // A device is named on its own tick, after the host's app
              // findings, so it lands here while the sweep is still running.
              if (Array.isArray(event.storage)) {
                setStorage((current) => mergeStorage(current, event.storage as StorageCandidate[]));
              }
              break;
            }
            case "report": {
              const next = event.report;
              if (typeof next === "object" && next !== null) {
                sawReport = true;
                const final = next as ScanReport;
                setReport(final);
                setStage(null);
                if (Array.isArray(final.answers)) setAnswers(final.answers);
                if (Array.isArray(final.storage)) {
                  setStorage((current) => mergeStorage(current, final.storage ?? []));
                }
              }
              break;
            }
            case "error": {
              streamError =
                typeof event.message === "string" ? event.message : "The scan failed.";
              setError(streamError);
              break;
            }
            default:
              break;
          }
        },
      );
      if (controllerRef.current !== controller) return;
      if (!sawReport && streamError === null && !controller.signal.aborted) {
        setError("The scan stream ended without a report.");
      }
    } catch (failure) {
      // A cancelled scan is not an error, and its status belongs to whatever
      // state now owns the view: a stop or a newer scan.
      if (controller.signal.aborted) return;
      if (controllerRef.current !== controller) return;
      setError(errorText(failure));
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
        setBusy(false);
        setPhase(null);
        setStage(null);
      }
    }
  }

  function stop(): void {
    const controller = controllerRef.current;
    if (controller === null) return;
    controllerRef.current = null;
    controller.abort();
    setBusy(false);
    setPhase(null);
    setStage(null);
    setError(null);
    setStopped(true);
  }

  // The passive line only describes the range it produced: once someone types
  // their own, a sentence about the container would be about a range that is no
  // longer in the box. A router answer supersedes it for the same reason.
  const gatewayFound = detected !== null && detected.gateway !== null;
  const adviceApplies =
    advice !== null &&
    advice.target !== null &&
    !typedTarget.current &&
    targetText.trim() === advice.target.trim();

  return {
    target,
    targetText,
    invalid: target.kind === Ipv4ValueKind.Invalid ? target.detail : null,
    setTarget,
    chooseCommon,
    commonTargets: detected?.commonTargets ?? advice?.commonTargets ?? [],
    detected,
    containerWarning: adviceApplies && advice !== null && !advice.useful && !gatewayFound,
    busy,
    phase,
    stage,
    stopped,
    report,
    plan,
    progress,
    findings,
    answers,
    storage,
    elapsedMs,
    scanning,
    probe,
    error,
    start,
    stop,
  };
}
