"use client";

/**
 * The live mount inventory, discovered file servers and host setup guidance.
 */

import { Fragment, useEffect, useState } from "react";
import { api, errorText } from "../../lib/api";
import { invalidateApi, useApi } from "../../lib/useApi";
import { Shell } from "../../components/Shell";
import {
  NetworkScanForm,
  useNetworkScan,
  type ScanCandidate,
} from "../../components/scan";
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorNote,
  Loading,
  PageIntro,
  Table,
  formatDate,
} from "../../components/ui";
import { StorageMark } from "../../components/StorageMark";
import {
  shareSummary,
  STORAGE_MOUNTS_ROUTE,
  vendorLineOf,
  visibleShareCount,
} from "../../lib/storage-view";
import { StorageInventory, useStorageInventory } from "../../components/storage/StorageInventory";
import { mountGuideKey, StorageMountGuide, useMountGuide } from "../../components/storage/StorageMountGuide";
import { StorageShares } from "../../components/storage/StorageShares";
import type {
  StorageCandidate,
  StorageDeviceResponse,
  StorageDeviceView,
  StorageListResponse,
} from "../../lib/types";

/** What a one-host refresh answers: the updated row and what the pass saw. */
interface StorageRefreshResponse {
  device: StorageDeviceView;
  found: { candidates: unknown[]; answers: unknown[]; probes: number };
}

function deviceLabel(device: StorageDeviceView): string {
  return device.name ?? device.host;
}

function shareCount(count: number): string {
  return count === 1 ? "1 share" : `${count} shares`;
}

/**
 * "5 min ago", "3 days ago". The shared `formatRelative` prints "5m ago",
 * which is shorter than this column needs; the exact timestamp stays in the
 * cell's `title`, written by `formatDate`.
 */
