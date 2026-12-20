"use client";

import { useEffect, useState } from "react";
import type { ArrImportKind, MediaType } from "../../lib/types";
import { invalidateApi } from "../../lib/useApi";
import { STORAGE_MOUNTS_ROUTE } from "../../lib/storage-view";
import {
  useDiscoverableCatalogue,
  useMediaServerCatalogue,
  useProviderCatalogue,
} from "../../lib/useCatalogues";
import { Badge, Button, Card } from "../ui";
import {
  FindingsTable,
  NetworkScanForm,
  NothingAnswered,
  ScanAnswers,
  useNetworkScan,
  type FindingsRow,
  type ScanCandidate,
} from "../scan";
import { AddDiscoveredClient, AddDiscoveredIntegration } from "./AddDiscovered";
import { ArrImportPanel } from "./ArrImport";
import { isArrImportKind } from "./catalogue";
import { serviceName } from "../../lib/services";
import { FindingAction, FindingStatus, findingSupport } from "./FindingAction";
import { ManualAppPicker } from "./ManualAppPicker";
import { StorageFindings } from "./StorageFindings";
import type { PendingPanel } from "./addPanels";

/**
 * Finding the services someone already runs.
 *
 * The order is deliberate and it is the inversion the owner asked for: **look
 * first, ask second.** A person installing this almost always already has a media
 * server and a download client, so the scan proposes them; only when the scan
 * cannot help does the manual path appear, offering the same catalogue as a picker
 * rather than a blank form.
 *
 * This file is the composition. The sweep itself — the state machine, the range
 * field, the progress, the results table and the icons — lives in
 * `components/scan`, so another screen can run the same tool without a copy.
 *
 * Three states, and the third is the one most products get wrong:
 *
 * 1. **scan** — one button, one consent (the sentence above it). The router is
 *    asked first when no range was chosen, then the range is swept.
 * 2. **found** — `confirmed` (two signals) is separated from `possible` (one). A
 *    possible is shown, never pre-filled.
 * 3. **blocked** — the reason, and the two fixes.
 *
 * A sweep can take minutes, so it is also cancellable: **Stop scan** aborts the
 * request and the server-side probes, and the findings already made are kept.
 */

export interface DiscoveryCardProps {
  /**
   * The roots a connect panel wrote, so the page can show the values it now
   * stores instead of two components disagreeing about one setting.
   */
  onRootsApplied?: ((roots: Partial<Record<MediaType, string>>) => void) | undefined;
  /** Jump to the Folders step, where a device the scan named is mounted. */
  onOpenFolders?: (() => void) | undefined;
  /**
   * Whether a sweep is in flight, so the wizard can say so on the Folders step
   * instead of showing an empty screen while devices are still being named.
   */
  onScanningChange?: ((scanning: boolean) => void) | undefined;
}

/** One heading and its table, so the three result sections cannot drift apart. */
function FindingsSection({
  title,
  candidates,
  row,
}: {
  title: string;
  candidates: readonly ScanCandidate[];
  row: FindingsRow;
}) {
  return (
    <div style={{ marginTop: 10 }}>
      <div className="small muted">{title}</div>
      <FindingsTable candidates={candidates} row={row} />
    </div>
  );
}

