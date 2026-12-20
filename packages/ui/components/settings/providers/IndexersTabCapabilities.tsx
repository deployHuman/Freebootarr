"use client";

import { Badge, Button, formatDate } from "../../ui";
import type { IndexerCapabilitiesReport, IndexerProbeResponse } from "../../../lib/types";
import {
  declaredModes,
  snapshotBadge,
  type IndexerEntry,
} from "./provider-indexers-model";

/** One row's declared protocol, the capability report the server keeps, and a live probe. */
export function CapabilitySummary({
  entry,
  probe,
  snapshot,
  busy,
  onProbe,
}: {
  entry: IndexerEntry;
  probe: IndexerProbeResponse["result"] | undefined;
  /** The report from the last "Load capabilities" press; absent until then. */
  snapshot: IndexerCapabilitiesReport | undefined;
  busy: boolean;
  onProbe: () => void;
}) {
  const live = probe?.ok === true ? probe.capabilities : undefined;
  const capabilities = live ?? snapshot?.capabilities ?? undefined;
  const protocol = probe?.protocol ?? entry.descriptor?.protocol ?? null;
  const privacy = probe?.privacy ?? entry.descriptor?.privacy ?? null;
  const badge = snapshot === undefined ? null : snapshotBadge(snapshot);

  return (
    <div>
      <div className="chip-row">
        <Badge tone={protocol === null ? "neutral" : "blue"}>
          {protocol ?? "protocol unknown"}
        </Badge>
        <Badge tone="neutral">{privacy ?? "privacy unknown"}</Badge>
        {entry.descriptor?.requiresDefinition === true ? (
          <Badge tone="planned">needs a definition</Badge>
        ) : null}
      </div>
      <div className="divider" />
      {snapshot !== undefined && badge !== null ? (
        <div className="chip-row" style={{ marginBottom: 6 }}>
          <Badge tone={badge.tone}>{badge.label}</Badge>
          {snapshot.capabilities?.pagination !== undefined ? (
            <Badge tone="neutral">paging {snapshot.capabilities.pagination}</Badge>
          ) : null}
          {snapshot.fetchedAt === null ? null : (
            <span className="small faint">last fetch {formatDate(new Date(snapshot.fetchedAt).toISOString())}</span>
          )}
          {snapshot.lastError === null ? null : (
            <span className="small faint">{snapshot.lastError}</span>
          )}
        </div>
      ) : snapshot === undefined && probe === undefined ? (
        <div className="small faint" style={{ marginBottom: 6 }}>
          Capabilities not loaded. Press Load capabilities for what the server knows, or Probe to test
          the site now.
        </div>
      ) : null}
      {probe === undefined ? (
        snapshot === undefined ? null : <div className="small faint">Not probed yet.</div>
      ) : probe.ok === true ? (
        <div className="small muted" style={{ marginBottom: 4 }}>
          Live probe (not saved)
        </div>
      ) : (
        <div className="small faint" style={{ marginBottom: 4 }}>
          {probe.code ?? "failed"}: {probe.message ?? "the probe returned no capabilities"}
        </div>
      )}
      {capabilities === undefined ? null : (
        <>
          <div className="small muted">
            modes:{" "}
            {declaredModes(capabilities.modes).length === 0 ? (
              <span className="mono">none declared</span>
            ) : (
              declaredModes(capabilities.modes).map((mode) => (
                <span className="chip" key={mode} style={{ marginRight: 4 }}>{mode}</span>
              ))
            )}
          </div>
          <div className="small faint" style={{ marginTop: 4 }}>
            {capabilities.categories.length} categories
            {capabilities.categories.length === 0 ? null : (
              <span className="mono"> · {capabilities.categories.join(", ")}</span>
            )}
          </div>
          <details style={{ marginTop: 4 }}>
            <summary className="small">
              Limits, parameters and timing
            </summary>
            <div className="small faint" style={{ marginTop: 4 }}>
              limits {capabilities.limits.default}/{capabilities.limits.max} · parameters{" "}
              <span className="mono">
                {capabilities.parameters.length === 0 ? "none" : capabilities.parameters.join(", ")}
              </span>
              {capabilities.pagination === undefined ? null : ` · paging ${capabilities.pagination}`}
              {probe?.elapsedMs === undefined ? null : ` · ${probe.elapsedMs} ms`}
            </div>
          </details>
        </>
      )}
      <div className="toolbar" style={{ marginTop: 8 }}>
        <Button small onClick={onProbe} disabled={busy}>
          {busy ? "Probing…" : "Probe"}
        </Button>
      </div>
    </div>
  );
}