function lastSeenAge(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return iso;
  const minutes = Math.floor((Date.now() - then) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

const NO_SERVICE_FINDINGS: readonly ScanCandidate[] = [];

/** What this sweep found, before and after it finishes; saved rows update beside it. */
function StorageScanResults({ candidates }: { candidates: readonly StorageCandidate[] }) {
  if (candidates.length === 0) return null;
  const confirmed = candidates.filter((candidate) => candidate.confidence === "confirmed").length;
  const possible = candidates.length - confirmed;
  return (
    <div style={{ marginTop: 10 }}>
      <div className="small muted">
        Found by this scan: {plural(confirmed, "confirmed device", "confirmed devices")}
        {possible === 0 ? "" : ` and ${plural(possible, "possible device", "possible devices")}`}.
      </div>
      <Table label="File servers found by this scan">
        <thead>
          <tr>
            <th>Device</th>
            <th>Host</th>
            <th>Confidence</th>
            <th>Shares</th>
          </tr>
        </thead>
        <tbody>
          {candidates.map((candidate) => (
            <tr key={`${candidate.host}:${candidate.vendor}`}>
              <td>
                <div className="row" style={{ gap: 8, alignItems: "center" }}>
                  <StorageMark vendor={candidate.vendor} />
                  <div>
                    <strong>{candidate.name ?? candidate.host}</strong>
                    {vendorLineOf(candidate) !== null && (
                      <div className="small muted">{vendorLineOf(candidate)}</div>
                    )}
                  </div>
                </div>
              </td>
              <td className="mono small">{candidate.host}</td>
              <td>
                {candidate.confidence === "confirmed" ? (
                  <Badge tone="ready">Confirmed</Badge>
                ) : (
                  <Badge tone="deferred">Possible</Badge>
                )}
              </td>
              <td className="small">
                {candidate.shares.length === 0
                  ? "no shares listed"
                  : (shareSummary(candidate.shares) ?? shareCount(candidate.shares.length))}
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
      {possible > 0 && (
        <p className="small faint" style={{ marginTop: 4 }}>
          Confirmed devices are recorded in Saved devices as they answer; a possible device needs
          another signal before it is saved.
        </p>
      )}
    </div>
  );
}

/**
 * The same scan form the wizard uses, asking only for the storage pass. The
 * service sweep runs alongside it on the route, but this page shows and records
 * only the file servers it confirmed.
 */
function StorageScanCard() {
  const scan = useNetworkScan({ storage: "record" });
  const report = scan.report;
  const silentCount = report?.silentHosts?.length ?? 0;
  const confirmedCount = scan.storage.filter(
    (candidate) => candidate.confidence === "confirmed",
  ).length;

  useEffect(() => {
    if (report !== null) invalidateApi("/api/storage", STORAGE_MOUNTS_ROUTE);
  }, [report]);
  useEffect(() => {
    if (scan.storage.length === 0) return;
    invalidateApi("/api/storage", STORAGE_MOUNTS_ROUTE);
  }, [scan.storage.length]);

  return (
    <Card
      title="Find file servers"
      subtitle="Scan your local network for NAS devices"
      actions={
        report === null ? undefined : (
          <Badge tone={confirmedCount > 0 ? "ready" : "deferred"}>
            {scan.storage.length} found
          </Badge>
        )
      }
    >
      <NetworkScanForm
        scan={scan}
        onStart={() => scan.start()}
        notice="Autodetecting your network and the file servers on it. Each file server it confirms is recorded below; nothing is mounted or changed."
        findings={NO_SERVICE_FINDINGS}
        serviceTotals={false}
      />

      {scan.stopped && (
        <p data-scan-stopped className="small muted" style={{ marginTop: 8 }}>
          {scan.progress === null
            ? "Scan stopped before it finished."
            : `Scan stopped after ${scan.progress.done} of ${scan.progress.total} hosts.`}{" "}
          {scan.storage.length > 0
            ? "The file servers found so far are below."
            : "No file server was found before it stopped."}
        </p>
      )}

      {report !== null && !scan.busy && report.thorough !== true && silentCount > 0 && (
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

      <StorageScanResults candidates={scan.storage} />

      {report !== null && !scan.busy && scan.storage.length === 0 && (
        <p className="small muted" style={{ marginTop: 10 }}>
          No file server answered on this range.
        </p>
      )}
    </Card>
  );
}

export default function StoragePage() {
  const devices = useApi<StorageListResponse>("/api/storage");
  const inventory = useStorageInventory();

  const [expandedShares, setExpandedShares] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { guide, openGuide, closeGuide } = useMountGuide();

  const rows = devices.data?.devices ?? [];
  const mounts = inventory.data?.mounts ?? null;

  function toggleShares(id: string): void {
    setExpandedShares((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function refreshDevice(device: StorageDeviceView): Promise<void> {
    setBusy(`refresh:${device.id}`);
    setConfirming(null);
    setError(null);
    setNotice(null);
    try {
      const answer = await api<StorageRefreshResponse>(
        `/api/storage/${encodeURIComponent(device.id)}/refresh`,
        { method: "POST" },
      );
      setNotice(
        `Refreshed ${deviceLabel(device)}: ${plural(answer.found.probes, "probe", "probes")}, ` +
          `${plural(answer.found.answers.length, "answer", "answers")} and ` +
          `${plural(answer.found.candidates.length, "device", "devices")} named.`,
      );
      invalidateApi("/api/storage", STORAGE_MOUNTS_ROUTE);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  }

  async function forgetDevice(device: StorageDeviceView): Promise<void> {
    if (busy !== null) return;
    setBusy(`forget:${device.id}`);
    setError(null);
    setNotice(null);
    try {
      await api<StorageDeviceResponse>(`/api/storage/${encodeURIComponent(device.id)}`, {
        method: "DELETE",
      });
      setConfirming(null);
      setNotice(`Forgot ${deviceLabel(device)}. A new scan will list it again.`);
      invalidateApi("/api/storage", STORAGE_MOUNTS_ROUTE);
    } catch (failure) {
      // The confirm row stays open: the same click can be retried without
      // arming it again.
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Shell
      title="Storage"
      subtitle="See what Freebootarr can access and connect a network share."
    >
      <PageIntro>
        A share’s name or export path is on the file server. Use the Freebootarr path below when choosing a library or download folder.
      </PageIntro>

      <StorageInventory inventory={inventory} assignSuggestions />

      {devices.error !== null && <ErrorNote>{devices.error}</ErrorNote>}
      {error !== null && <ErrorNote>{error}</ErrorNote>}
      {notice !== null && (
        <div className="small" role="status" style={{ color: "var(--green)" }}>
          {notice}
        </div>
      )}

      <Card
        title="File servers & shares"
        subtitle="Discovered devices and the shares they listed when last checked."
        actions={<button type="button" className="button small"
          onClick={(event) => openGuide({}, event.currentTarget)}>Mount a share</button>}
        tight
      >
        {devices.data === null ? (
          devices.loading ? (
            <Loading label="Reading the saved devices" />
          ) : null
        ) : rows.length === 0 ? (
          <Empty title="No saved devices">
            A network scan records a file server here as soon as it confirms one; nothing has been
            found yet. Use the scan below, or <span className="mono">storage add</span> in a
            terminal to record one by hand.
          </Empty>
        ) : (
          <>
            <Table label="Saved devices">
              <thead>
                <tr>
                  <th>Device</th>
                  <th>Host</th>
                  <th>Confidence</th>
                  <th>Last seen</th>
                  <th>Shares</th>
                  <th>Visible to Freebootarr</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((device) => (
                  <Fragment key={device.id}>
                    <tr>
                      <td>
                        <div className="row" style={{ gap: 8, alignItems: "center" }}>
                          <StorageMark vendor={device.vendor} />
                          <div>
                            <strong>{deviceLabel(device)}</strong>
                            {vendorLineOf(device) !== null && (
                              <div className="small muted">{vendorLineOf(device)}</div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="mono small">{device.host}</td>
                      <td>
                        {device.confidence === "confirmed" ? (
                          <Badge tone="ready">Confirmed</Badge>
                        ) : (
                          <Badge tone="deferred">Possible</Badge>
                        )}
                      </td>
                      <td className="small nowrap" title={formatDate(device.lastSeenAt)}>
                        {lastSeenAge(device.lastSeenAt)}
                      </td>
                      <td>
                        {device.shares.length === 0 ? (
                          <>
                            <Badge tone="deferred">No shares listed</Badge>
                            <div className="small faint" style={{ marginTop: 4 }}>
                              Listing may require sign-in. Enter a known share in the mount guide.
                            </div>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="table-action"
                            aria-label={`${shareSummary(device.shares) ?? shareCount(device.shares.length)}, shares for ${deviceLabel(device)}`}
                            aria-expanded={expandedShares.has(device.id)}
                            aria-controls={`storage-shares-${encodeURIComponent(device.id)}`}
                            onClick={() => toggleShares(device.id)}
                          >
                            {shareSummary(device.shares) ?? shareCount(device.shares.length)}
                          </button>
                        )}
                      </td>
                      <td>
                        {mounts === null
                          ? "Not checked"
                          : device.shares.length === 0 ? "—"
                            : `${visibleShareCount(device, mounts)} of ${device.shares.length} visible`}
                        {device.mountState === "missing" && device.mount !== undefined && (
                          <div className="small muted">Expected path <code>{device.mount.containerPath}</code> is not visible.</div>
                        )}
                      </td>
                      <td>
                        <div className="row" role="group" aria-label={`Actions for ${deviceLabel(device)}`} style={{ gap: 6 }}>
                          <Button
                            small
                            disabled={busy !== null}
                            onClick={() => void refreshDevice(device)}
                          >
                            {busy === `refresh:${device.id}` ? "Refreshing…" : "Refresh share list"}
                          </Button>
                          <button type="button" className="button ghost small"
                            onClick={(event) => openGuide({ deviceId: device.id }, event.currentTarget)}>
                            Mount guide
                          </button>
                          <Button
                            small
                            variant="ghost"
                            disabled={busy !== null}
                            title="Archive this row; no root and no file is touched"
                            onClick={() => {
                              setConfirming(device.id);
                              setError(null);
                              setNotice(null);
                            }}
                          >
                            Forget
                          </Button>
                        </div>
                      </td>
                    </tr>
                    {device.shares.length > 0 && (
                      <tr
                        id={`storage-shares-${encodeURIComponent(device.id)}`}
                        hidden={!expandedShares.has(device.id)}
                      >
                        <td colSpan={7}>
                          {expandedShares.has(device.id) && <StorageShares device={device} mounts={mounts}
                            onGuide={(share, button) => openGuide({ deviceId: device.id, share }, button)} />}
                        </td>
                      </tr>
                    )}
                    {confirming === device.id && (
                      <tr>
                        <td colSpan={7} style={{ paddingTop: 0 }}>
                          <div
                            className="row between"
                            role="group"
                            aria-label={`Confirm forgetting ${deviceLabel(device)}`}
                            style={{ gap: 10, padding: "8px 0" }}
                          >
                            <span className="small">
                              Forget <strong>{deviceLabel(device)}</strong>? The row is archived, not
                              blocked: the next scan that finds it records it again.
                            </span>
                            <div className="row" style={{ gap: 6 }}>
                              <Button
                                small
                                variant="danger"
                                disabled={busy !== null}
                                onClick={() => void forgetDevice(device)}
                              >
                                {busy === `forget:${device.id}` ? "Forgetting…" : "Forget it"}
                              </Button>
                              <Button
                                small
                                variant="ghost"
                                disabled={busy !== null}
                                onClick={() => setConfirming(null)}
                              >
                                Keep
                              </Button>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </Table>
            <div className="small faint" style={{ margin: "8px 12px" }}>
              Refresh share list updates the discovery snapshot. Forget archives the
              row without removing a root or a mounted file; the next scan that finds the device
              records it again.
            </div>
          </>
        )}
      </Card>
      {guide !== null && (
        <StorageMountGuide key={mountGuideKey(guide)} devices={rows} initial={guide} onClose={closeGuide} />
      )}
      <StorageScanCard />
    </Shell>
  );
}
