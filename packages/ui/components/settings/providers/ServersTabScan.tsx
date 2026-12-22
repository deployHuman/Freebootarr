"use client";

import Link from "next/link";
import { serviceName } from "../../../lib/services";
import {
  FindingsTable,
  NetworkScanForm,
  NothingAnswered,
  ScanAnswers,
  useNetworkScan,
  type FindingsRow,
  type ScanCandidate,
} from "../../scan";
import { Badge, Button, Card } from "../../ui";
import type { MediaServerImplementation } from "../../../lib/types";
import { CLIENTS_HREF } from "./provider-servers-model";

/**
 * The setup wizard's sweep, composed for this page without its storage pass:
 * the request carries neither `includeStorage` nor `persist`, so the route only
 * probes service ports. A media-server hit pre-fills the page's own add form
 * instead of growing a second one.
 */
export function ServiceScanCard({
  implementations,
  implementationsError,
  onAdd,
}: {
  implementations: readonly MediaServerImplementation[] | null;
  implementationsError: string | null;
  onAdd: (candidate: ScanCandidate, implementation: MediaServerImplementation) => void;
}) {
  const scan = useNetworkScan({ storage: "none" });
  const confirmed =
    scan.report?.candidates.filter((candidate) => candidate.confidence === "confirmed") ?? [];
  const possible =
    scan.report?.candidates.filter((candidate) => candidate.confidence === "possible") ?? [];
  const silentCount = scan.report?.silentHosts?.length ?? 0;

  function actionFor(candidate: ScanCandidate) {
    const name = serviceName(candidate.app, candidate.label);
    if (candidate.kind === "media-server") {
      if (implementationsError !== null) {
        return <span className="small faint">Media-server adapters unavailable</span>;
      }
      if (implementations === null) return <span className="small faint">Checking…</span>;
      const implementation = implementations.find((entry) => entry.id === candidate.app) ?? null;
      if (implementation === null || !implementation.available) {
        return <Badge tone="neutral">Unsupported</Badge>;
      }
      return (
        <Button small onClick={() => onAdd(candidate, implementation)}>
          Add {name}
        </Button>
      );
    }
    if (candidate.kind === "download-client") {
      return (
        <Link
          className="button small"
          href={CLIENTS_HREF}
          aria-label={`Configure ${name} in Settings → Downloads & import → Clients`}
        >
          Configure client
        </Link>
      );
    }
    return (
      <Link className="button small" href="/setup" aria-label={`Open Setup for ${name}`}>
        Open Setup
      </Link>
    );
  }

  const row: FindingsRow = { renderAction: actionFor };

  return (
    <Card
      title="Scan your local network"
      subtitle="Find media servers, download clients and managers without typing an address"
      actions={
        scan.report === null ? undefined : (
          <Badge tone={confirmed.length > 0 ? "ready" : "deferred"}>
            {confirmed.length} found
          </Badge>
        )
      }
    >
      <NetworkScanForm
        scan={scan}
        onStart={() => scan.start()}
        row={row}
        notice="Autodetecting your network and the apps on it. Nothing is saved or changed until you add a service."
      />

      {scan.stopped && (
        <>
          <p data-scan-stopped className="small muted" style={{ marginTop: 8 }}>
            {scan.progress === null
              ? "Scan stopped before it finished."
              : `Scan stopped after ${scan.progress.done} of ${scan.progress.total} hosts.`}{" "}
            {scan.findings.length > 0
              ? "The services found so far are below."
              : "Nothing was found before it stopped."}
          </p>
          {scan.findings.length > 0 && (
            <div style={{ marginTop: 10 }}>
              <div className="small muted">Found before you stopped:</div>
              <FindingsTable candidates={scan.findings} row={row} />
            </div>
          )}
        </>
      )}

      {scan.report !== null &&
        !scan.busy &&
        scan.report.thorough !== true &&
        silentCount > 0 && (
          <div style={{ marginTop: 10 }}>
            <p className="small muted">
              {silentCount} {silentCount === 1 ? "host did" : "hosts did"} not answer on any port
              the sweep checks.
            </p>
            <Button variant="ghost" onClick={() => void scan.start({ thorough: true })}>
              Check {silentCount} silent {silentCount === 1 ? "host" : "hosts"}
            </Button>
          </div>
        )}

      {confirmed.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <div className="small muted">Confirmed — two independent signals:</div>
          <FindingsTable candidates={confirmed} row={row} />
        </div>
      )}

      {possible.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <div className="small muted">
            Possible — one signal only, so check before connecting:
          </div>
          <FindingsTable candidates={possible} row={row} />
        </div>
      )}

      <ScanAnswers
        answers={scan.answers}
        hint="A router, a printer or a dashboard answers here; it does not identify as one of these apps. Open the address in a browser, or add a media server with the form below."
      />

      {scan.report !== null &&
        scan.report.candidates.length === 0 &&
        scan.answers.length === 0 && <NothingAnswered report={scan.report} />}
    </Card>
  );
}