export function DiscoveryCard({
  onRootsApplied,
  onOpenFolders,
  onScanningChange,
}: DiscoveryCardProps = {}) {
  const scan = useNetworkScan({ storage: "record" });
  const [manual, setManual] = useState(false);
  const [pending, setPending] = useState<PendingPanel | null>(null);
  const [importTarget, setImportTarget] = useState<{
    /**
     * Where the panel belongs. A scan hit is a row near the top of the card, so
     * its panel renders there; a pick comes from the bottom of the card, and its
     * panel renders under that row instead of out of sight above it.
     */
    from: "scan" | "picker";
    kind: ArrImportKind;
    label: string;
    baseUrl: string;
  } | null>(null);
  const picker = useDiscoverableCatalogue(manual);

  const confirmed =
    scan.report?.candidates.filter((candidate) => candidate.confidence === "confirmed") ?? [];
  const possible =
    scan.report?.candidates.filter((candidate) => candidate.confidence === "possible") ?? [];
  const shown = [...confirmed, ...possible, ...scan.findings];
  // The adapter catalogues are fetched only when something can use them: a scan
  // has confirmed a client or a media server, or the picker holds one.
  const wantsAdapters =
    shown.some((candidate) => candidate.kind === "download-client") ||
    picker.pickedApps.some((app) => app.kind === "download-client");
  // `manual` covers the picker: it exists only while that is open.
  const wantsMediaServers =
    manual || shown.some((candidate) => candidate.kind === "media-server");
  const providers = useProviderCatalogue(wantsAdapters);
  const media = useMediaServerCatalogue(wantsMediaServers);

  // One resolver for both cells, so the status pill and the action cannot
  // disagree about whether this build can store the service.
  const supportOf = (candidate: ScanCandidate) =>
    findingSupport(
      candidate,
      providers.adapters,
      providers.error,
      media.implementations,
      media.error,
    );
  const row: FindingsRow = {
    renderStatus: (candidate) => <FindingStatus candidate={candidate} />,
    renderAction: (candidate) => (
      <FindingAction
        candidate={candidate}
        support={supportOf(candidate)}
        onAdd={setPending}
        onImport={(kind, baseUrl, label) => setImportTarget({ from: "scan", kind, baseUrl, label })}
      />
    ),
  };

  async function startScan(): Promise<void> {
    setPending(null);
    await scan.start();
  }

  async function startThorough(): Promise<void> {
    setPending(null);
    await scan.start({ thorough: true });
  }

  const silentCount = scan.report?.silentHosts?.length ?? 0;
  // Live: a device appears on its own tick, before the sweep finishes. The
  // server records each one as the stream carries it, so the Folders step's
  // routes are re-read per device rather than only after the report — a person
  // who walks to that step mid-scan sees what has been found so far.
  const scanReport = scan.report;
  const storage = scan.storage;
  useEffect(() => {
    if (scanReport !== null) invalidateApi("/api/storage", STORAGE_MOUNTS_ROUTE, "/api/setup/storage/suggestions");
  }, [scanReport]);
  useEffect(() => {
    if (storage.length === 0) return;
    invalidateApi("/api/storage", STORAGE_MOUNTS_ROUTE, "/api/setup/storage/suggestions");
  }, [storage.length]);
  useEffect(() => {
    onScanningChange?.(scan.busy);
  }, [scan.busy, onScanningChange]);

  return (
    <Card
      title="Scan your local network"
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
        onStart={startScan}
        row={row}
        notice="Autodetecting your network and the apps on it. A file server it confirms is recorded, so the Folders step can offer it; nothing is mounted."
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
            <FindingsSection
              title="Found before you stopped:"
              candidates={scan.findings}
              row={row}
            />
          )}
        </>
      )}

      {scan.report !== null &&
        !scan.busy &&
        scan.report.thorough !== true &&
        silentCount > 0 && (
          <div style={{ marginTop: 10 }}>
            <p className="small muted">
              {silentCount} {silentCount === 1 ? "host did" : "hosts did"} not answer on any
              port the sweep checks.
            </p>
            <Button variant="ghost" onClick={() => void startThorough()}>
              Check {silentCount} silent {silentCount === 1 ? "host" : "hosts"}
            </Button>
          </div>
        )}

      {confirmed.length > 0 && (
        <FindingsSection
          title="Confirmed — two independent signals:"
          candidates={confirmed}
          row={row}
        />
      )}

      {possible.length > 0 && (
        <FindingsSection
          title="Possible — one signal only, so check before connecting:"
          candidates={possible}
          row={row}
        />
      )}

      <ScanAnswers answers={scan.answers} />

      <StorageFindings candidates={storage} onOpenFolders={onOpenFolders} />

      {scan.report !== null &&
        scan.report.candidates.length === 0 &&
        scan.answers.length === 0 &&
        storage.length === 0 && <NothingAnswered report={scan.report} />}

      {pending !== null && pending.kind === "client" && (
        <AddDiscoveredClient
          key={`client:${pending.target.host}:${pending.target.port}:${pending.implementation.id}`}
          target={pending.target}
          implementation={pending.implementation}
          takenIds={providers.takenIds}
          onClose={() => setPending(null)}
        />
      )}

      {importTarget !== null && importTarget.from === "scan" && (
        <ArrImportPanel
          kind={importTarget.kind}
          label={importTarget.label}
          initialAddress={importTarget.baseUrl}
          onClose={() => setImportTarget(null)}
          onApplied={onRootsApplied === undefined ? undefined : () => onRootsApplied({})}
        />
      )}

      {pending !== null && pending.kind === "integration" && (
        <AddDiscoveredIntegration
          key={`integration:${pending.implementation.id}:${pending.target.host}:${pending.target.port}`}
          target={pending.target}
          implementation={pending.implementation}
          onClose={() => setPending(null)}
          onApplied={onRootsApplied}
        />
      )}

      <div className="row" style={{ marginTop: 12 }}>
        <Button small variant="ghost" onClick={() => setManual((current) => !current)}>
          {manual ? "Hide" : "I know what I run — pick it instead"}
        </Button>
      </div>

      {manual && (
        <ManualAppPicker
          apps={picker.apps}
          picked={picker.picked}
          onToggle={(id) => {
            picker.toggle(id);
            // An unticked manager is no longer shown, so its panel must not
            // reappear by itself when it is picked again.
            if (importTarget?.from === "picker" && importTarget.kind === id) {
              setImportTarget(null);
            }
          }}
          adapters={providers.adapters}
          adapterError={providers.error}
          mediaServers={media.implementations}
          mediaServerError={media.error}
          onAdd={setPending}
          importing={importTarget?.from === "picker" ? importTarget.kind : null}
          onImport={(app) => {
            if (!isArrImportKind(app.id)) return;
            setImportTarget({
              from: "picker",
              kind: app.id,
              label: serviceName(app.id, app.label),
              baseUrl: "",
            });
          }}
          onCloseImport={() => setImportTarget(null)}
          onImportApplied={onRootsApplied === undefined ? undefined : () => onRootsApplied({})}
        />
      )}
    </Card>
  );
}
